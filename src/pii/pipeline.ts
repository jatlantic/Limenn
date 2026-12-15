import { findCandidates } from './candidates';
import { joinAddressParts, joinNameParts, mergeEntities } from './merge';
import { detectNer, type TokenClassifier } from './ner';
import { detectRegex } from './regex';
import type { Classifier, ClassifierResult, Entity, EntityType, RuleInfo, Settings } from './types';
import { combineModels, DEFAULT_ENSEMBLE } from './ensemble';
import { extendsNameByLowercaseWords, passesLowercaseNameGate, passesLowercasePlaceGate, passesProperNounGate, retypeByShape } from './filters';
import { detectKnown, type KnownValue } from './gazetteer';
import { authoritySpans, isGenericPhrase, isProductLike, isPublicTerm } from './public-terms';
import { Vault } from './vault';

/** Allow-list comparison ignores case and trailing punctuation ("Claude." == "claude"). */
export const allowKey = (s: string) => s.trim().replace(/[.,;:!?)\]]+$/, '').toLowerCase();

/**
 * The cased NER model ignores ALL-CAPS names ("PATIENT: GLOVER JAZMIN"). Runs of 2+ ALL-CAPS words are
 * title-cased for the model only; every word keeps its length, so offsets map 1:1 to the original text.
 */
export function titleCaseCapsRuns(text: string): string {
  return text.replace(/(?<![\p{L}])\p{Lu}{3,}(?:[ \t,-]+\p{Lu}{3,})+(?![\p{L}])/gu, (run) => {
    const out = run.replace(/\p{Lu}+/gu, (w) => {
      const t = w[0] + w.slice(1).toLowerCase();
      return t.length === w.length ? t : w;
    });
    return out.length === run.length ? out : run;
  });
}

/**
 * People type names in lowercase ("bitte schreib hans meier"), which the cased NER model never tags. For a second
 * pass every lowercase word is capitalised (same length, so offsets map 1:1); only PERSON hits that were all lowercase
 * in the original are kept from it. Limited to prompt-sized texts, where casual typing happens.
 */
