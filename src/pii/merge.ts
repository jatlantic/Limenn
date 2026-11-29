import type { Entity, RuleInfo, Source } from './types';

const PRIORITY: Record<Source, number> = { manual: 4, regex: 3, ner: 2, jev: 1 };

/**
 * Resolve overlapping detections into a non-overlapping, sorted list.
 * Higher-priority sources win; within the same source the longer span wins.
 */
export function mergeEntities(entities: Entity[]): Entity[] {
  const sorted = [...entities].sort(
    (a, b) =>
      PRIORITY[b.source] - PRIORITY[a.source] ||
      b.end - b.start - (a.end - a.start) ||
      a.start - b.start,
  );
  // Which characters are already taken: one byte per character instead of comparing every pair of detections, so
  // the check is O(text + total span length) rather than O(detections²).
  let size = 0;
  for (const e of entities) if (e.end > size) size = e.end;
  const taken = new Uint8Array(size);
  const kept: Entity[] = [];
  for (const e of sorted) {
    if (e.end <= e.start) continue;
    let free = true;
    for (let i = e.start; i < e.end; i++) {
      if (taken[i]) {
        free = false;
        break;
      }
    }
    if (!free) continue;
    taken.fill(1, e.start, e.end);
    kept.push(e);
  }
  return kept.sort((a, b) => a.start - b.start);
}

export function overlapsAny(start: number, end: number, entities: Entity[]): boolean {
  return entities.some((e) => start < e.end && e.start < end);
}

/**
 * Name parts the model returned separately but that belong together: "Anna-Lena Müller" + "-" + "Lüdenscheidt", or
 * "Hans" + " " + "Meier". Joined into one PERSON, so the AI sees one person (and no telltale "[PERSON-1]-[PERSON-2]").
 * The user's own marks are never changed.
 */
export function joinNameParts(text: string, entities: Entity[]): Entity[] {
  const out: Entity[] = [];
  for (const e of entities) {
    const prev = out[out.length - 1];
    const gap = prev ? text.slice(prev.end, e.start) : '';
    if (prev && prev.type === 'PERSON' && e.type === 'PERSON' && prev.source !== 'manual' && e.source !== 'manual' && /^(?:-| )$/.test(gap)) {
      out[out.length - 1] = { ...prev, end: e.end, text: text.slice(prev.start, e.end), score: Math.min(prev.score, e.score), source: prev.source === 'regex' || e.source === 'regex' ? 'regex' : prev.source };
    } else out.push(e);
  }
  return out;
}

/** "3. OG, " in front of a street: the floor belongs to the address. */
const FLOOR_BEFORE = /(?<![\p{L}\p{N}])(?:\d{1,2}\.[ \t]?(?:OG|UG|Stock|Etage|Obergeschoss)|EG|DG|UG|Erdgeschoss|Dachgeschoss),?[ \t]*$/u;

/**
 * Address parts found by different rules: "Marktstr. 59" + ", " + "47798 Krefeld" (+ a floor in front). Joined into one
 * ADDRESS, so the AI sees one address instead of [ADDRESS-1], [POSTAL_CODE-1] side by side.
 */
export function joinAddressParts(text: string, entities: Entity[]): Entity[] {
  const out: Entity[] = [];
  for (const e of entities) {
    const prev = out[out.length - 1];
    const gap = prev ? text.slice(prev.end, e.start) : '';
    const auto = prev && prev.source !== 'manual' && e.source !== 'manual';
    const joinable = auto && prev.type === 'ADDRESS' && (e.type === 'POSTAL_CODE' || e.type === 'LOCATION');
    // A building or town right before a street: "The Willows, 16 Kudu Street" is one address.
    const buildingFirst = auto && (prev.type === 'ADDRESS' || prev.type === 'LOCATION') && e.type === 'ADDRESS' && !/\d/.test(prev.text) && prev.text.length <= 40;
    if ((joinable && /^,?[ \t]*\n?[ \t]*$/.test(gap)) || (buildingFirst && /^,[ \t]*$|^[ \t]*\n[ \t]*$/.test(gap))) {
      out[out.length - 1] = { ...prev, type: 'ADDRESS', end: e.end, text: text.slice(prev.start, e.end), score: Math.min(prev.score, e.score) };
      continue;
    }
    if (e.type === 'ADDRESS' && e.source !== 'manual') {
      const line = text.slice(Math.max(prev?.end ?? 0, e.start - 40), e.start);
      const floor = FLOOR_BEFORE.exec(line);
      if (floor) {
        const start = e.start - floor[0].length;
        out.push({ ...e, start, text: text.slice(start, e.end) });
        continue;
      }
    }
    out.push(e);
  }
  return extendAddressTails(text, out);
}

