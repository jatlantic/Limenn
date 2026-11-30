// Proper-noun gate for model detections (BERT / span models such as GLiNER).
// Models tag roles and pronouns as persons ("the applicant", "she", "die Beschwerdeführerin") and generic
// institutions as organisations ("the Government", "the Court"). In the TAB benchmark these were ~80% of the
// span model's false positives. Rules and manual marks are never filtered here.
import type { Entity } from './types';

// Determiners / ordinals / possessives in front of a role: "the second applicant", "die Beschwerdeführerin".
const LEAD = /^(?:the|a|an|this|that|these|those|its|his|her|their|our|your|my|first|second|third|fourth|fifth|der|die|das|den|dem|des|ein|eine|einer|einem|einen|unser|unsere|ihr|ihre|sein|seine|le|la|les|l'|un|une|du|des|ce|cette|son|sa|ses|leur|il|lo|gli|i|un|uno|una|del|della|dei|delle|suo|sua|primo|prima|secondo|seconda|premier|première|deuxième|second|seconde|erste|erster|zweite|zweiter)\s+/i;

const ROLES = new Set(
  (
    // en
    'person persons people resident residents owner owners occupier occupiers occupant occupants tenant tenants landlord visitor visitors guest guests trustee trustees caretaker scheme proxy ' +
    'applicant applicants petitioner respondent respondents plaintiff plaintiffs defendant defendants claimant claimants appellant appellants accused ' +
    'victim victims witness witnesses complainant government court commission chamber grand chamber registrar registry judge judges justice prosecutor ' +
    'public prosecutor investigating judge police officer officers authorities authority state ministry minister secretary secretary of state board ' +
    'committee council tribunal agency office department parliament landlord landlords tenant tenants employer employee employees customer customers client clients ' +
    'patient patients doctor physician nurse lawyer counsel attorney representative parent parents mother father child children son daughter wife husband ' +
    'partner spouse colleague colleagues manager team staff user users member members applicant’s company firm bank insurer school hospital clinic ' +
    // de
    'beschwerdeführer beschwerdeführerin beschwerdegegner beschwerdegegnerin kläger klägerin beklagte beklagter gesuchsteller gesuchstellerin ' +
    'angeklagte angeklagter beschuldigte beschuldigter opfer zeuge zeugin gericht bundesgericht vorinstanz staatsanwaltschaft staatsanwalt staatsanwältin ' +
    'polizei behörde behörden regierung ministerium vermieter vermieterin mieter mieterin arbeitgeber arbeitgeberin arbeitnehmer arbeitnehmerin kunde kundin ' +
    'patient patientin arzt ärztin anwalt anwältin rechtsanwalt rechtsanwältin vertreter vertreterin eltern mutter vater kind sohn tochter ehefrau ehemann ' +
    // fr
    'requérant requérante requérants défendeur défenderesse demandeur demanderesse plaignant plaignante accusé accusée prévenu prévenue victime témoin ' +
    'gouvernement cour tribunal commission ministère ministre procureur juge police autorité autorités bailleur bailleresse locataire employeur employé employée ' +
    'client cliente patient patiente médecin avocat avocate représentant représentante parents mère père enfant fils fille épouse époux ' +
    // it
    'ricorrente ricorrenti convenuto convenuta attore attrice imputato imputata vittima testimone governo corte tribunale commissione ministero ministro ' +
    'procuratore giudice polizia autorità locatore locatrice inquilino inquilina datore di lavoro dipendente cliente paziente medico avvocato avvocata ' +
    'rappresentante genitori madre padre figlio figlia moglie marito'
  ).split(/\s+/),
);
const MULTI_ROLES = ['grand chamber', 'public prosecutor', 'investigating judge', 'secretary of state', 'datore di lavoro', 'police officer'];

const PRONOUNS = new Set(
  (
    'i me my mine he him his she her hers they them their theirs we us our you your it its ich mich mir er ihn ihm sie ihr wir uns du dich dir es ' +
    'je moi il elle ils elles nous vous lui leur on io me mi lui lei loro noi voi egli ella esso essa'
  ).split(' '),
);

const norm = (s: string) => s.trim().replace(/[.,;:!?'’"“”()]+$/g, '').replace(/^[“"'(]+/, '').replace(/\s+/g, ' ');

/** "the second applicant", "She", "die Beschwerdeführerin", "Ministry of Foreign Affairs" → true */
export function isRoleOrPronoun(text: string): boolean {
  let s = norm(text).toLowerCase();
  for (let i = 0; i < 3; i++) s = s.replace(LEAD, '');
  if (!s) return true;
  if (PRONOUNS.has(s) || ROLES.has(s) || MULTI_ROLES.includes(s)) return true;
  // "Ministry of X" / "Ministère de X" / "Department of X": a public body, not a personal identifier.
  if (/^(?:ministry|ministère|ministero|ministerium|department|département|dipartimento|departement|office|bureau)\s+(?:of|de|du|des|della|del|für)\s/.test(s)) return true;
  return false;
}

// Chat / greeting context in which lowercase names are normal: "[09:06] Customer: hi, this is steven murphy".
const CHAT_LINE = /(?:^|\n)[ \t]*(?:\[\d{1,2}:\d{2}(?::\d{2})?\]|\d{1,2}:\d{2}\s*[-–]|[\p{L} ]{2,20}:)/u;
const GREETING_NEAR = /(?:hi|hello|hey|hallo|hoi|salut|bonjour|ciao|grüezi|this is|hier ist|c'est|sono|thanks|danke|merci|grazie|regards|grüsse|gruss|i am|i'm|im|my name is|my name's|call me|ich bin|ich heisse|ich heiße|mein name ist|je suis|je m'appelle|moi c'est|mi chiamo|io sono|mr\.?|mrs\.?|ms\.?|herr|frau|mme|signor|signora)[,!]?\s*$/i;

// A relative, friend or colleague right before a lowercase word: "his wife maria", "mein bruder jonas", "named lea".
const RELATION_NEAR = /(?:wife|husband|son|daughter|child|kid|friend|girlfriend|boyfriend|brother|sister|mother|father|mom|mum|dad|grandma|grandpa|aunt|uncle|cousin|niece|nephew|partner|fianc[ée]e?|colleague|coworker|boss|neighbou?r|tenant|landlord|client|patient|named|called|frau|mann|ehefrau|ehemann|sohn|tochter|kind|freund|freundin|bruder|schwester|mutter|vater|mama|papa|oma|opa|tante|onkel|cousine|kollege|kollegin|chef|chefin|nachbar|nachbarin|namens|femme|mari|fils|fille|ami|amie|frère|sœur|mère|père|copain|copine|collègue|voisin|voisine|moglie|marito|figlio|figlia|amico|amica|fratello|sorella|madre|padre|collega|vicino|vicina)[,:]?\s*$/i;

// A place word right before a lowercase word: "lives in zug", "nach bern", "from zurich", "à genève", "a milano".
const PLACE_BEFORE = /(?:^|[\s(])(?:in|nach|aus|bei|near|from|to|à|au|en|a|da|di|vers|verso)\s+$/i;

/**
 * Keep a place found by the lowercase pass ("we live in zug")? One or two lowercase words right after a place word,
 * with a near-certain score; never function words or roles ("in time", "to me").
 */
export function passesLowercasePlaceGate(e: Entity, text: string): boolean {
  const words = norm(e.text).toLowerCase().split(/\s+/);
  if (words.length > 2 || e.score < 0.98) return false;
  if (words.some((w) => FUNCTION_WORDS.has(w) || w.length < 3) || isRoleOrPronoun(e.text)) return false;
  return PLACE_BEFORE.test(lineAround(text, e.start));
}

/** Common words that are never part of a name ("who wrote it", "the client"). */
const FUNCTION_WORDS = new Set(
  (
    'who whom whose what which when where why how it its this that these those he she they them his her their we us our you your me my i a an the to of in on at for from by with and or ' +
    'wrote write writes written sent send says said is are was were be been has have had do does did will would can could should may might ' +
    'wer wen wem wessen was wann wo warum wie es er sie ihr ihm ihn wir uns du dich der die das ein eine und oder von zu mit für hat ist sind war schrieb ' +
    'qui que quoi quand où pourquoi comment il elle ils elles le la les un une et ou de du des à pour avec a est sont était écrit ' +
    'chi che cosa quando dove perché come lui lei loro il lo la gli le un una e o di da per con ha è sono era scritto'
  ).split(' '),
);

/** Words next to a name that are not part of it: verbs of asking, greetings, titles, prepositions. */
const NOT_NAME_NEIGHBOUR = new Set(
  (
    'about tell ask asked call called meet met mail email write wrote send sent like said says told thanks thank dear hello hey hi ' +
    'without into onto over under after before since until than then also just only even still please mr mrs ms dr prof sir madam ' +
    'über mit nach bei frag schreib sag danke liebe lieber hallo grüezi herr frau dass auch noch nur ' +
    'sur avec pour chez merci cher chère bonjour madame monsieur aussi ' +
    'per con su ciao caro cara grazie signor signora anche'
  ).split(' '),
);

/**
 * Words right next to a protected name that were not protected themselves: "steve" in "about steve [PERSON-1]". Offered
 * in the workspace as one-click additions. Before a name any plain word; after it only a capitalised one (a lowercase
 * word after a name is usually a verb: "Eismann hosts").
 */
export function nameNeighbours(text: string, entities: { start: number; end: number; type: string }[], max = 3): string[] {
  const sorted = [...entities].sort((a, b) => a.start - b.start);
  const covered = (s: number, e: number) => sorted.some((x) => s < x.end && x.start < e);
  const ok = (w: string) => {
    const l = w.toLowerCase();
    return w.length >= 3 && !FUNCTION_WORDS.has(l) && !NOT_NAME_NEIGHBOUR.has(l) && !isRoleOrPronoun(w);
  };
  const out: string[] = [];
  for (const e of sorted) {
    if (e.type !== 'PERSON' || out.length >= max) continue;
    const before = /(\p{L}[\p{L}'’]*)[ \t]$/u.exec(text.slice(Math.max(0, e.start - 40), e.start))?.[1];
    if (before && ok(before) && !covered(e.start - before.length - 1, e.start - 1) && !out.includes(before)) out.push(before);
    const after = /^[ \t](\p{Lu}[\p{L}'’]*)/u.exec(text.slice(e.end, e.end + 40))?.[1];
    if (after && ok(after) && !covered(e.end + 1, e.end + 1 + after.length) && !out.includes(after)) out.push(after);
  }
  return out.slice(0, max);
}

/** Text typed casually in lowercase ("i am maria keller and need …"): capitals carry no signal there. */
function isCasualLowercase(text: string): boolean {
  const words = text.match(/\p{L}[\p{L}'’-]*/gu) ?? [];
  if (words.length < 4) return false;
  const capital = words.slice(1).filter((w) => w !== 'I' && /^\p{Lu}/u.test(w)).length;
  return capital / (words.length - 1) < 0.04;
}

function lineAround(text: string, start: number) {
  const ls = text.lastIndexOf('\n', start - 1) + 1;
  return text.slice(ls, start);
}

/** Words that make an ALL-CAPS run a phrase, not a name ("A" is not an initial when it follows a verb). */
const CAPS_PHRASE_WORDS = new Set(
  'a an the of to for with will be is are was were not no has have had nominated attending attend reminder meeting payment invoice balance late sold estate'.split(' '),
);

/**
 * Keep a model detection? Applies to PERSON / ORG / LOCATION from models only.
 * - roles, pronouns and generic institutions are dropped
 * - spans starting lowercase are dropped unless they sit in a chat/greeting context
 */
export function passesProperNounGate(e: Entity, text: string): boolean {
  if (e.source !== 'ner' && e.source !== 'jev') return true;
  if (e.type !== 'PERSON' && e.type !== 'ORG' && e.type !== 'LOCATION') return true;
  if (isRoleOrPronoun(e.text)) return false;
  // ALL-CAPS phrases are title-cased for the model, which then reads "NOMINATED A PROXY" or "WILL BE ATTENDING" as a
  // name. Names don't contain articles or such verbs.
  if (e.type === 'PERSON' && e.text === e.text.toUpperCase() && /\s/.test(e.text.trim()) && e.text.split(/\s+/).some((w) => CAPS_PHRASE_WORDS.has(w.toLowerCase()))) return false;
  const first = norm(e.text)[0] ?? '';
  if (first && first === first.toLowerCase() && first !== first.toUpperCase()) {
    const before = lineAround(text, e.start);
    // "steve Eismann": a person whose later part is capitalised is a name typed carelessly, not a phrase.
    const capitalisedLater = e.type === 'PERSON' && /\s\p{Lu}/u.test(norm(e.text));
    const placeAfterPrep = e.type === 'LOCATION' && PLACE_BEFORE.test(before);
    if (!capitalisedLater && !placeAfterPrep && !CHAT_LINE.test('\n' + before) && !GREETING_NEAR.test(before) && !RELATION_NEAR.test(before) && !isCasualLowercase(text)) return false;
    // A lowercase "name" made of everyday words is a phrase, not a person: "who wrote it".
    if (norm(e.text).toLowerCase().split(/\s+/).some((w) => FUNCTION_WORDS.has(w.replace(/[.,;:!?'’]/g, '')))) return false;
  }
  return true;
}

/** First names that are also everyday lowercase words ("please mark the date", "max 5 items", "bis august"). */
const COMMON_WORD_NAMES = new Set(
  (
    'mark will bill grace rose may june april august joy hope faith summer art pat sue rob jack frank chase hunter max ' +
    'ben don dean drew gene guy herb jean jay lee les miles ray rich rusty sandy sky storm victor wade warren ' +
    'amber angel autumn crystal dawn destiny ginger holly iris ivy jade jasmine lily olive pearl ruby violet ' +
    'liebe hoffnung sonne rosa mai juni juli august linde engel ernst frank frei friedrich ' +
    'claire rené pierre ' +
    'chiara sole mare luce rosa'
  ).split(' '),
);
/**
 * Keep a PERSON found by the lowercase pass (see pipeline.ts)? "hans meier" (first + last name) is convincing on its
 * own; a single lowercase word ("anna", but also "date" in "mark the date") needs a near-certain score, the usual
 * chat-context check and must not be an everyday word.
 */
export function passesLowercaseNameGate(e: Entity, text: string): boolean {
  const v = norm(e.text);
  if (isRoleOrPronoun(v)) return false;
  const words = v.toLowerCase().split(/\s+/).map((w) => w.replace(/[.,;:!?'’]/g, ''));
  if (words.some((w) => FUNCTION_WORDS.has(w))) return false;
  if (words.length >= 2) return e.score >= 0.95;
  return e.score >= 0.99 && !COMMON_WORD_NAMES.has(words[0]) && passesProperNounGate(e, text);
}

/**
 * `wide` (a name found with every lowercase word capitalised, or by the span model) contains `narrow` (a name already
 * found) and only adds lowercase words around it: "steve Eismann" ⊃ "Eismann". Those words are the rest of the name,
 * unless they are function words, roles or pronouns ("about", "dear", "my").
 */
export function extendsNameByLowercaseWords(wide: Entity, narrow: Entity, text: string): boolean {
  if (wide.start > narrow.start || wide.end < narrow.end || (wide.start === narrow.start && wide.end === narrow.end)) return false;
  const extra = `${text.slice(wide.start, narrow.start)} ${text.slice(narrow.end, wide.end)}`.trim();
  const words = extra.split(/[\s-]+/).filter(Boolean);
  return words.length > 0 && words.length <= 2 && words.every((w) => /^\p{Ll}[\p{Ll}'’]+$/u.test(w) && !FUNCTION_WORDS.has(w) && !isRoleOrPronoun(w));
}

const STREET_SHAPE = /(?:str\.?|straße|strasse|gasse|weg|platz|allee|damm|ufer)(?:[ \t,.]|$)|(?<![\p{L}\p{N}])(?:OG|EG|UG|DG)(?![\p{L}\p{N}])|(?<![\p{N}])\d{5}(?![\p{N}])/iu;

/**
 * A model "person" or "organisation" that is shaped like an address ("OG, Marktstr", "Rosenweg 3") is an address:
 * keep it protected, but under the right label so the AI isn't asked who "[PERSON-1]" is when it's a street.
 */
const STREET_WORD = /\b(?:street|st|road|rd|avenue|ave|lane|drive|way|square|boulevard|rue|chemin|avenue|place|via|viale|piazza|corso)\b/i;

export function retypeByShape(e: Entity): Entity {
  if (e.source !== 'ner' && e.source !== 'jev') return e;
  // The span model calls a lone town an address ("lives in zug" → [ADDRESS]): without a number or street it is a place.
  if (e.type === 'ADDRESS') return !/\d/.test(e.text) && !STREET_SHAPE.test(e.text) && !STREET_WORD.test(e.text) && e.text.trim().split(/\s+/).length <= 3 ? { ...e, type: 'LOCATION' } : e;
  if (e.type !== 'PERSON' && e.type !== 'ORG') return e;
  return STREET_SHAPE.test(e.text) ? { ...e, type: 'ADDRESS' } : e;
}

// ---------------------------------------------------------------- catalog (Rules sheet)

const F = 'filters.ts';
export const FILTERS_CATALOG: import('./types').RuleInfo[] = [
  { id: 'roles', group: 'exclude', type: 'PERSON/ORG', file: F, definition: 'Roles are not names: model hits that are only a role (applicant, tenant, Beschwerdeführerin, locataire …) are dropped', examples: [], words: [...ROLES] },
  { id: 'role-lead', group: 'exclude', type: 'PERSON/ORG', file: F, definition: 'Determiners and ordinals in front of a role ("the second applicant")', examples: ['the ', 'die ', 'second '], re: LEAD },
  { id: 'pronouns', group: 'exclude', type: 'PERSON', file: F, definition: 'Pronouns are not names', examples: [], words: [...PRONOUNS] },
  { id: 'street-shape', group: 'exclude', type: 'PERSON/ORG', file: F, definition: 'A model name hit shaped like a street, floor or 5-digit postcode is retyped as an address', examples: ['Marktstr. ', '3. OG', '47798'], re: STREET_SHAPE },
];