export const LOWERCASE_PASS_MAX = 4000;
export const capitalizeLowercaseWords = (text: string) => text.replace(/(?<![\p{L}\p{N}])\p{Ll}[\p{Ll}'’]+/gu, (w) => w[0].toUpperCase() + w.slice(1));

// A date names a day, month or year. Durations and deadlines ("14-day deadline", "30 days", "3 Monate", "dans 10
// jours") are not dates; the span model sometimes labels them DATE, and masking them confuses the AI.
const DURATION = /^(?:within |in |after |for |innert |binnen |dans |entro )?\d+[ -]?(?:day|days|week|weeks|month|months|year|years|hour|hours|working days?|business days?|Tag|Tage|Tagen|Werktage?n?|Woche|Wochen|Monat|Monate|Monaten|Jahr|Jahre|Jahren|jours?|semaines?|mois|ans?|années?|giorni|settimane|mesi|anni)\b/i;
const MONTH_WORD = /\b(?:jan|feb|m[aä]r|apr|ma[iy]|jun|jul|aug|sep|o[ck]t|nov|de[cz]|janv|févr|avr|juil|déc|gen|giu|lug|ott|dic|janvier|février|mars|avril|juin|juillet|août|septembre|octobre|novembre|décembre|gennaio|febbraio|marzo|aprile|maggio|giugno|luglio|agosto|settembre|ottobre|dicembre)[a-zäéû]*\.?(?![\p{L}])/iu;
export const isDateLike = (s: string) =>
  !DURATION.test(s.trim()) && (/(?:19|20)\d{2}/.test(s) || /\d{1,2}[./-]\d{1,2}/.test(s) || (MONTH_WORD.test(s) && /\d/.test(s)) || /^(?:yesterday|today|tomorrow|gestern|heute|morgen|hier|demain|ieri|oggi|domani)$/i.test(s.trim()));

/** A model (NER/Jev) hit that is a product, platform or public institution, not personal data. */
const isPublic = (e: Entity) => (e.source === 'ner' || e.source === 'jev') && (isPublicTerm(e.text) || isProductLike(e.text) || isGenericPhrase(e.text));

/** NER spans sometimes include trailing punctuation ("Claude."). */
function trimEntity(text: string, e: Entity): Entity {
  const v = e.text.replace(/[\s.,;:!?]+$/, '');
  return v.length === e.text.length ? e : { ...e, end: e.start + v.length, text: text.slice(e.start, e.start + v.length) };
}

export interface RedactOptions {
  settings: Settings;
  vault: Vault;
  /** Stage 2 classifier; omit to skip NER. */
  ner?: TokenClassifier;
  /**
   * Optional span-level model (e.g. GLiNER) used next to or instead of `ner`. Returns spans with scores; those at or
   * above `settings.nerThreshold` are accepted, the rest go to Jev like uncertain BERT spans.
   */
  spanNer?: (text: string) => Promise<Entity[]>;
  /** Personal gazetteer from the user's vault documents (see gazetteer.ts). */
  known?: KnownValue[];
  /**
   * Stage 3 classifier for uncertain spans (Jev, see jev.ts). Injected rather than imported so builds that must not
   * talk to the network (the browser extension) never bundle it; omit to skip stage 3.
   */
  classify?: Classifier;
  onEvent?: (e: StageEvent) => void;
  /** Entities the user removed in the review UI (by original text) — never redact these. */
  allow?: Set<string>;
  /** Extra spans the user marked manually. */
  manual?: Entity[];
  /**
   * Detector types left in the text (the user's own marks still apply). Spreadsheets keep their dates, because
   * posting dates and billing periods are what an analysis needs (see keepTypesFor).
   */
  keepTypes?: EntityType[];
  /**
   * Tab-separated spreadsheet text: the token model reads each distinct text cell once (ledgers repeat the same
   * descriptions hundreds of times), and its hits are then found everywhere in the sheet.
   */
  tabular?: boolean;
}

/** Distinct cells with words in them, one per line: what the token model needs to see of a spreadsheet. */
export function distinctCells(text: string): string {
  // Cells that differ only in numbers ("Water (2026-03-31 to 2026-04-30) - Usage: 2.8") are read once.
  const seen = new Map<string, string>();
  for (const cell of text.split(/[\t\n]/)) {
    const c = cell.trim();
    if (c.length < 2 || !/\p{L}{2}/u.test(c) || /^--- Sheet /.test(c)) continue;
    const key = c.replace(/\d+/g, '0');
    if (!seen.has(key)) seen.set(key, c);
  }
  return [...seen.values()].join('\n');
}

/** Hits found in the distinct-cell text, placed at every occurrence in the full text. */
function spreadHits(hits: Entity[], text: string): Entity[] {
  const out: Entity[] = [];
  const done = new Set<string>();
  for (const h of hits) {
    const key = `${h.type}:${h.text}`;
    if (done.has(key) || h.text.trim().length < 2) continue;
    done.add(key);
    const re = new RegExp(`(?<![\\p{L}\\p{N}])${escapeRe(h.text)}(?![\\p{L}\\p{N}])`, 'gu');
    for (const m of text.matchAll(re)) out.push({ ...h, start: m.index!, end: m.index! + m[0].length, text: m[0] });
  }
  return out;
}

export function isSpreadsheet(name: string) {
  return SPREADSHEET.test(name);
}

const SPREADSHEET = /\.(?:xlsx|xlsm|xls|ods|csv|tsv)$/i;
/** Birth dates and similar personal dates in a sheet: then its dates stay protected. */
const PERSONAL_DATE_WORDS = /\b(?:birth|born|DOB|d\.o\.b|Geburt|geboren|naissance|né[e]? le|nascita|nato|nata|death|died|Tod|décès)/i;

/** Types a document keeps unredacted: dates in spreadsheets, unless the sheet has birth dates or the like. */
export function keepTypesFor(name: string, text: string): EntityType[] | undefined {
  return SPREADSHEET.test(name) && !PERSONAL_DATE_WORDS.test(text) ? ['DATE'] : undefined;
}

export type Stage = 'regex' | 'ner' | 'jev';

export interface StageEvent {
  stage: Stage;
  status: 'start' | 'done' | 'skipped' | 'error';
  /** Entities found by this stage (for jev: accepted spans). */
  count?: number;
  /** Jev only: how many candidate spans were asked about. */
  candidates?: number;
  ms?: number;
  info?: string;
}

export interface RedactResult {
  clean: string;
  entities: (Entity & { placeholder: string })[];
  stats: { regex: number; ner: number; jev: number; manual: number; propagated: number; candidates: number; jevCostUsd: number };
  jev?: ClassifierResult;
  warnings: string[];
}

const escapeRe = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');

// Name parts that are also everyday words: only propagated right after an honorific ("Herr Wolf").
const AMBIGUOUS_PARTS = new Set(
  (
    'wolf winter sommer summer hope may april june rose blanc noir petit grand klein gross weiss schwarz braun fuchs vogel fischer bauer koch ' +
    'müller meier berg stein wald baum bach brunner frei frey hart young king white black brown green stone wood rich long little bell ' +
    'page price love joy faith grace hunter mason baker cook miller smith lane hill rivière fontaine roche martin bernard laurent ' +
    'claude marie colombo ferrari rossi bianchi neri sole luna mare fiore pace'
  ).split(' '),
);
const HONORIFIC_BEFORE = /(?:Herrn?|Frau|Fr\.|Hr\.|Dr\.|Prof\.|Mr\.?|Mrs\.?|Ms\.?|Monsieur|Madame|Mme\.?|M\.|Signor|Signora|Sig\.ra|Sig\.)\s$/;
// Articles / prepositions in front of a capitalised word mean it is used as a noun ("dem Wolf", "im Winter", "le Blanc").
const ARTICLE_BEFORE = /(?:^|[\s(])(?:der|die|das|dem|den|des|ein|eine|einem|einen|einer|im|am|vom|zum|zur|beim|ins|the|a|an|of|in|on|le|la|les|du|des|un|une|au|aux|il|lo|gli|del|della|nel|nella|al)\s$/i;

const WORD_CHAR = /[\p{L}\p{N}]/u;
const isWordChar = (c: string | undefined) => c !== undefined && c > ' ' && WORD_CHAR.test(c);

/**
 * Find further occurrences of values already in the vault (e.g. a name detected once, repeated later).
 * One left-to-right pass. Known values are grouped by their first two characters and length, and looked up in a hash
 * map: each text position costs one lookup per distinct length (a few dozen at most), not one comparison per known
 * value — O(text × lengths) instead of O(text × values), which matters for registers with thousands of numbers.
 */
function propagate(text: string, vault: Vault, current: Entity[]): Entity[] {
  type Known = { value: string; type: Entity['type']; alias: boolean };
  type Bucket = { lengths: number[]; exact: Map<string, Known>; folded: Map<string, Known> };
  const index = new Map<string, Bucket>();
  for (const [id, { value, type }] of vault.knownEntries()) {
    if (value.length < 3) continue;
    // Names, organisations and addresses also match in other casing ("steven murphy" ↔ "Steven Murphy",
    // "THE WILLOWS" ↔ "The Willows"). Common-word first/last-name aliases are protected below.
    const ci = (type === 'PERSON' || type === 'ORG' || type === 'ADDRESS') && value.length >= 4;
    const k: Known = { value, type, alias: /-(?:FIRST|SURNAME)$/.test(id) };
    const key = value.slice(0, 2).toLowerCase();
    let b = index.get(key);
    if (!b) index.set(key, (b = { lengths: [], exact: new Map(), folded: new Map() }));
    if (!b.lengths.includes(value.length)) b.lengths.push(value.length);
    if (!b.exact.has(value)) b.exact.set(value, k); // knownEntries is longest first: the first entry wins
    if (ci && !b.folded.has(value.toLowerCase())) b.folded.set(value.toLowerCase(), k);
  }
  if (!index.size) return [];
  for (const b of index.values()) b.lengths.sort((x, y) => y - x); // longest match first
  const sorted = [...current].sort((x, y) => x.start - y.start);
  const out: Entity[] = [];
  let p = 0;
  for (let start = 0; start < text.length - 2; start++) {
    if (isWordChar(text[start - 1])) continue;
    const b = index.get(text.slice(start, start + 2).toLowerCase());
    if (!b) continue;
    for (const len of b.lengths) {
      const end = start + len;
      if (end > text.length || isWordChar(text[end])) continue;
      const seg = text.slice(start, end);
      const k = b.exact.get(seg) ?? b.folded.get(seg.toLowerCase());
      if (!k) continue;
      while (p < sorted.length && sorted[p].end <= start) p++;
      let blocked = false;
      for (let q = p; q < sorted.length && sorted[q].start < end; q++) {
        const e = sorted[q];
        // Already covered, or a regex/manual hit there: known values only override NER fragments.
        if ((e.start <= start && end <= e.end) || (e.source !== 'ner' && e.source !== 'jev')) blocked = true;
      }
      if (blocked) continue;
      if (k.alias) {
        const before = text.slice(Math.max(0, start - 12), start);
        if (!HONORIFIC_BEFORE.test(before) && (AMBIGUOUS_PARTS.has(k.value.toLowerCase()) || ARTICLE_BEFORE.test(before))) continue;
      }
      out.push({ start, end, text: seg, type: k.type, source: 'regex', score: 1 });
      start = end - 1; // continue after this match
      break;
    }
  }
  return out;
}

export interface Detection {
  /** Merged, non-overlapping detections (before placeholders are assigned). */
  entities: Entity[];
  candidates: number;
  jev?: ClassifierResult;
  warnings: string[];
}

/**
 * The expensive part of redaction: regex, BERT and Jev. The result does not depend on the placeholder vault,
 * so it can be cached per document (Document Vault) and applied to any conversation later.
 */
/**
 * A model hit must look like its type: an e-mail has an @, a phone or ID enough digits. A plain decimal such as
 * "1057.76" is an amount or measurement, never an ID ("1057.76" in a ledger used to become an account number).
 */
export function hasTypeShape(e: Pick<Entity, 'type' | 'text'>): boolean {
  const t = e.text.trim();
  if (e.type === 'EMAIL') return /\S@\S/.test(t);
  if (/^[-+−]?\d[\d' ]*[.,]\d{1,2}$/.test(t)) return e.type === 'FINANCIAL';
  const digits = t.replace(/\D/g, '').length;
  if (e.type === 'PHONE') return digits >= 7;
  if (e.type === 'IBAN') return /^[A-Z]{2}\d{2}/i.test(t.replace(/\s/g, '')) && digits >= 10;
  if (e.type === 'ID_NUMBER' || e.type === 'NATIONAL_ID' || e.type === 'CREDIT_CARD' || e.type === 'VEHICLE_PLATE') return digits >= 1 && t.replace(/[\s.-]/g, '').length >= 4;
  return true;
}

export async function detect(text: string, opts: Omit<RedactOptions, 'vault'>): Promise<Detection> {
  const { settings } = opts;
  const allow = new Set([...(opts.allow ?? []), ...settings.allowList].map(allowKey));
  const warnings: string[] = [];
  const keep = new Set(opts.keepTypes ?? []);
  const notAllowed = (e: Entity) => !allow.has(allowKey(e.text)) && (e.source === 'manual' || !keep.has(e.type));

  const emit = opts.onEvent ?? (() => {});
  let t = performance.now();
  const since = () => Math.round(performance.now() - t);

  emit({ stage: 'regex', status: 'start' });
  const regexHits = [...detectRegex(text, { financialPolicy: settings.financialPolicy }), ...(opts.known?.length ? detectKnown(text, opts.known) : [])].filter(notAllowed);
  emit({ stage: 'regex', status: 'done', count: regexHits.length, ms: since() });

  // A place the model finds inside a court or prosecutor's name ("Staatsanwaltschaft Winterthur/Unterland") is part of
  // a public body's name. Only places: a person named next to a court stays protected.
  const bodies = authoritySpans(text);
  const isPub = (e: Entity) => isPublic(e) || ((e.source === 'ner' || e.source === 'jev') && e.type === 'LOCATION' && bodies.some(([s, en]) => e.start >= s && e.end <= en));
  let nerAccepted: Entity[] = [];
  let nerLow: Entity[] = [];
  // Model hits pass the allow list, the public-term filter and the proper-noun gate (roles, pronouns…).
  // An amount needs a number: "monthly salary" or "the settlement" on their own say nothing about anyone's money.
  // Numbers need a digit: the span model sometimes labels the words "customer account" as an account number.
  const NUMBER_TYPES = ['ID_NUMBER', 'IBAN', 'CREDIT_CARD', 'PHONE', 'NATIONAL_ID', 'POSTAL_CODE', 'CASE_REF', 'VEHICLE_PLATE', 'IP'];
  const keepModelHit = (e: Entity) =>
    notAllowed(e) && !isPub(e) && passesProperNounGate(e, text) && (e.type !== 'DATE' || isDateLike(e.text)) && (e.type !== 'FINANCIAL' || (settings.financialPolicy !== 'none' && /\d/.test(e.text))) && (!NUMBER_TYPES.includes(e.type) || /\d/.test(e.text)) && hasTypeShape(e);
  const ens = { ...DEFAULT_ENSEMBLE, tokenHigh: settings.nerThreshold, ...settings.ensemble };
  const useToken = settings.enableNer && !!opts.ner;
  if (useToken || opts.spanNer) {
    t = performance.now();
    emit({ stage: 'ner', status: 'start' });
    let tokenHits: Entity[] = [];
    if (useToken && opts.tabular) {
      const cells = distinctCells(text);
      const raw = (await detectNer(titleCaseCapsRuns(cells), opts.ner!)).map((e) => trimEntity(cells, { ...e, text: cells.slice(e.start, e.end) }));
      tokenHits = spreadHits(raw, text).map(retypeByShape).filter(keepModelHit);
    } else if (useToken) {
      tokenHits = (await detectNer(titleCaseCapsRuns(text), opts.ner!)).map((e) => retypeByShape(trimEntity(text, { ...e, text: text.slice(e.start, e.end) }))).filter(keepModelHit);
    }
    if (useToken && text.length <= LOWERCASE_PASS_MAX && /(?<![\p{L}\p{N}])\p{Ll}{2,}/u.test(text)) {
      const caps = (await detectNer(capitalizeLowercaseWords(text), opts.ner!))
        .map((e) => trimEntity(text, { ...e, text: text.slice(e.start, e.end) }))
        .filter((e) => (e.type === 'PERSON' || e.type === 'LOCATION') && notAllowed(e) && !isPub(e));
      // Half-lowercase names ("steve Eismann"): the cased pass finds only "Eismann"; take the whole name.
      for (const w of caps) {
        if (w.type !== 'PERSON' || w.score < 0.95) continue;
        const i = tokenHits.findIndex((t) => t.type === 'PERSON' && extendsNameByLowercaseWords(w, t, text));
        if (i >= 0) tokenHits[i] = { ...tokenHits[i], start: w.start, end: w.end, text: w.text, score: Math.min(tokenHits[i].score, w.score) };
      }
      const lower = caps
        .filter((e) => !/\p{Lu}/u.test(e.text) && (e.type === 'PERSON' ? passesLowercaseNameGate(e, text) : passesLowercasePlaceGate(e, text)))
        .filter((e) => !tokenHits.some((t) => e.start < t.end && t.start < e.end));
      tokenHits.push(...lower);
    }
    // Spreadsheets: the span model reads the distinct text cells (like the token model), not every number in the sheet.
    let spanHits: Entity[] = [];
    if (opts.spanNer && opts.tabular) {
      const cells = distinctCells(text);
      const raw = cells ? (await opts.spanNer(cells)).map((e) => trimEntity(cells, { ...e, source: 'ner' as const, text: cells.slice(e.start, e.end) })) : [];
      spanHits = spreadHits(raw, text).map(retypeByShape).filter(keepModelHit);
    } else if (opts.spanNer) {
      spanHits = (await opts.spanNer(text)).map((e) => retypeByShape(trimEntity(text, { ...e, source: 'ner' as const }))).filter(keepModelHit);
    }
    if (useToken && opts.spanNer) {
      ({ accepted: nerAccepted, uncertain: nerLow } = combineModels(tokenHits, spanHits, ens, text));
    } else if (useToken) {
      nerAccepted = tokenHits.filter((e) => e.score >= settings.nerThreshold);
      nerLow = tokenHits.filter((e) => e.score < settings.nerThreshold);
    } else {
      nerAccepted = spanHits.filter((e) => e.score >= (ens.spanHigh[e.type] ?? ens.spanHighDefault));
      nerLow = spanHits.filter((e) => e.score >= ens.spanLow && e.score < (ens.spanHigh[e.type] ?? ens.spanHighDefault));
    }
    emit({ stage: 'ner', status: 'done', count: nerAccepted.length, ms: since(), info: nerLow.length ? `${nerLow.length} uncertain${settings.enableJev && opts.classify ? ' → Jev' : ''}` : undefined });
  } else {
    emit({ stage: 'ner', status: 'skipped', info: settings.enableNer ? 'model unavailable' : 'disabled' });
  }

  // "Send unchanged" also beats the user's own patterns, so one match of a shape can be exempted.
  let merged = joinAddressParts(text, joinNameParts(text, mergeEntities([...(opts.manual ?? []).filter(notAllowed), ...regexHits, ...nerAccepted])));

  let jev: ClassifierResult | undefined;
  let candidates = 0;
  if (settings.enableJev && opts.classify) {
    const cands = findCandidates(text, merged, nerLow).filter((c) => !allow.has(allowKey(c.text)) && !isPublicTerm(c.text));
    candidates = cands.length;
    if (cands.length && settings.openrouterKey) {
      t = performance.now();
      emit({ stage: 'jev', status: 'start', candidates: cands.length });
      try {
        jev = await opts.classify(cands, settings);
        merged = mergeEntities([...merged, ...jev.entities.filter((e) => !isPub(e))]);
        emit({ stage: 'jev', status: 'done', count: jev.entities.length, candidates: cands.length, ms: since(), info: jev.costUsd ? `$${jev.costUsd.toFixed(5)}` : undefined });
      } catch (err) {
        warnings.push(`Jev stage failed, continuing without it: ${(err as Error).message}`);
        emit({ stage: 'jev', status: 'error', candidates: cands.length, info: (err as Error).message });
      }
    } else if (cands.length) {
      warnings.push(`${cands.length} uncertain spans were not checked (no OpenRouter key set).`);
      emit({ stage: 'jev', status: 'skipped', candidates: cands.length, info: 'no OpenRouter key' });
    } else {
      emit({ stage: 'jev', status: 'skipped', candidates: 0, info: 'nothing uncertain' });
    }
  } else {
    emit({ stage: 'jev', status: 'skipped', info: 'disabled' });
  }

  return { entities: merged, candidates, jev, warnings };
}

export interface ApplyOptions {
  /** Values never redacted (session allow list + settings.allowList). */
  allow?: Iterable<string>;
  /** Spans the user marked manually; they win over cached detections. */
  manual?: Entity[];
  /** Types not redacted here, also not by propagating known values (see RedactOptions.keepTypes). */
  keepTypes?: EntityType[];
}

/**
 * The cheap part of redaction: assign placeholders from the conversation's vault, catch repeated
 * occurrences of known values and rebuild the text. No model calls — used directly for prepared vault documents.
 */
export function applyEntities(text: string, detected: Entity[], vault: Vault, opts: ApplyOptions = {}) {
  const allow = new Set([...(opts.allow ?? [])].map(allowKey));
  const notAllowed = (e: Entity) => !allow.has(allowKey(e.text));
  let merged = mergeEntities([...(opts.manual ?? []).filter(notAllowed), ...detected.filter(notAllowed)]);

  // Register placeholders, then catch repeated occurrences of known values.
  for (const e of merged) vault.placeholderFor(e.type, e.text);
  const keep = new Set(opts.keepTypes ?? []);
  const propagated = propagate(text, vault, merged).filter((e) => notAllowed(e) && !keep.has(e.type));
  // mergeEntities ranks regex (= known value) above ner/jev, so overlapping fragments get replaced.
  merged = mergeEntities([...merged, ...propagated]);

  let clean = '';
  let pos = 0;
  const entities: RedactResult['entities'] = [];
  for (const e of merged) {
    const placeholder = vault.placeholderFor(e.type, e.text);
    clean += text.slice(pos, e.start) + placeholder;
    pos = e.end;
    entities.push({ ...e, placeholder });
  }
  clean += text.slice(pos);
  return { clean, entities, propagated: propagated.length };
}

export function statsOf(entities: RedactResult['entities'], propagated: number, candidates: number, jevCostUsd: number): RedactResult['stats'] {
  const count = (s: Entity['source']) => entities.filter((e) => e.source === s).length;
  return {
    regex: count('regex') - propagated,
    ner: count('ner'),
    jev: count('jev'),
    manual: count('manual'),
    propagated,
    candidates,
    jevCostUsd,
  };
}

export async function redact(text: string, opts: RedactOptions): Promise<RedactResult> {
  const d = await detect(text, opts);
  const allow = [...(opts.allow ?? []), ...opts.settings.allowList];
  const { clean, entities, propagated } = applyEntities(text, d.entities, opts.vault, { allow, keepTypes: opts.keepTypes });
  return { clean, entities, stats: statsOf(entities, propagated, d.candidates, d.jev?.costUsd ?? 0), jev: d.jev, warnings: d.warnings };
}

export const PREAMBLE =
  'Note: personal data in this message and its attachments was replaced by placeholders in square brackets, like [PERSON-#] or [EMAIL-#]. ' +
  'Treat each placeholder as the real value, and when you refer to it, repeat the placeholder exactly (including the square brackets). Do not invent real values. ' +
  'This also applies inside any file you create (Word, Excel, PowerPoint, and file names): write each placeholder exactly and in one piece; they are filled in on my device.';

// ---------------------------------------------------------------- catalog (Rules sheet)

const P = 'pipeline.ts';
export const PIPELINE_CATALOG: RuleInfo[] = [
  { id: 'duration-not-date', group: 'exclude', type: 'DATE', file: P, definition: 'Durations and deadlines are not dates: a model DATE hit that is a duration is dropped', examples: ['14-day deadline', '30 days', '3 Monate', 'within 7 days', '10 jours'], re: DURATION },
  { id: 'date-month-word', group: 'exclude', type: 'DATE', file: P, definition: 'A model DATE hit must contain a year, a day/month number pair, or a month name with a number', examples: ['March', 'Januar', 'août'], re: MONTH_WORD },
  { id: 'personal-date-words', group: 'exclude', type: 'DATE', file: P, definition: 'Spreadsheets keep dates readable unless the sheet has birth or death dates', examples: ['Date of birth', 'geboren', 'né le'], re: PERSONAL_DATE_WORDS },
  { id: 'ambiguous-name-parts', group: 'exclude', type: 'PERSON', file: P, definition: 'First names or surnames that are everyday words are only repeated right after an honorific', examples: [], words: [...AMBIGUOUS_PARTS] },
  { id: 'honorific-before', group: 'exclude', type: 'PERSON', file: P, definition: 'Honorifics that make an ambiguous name part a name again', examples: ['Herr ', 'Mrs ', 'Madame '], re: HONORIFIC_BEFORE },
  { id: 'article-before', group: 'exclude', type: 'PERSON', file: P, definition: 'An article in front of a capitalised word makes it a noun, not a name', examples: ['dem ', 'the ', 'le '], re: ARTICLE_BEFORE },
];