// What follows a street and still belongs to the address. South Africa / UK: ", Knysna, 6571", "\nPinetown\n3610";
// Switzerland / Germany: ", 4051 Basel", "\n8610 Uster". Tabs are cell borders and never crossed.
const TAIL_TOWN_CODE = /(?:,[ ]*|[ ]*\n[ ]*)\p{Lu}[\p{L}'’-]+(?:[ -]\p{Lu}[\p{L}'’-]+){0,2}(?:,[ ]*|[ ]*\n[ ]*|[ ]+)\d{4}(?![\p{L}\p{N}])/uy;
// Only the postcode is left when the town was already joined (the name model found it): ", 6571".
const TAIL_CODE = /(?:,[ ]*|[ ]*\n[ ]*)\d{4}(?![\p{L}\p{N}.,]\d|[\p{L}\p{N}])/uy;
const TAIL_CODE_TOWN = /(?:,[ ]*|[ ]*\n[ ]*)(?:CH-|D-|DE-|A-)?\d{4,5}[ ]\p{Lu}[\p{L}'’-]+(?:[ -]\p{Lu}[\p{L}'’-]+){0,2}(?![\p{L}\p{N}])/uy;

/** Grow each detected address over its town and postcode; parts already found inside the tail are absorbed. */
function extendAddressTails(text: string, entities: Entity[]): Entity[] {
  const out: Entity[] = [];
  for (let i = 0; i < entities.length; i++) {
    const e = entities[i];
    if (e.type !== 'ADDRESS' || e.source === 'manual') {
      out.push(e);
      continue;
    }
    let end = e.end;
    for (const re of [TAIL_TOWN_CODE, TAIL_CODE_TOWN, TAIL_CODE]) {
      re.lastIndex = end;
      const m = re.exec(text);
      if (m) {
        end += m[0].length;
        break;
      }
    }
    // Never swallow the user's own marks; other detections inside the tail become part of the address.
    let j = i + 1;
    while (j < entities.length && entities[j].start < end && entities[j].source !== 'manual') j++;
    if (j < entities.length && entities[j].start < end) end = e.end; // a manual mark inside: keep the address as it was
    else if (j > i + 1) {
      end = Math.max(end, entities[j - 1].end);
      i = j - 1; // the parts inside the tail are absorbed
    }
    out.push(end === e.end ? e : { ...e, end, text: text.slice(e.start, end) });
  }
  return out;
}

// ---------------------------------------------------------------- catalog (Rules sheet)

const M = 'merge.ts';
const unsticky = (re: RegExp) => new RegExp(re.source, re.flags.replace('y', 'g'));
export const MERGE_CATALOG: RuleInfo[] = [
  { id: 'address-tail-town-code', group: 'join', type: 'ADDRESS', file: M, definition: 'Town and 4-digit postcode after a street become part of the address (South Africa, UK)', examples: [', Knysna, 6571', '\nPinetown\n3610'], conditions: 'Directly after a detected address; tabs never crossed; never over a user mark', re: unsticky(TAIL_TOWN_CODE) },
  { id: 'address-tail-code-town', group: 'join', type: 'ADDRESS', file: M, definition: 'Postcode and town after a street become part of the address (Switzerland, Germany, Austria)', examples: [', 4051 Basel', '\n8610 Uster', ', D-10115 Berlin'], re: unsticky(TAIL_CODE_TOWN) },
  { id: 'address-tail-code', group: 'join', type: 'ADDRESS', file: M, definition: 'Only the postcode is left after the town was joined', examples: [', 6571'], re: unsticky(TAIL_CODE) },
  { id: 'floor-before', group: 'join', type: 'ADDRESS', file: M, definition: 'A floor in front of a street belongs to the address', examples: ['3. OG, ', 'EG '], re: FLOOR_BEFORE },
  { id: 'building-plus-street', group: 'join', type: 'ADDRESS', file: M, definition: 'A building or town (no digits, at most 40 characters) right before a street, joined by ", " or a line break, is one address', examples: [], conditions: 'Applied to detected values, not a pattern' },
  { id: 'name-parts', group: 'join', type: 'PERSON', file: M, definition: 'Name parts found separately with a space or hyphen between them are one person', examples: [], conditions: 'Applied to detected values, not a pattern' },
];
