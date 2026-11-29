// MARITAL_STATUS and OCCUPATION: personal information under POPIA and GDPR that the models have no label for.
// Found where they are stated about someone, never as loose words ("a single payment", "the position of the meter"):
//  1. form fields — "Marital status Single", "Zivilstand: ledig", "Position Teacher", "Beruf: Informatiker"
//     (tables with these labels as header or key column are handled by detectByColumn in structured.ts)
//  2. statements — "is divorced", "ist verheiratet", "works as an electrician", "Der Mieter Kaiser ist Lehrer"
import type { Entity, EntityType, RuleInfo } from './types';

const MARITAL_LABEL = String.raw`(?:Marital[ ]status|Civil[ ]status|Relationship[ ]status|Familienstand|Zivilstand|[ÉE]tat[ ]civil|Situation[ ]familiale|Stato[ ]civile)`;
const OCCUPATION_LABEL = String.raw`(?:Occupation|Profession|Job[ ]title|Job|Position|Designation|Beruf|Berufsbezeichnung|T[äa]tigkeit|Funktion|M[ée]tier|Fonction|Professione|Occupazione|Mansione)`;

// Marital states in EN/DE/FR/IT (with feminine forms).
const MARITAL_WORDS = String.raw`(?:single|married|divorced|widowed|widow|widower|separated|engaged|in[ ]a[ ]civil[ ]partnership|civil[ ]partnership|life[ ]partner(?:ship)?|cohabiting|ledig|verheiratet|geschieden|verwitwet|getrennt(?:[ ]lebend)?|verlobt|eingetragene[ ]Partnerschaft|in[ ]eingetragener[ ]Partnerschaft|c[ée]libataire|mari[ée]e?|divorc[ée]e?|veuf|veuve|s[ée]par[ée]e?|pacs[ée]e?|celibe|nubile|coniugat[oa]|sposat[oa]|divorziat[oa]|vedov[oa]|separat[oa]|unione[ ]domestica)`;

// Common jobs, for statements without a label ("ist Lehrer", "is a nurse"). DE with feminine -in / -frau forms.
const JOBS = [
  // en
  'teacher', 'nurse', 'electrician', 'plumber', 'engineer', 'software developer', 'developer', 'programmer', 'accountant', 'lawyer', 'attorney', 'doctor',
  'physician', 'dentist', 'pharmacist', 'police officer', 'firefighter', 'paramedic', 'carpenter', 'builder', 'mechanic', 'driver', 'truck driver',
  'taxi driver', 'chef', 'cook', 'waiter', 'waitress', 'cashier', 'cleaner', 'domestic worker', 'gardener', 'security guard', 'farmer', 'pensioner',
  'retiree', 'student', 'unemployed', 'self-employed', 'consultant', 'manager', 'sales representative', 'salesperson', 'secretary', 'receptionist',
  'social worker', 'pilot', 'architect', 'designer', 'journalist', 'artist', 'musician', 'hairdresser', 'soldier', 'clerk', 'banker', 'civil servant',
  'caregiver', 'carer', 'nanny', 'midwife', 'psychologist', 'therapist', 'lecturer', 'professor', 'researcher', 'scientist', 'technician', 'welder',
  // de
  'Lehrer', 'Lehrerin', 'Krankenpfleger', 'Krankenschwester', 'Pflegefachfrau', 'Pflegefachmann', 'Elektriker', 'Elektrikerin', 'Installateur',
  'Ingenieur', 'Ingenieurin', 'Softwareentwickler', 'Softwareentwicklerin', 'Informatiker', 'Informatikerin', 'Programmierer', 'Buchhalter',
  'Buchhalterin', 'Anwalt', 'Anwältin', 'Rechtsanwalt', 'Rechtsanwältin', 'Arzt', 'Ärztin', 'Zahnarzt', 'Zahnärztin', 'Apotheker', 'Apothekerin',
  'Polizist', 'Polizistin', 'Feuerwehrmann', 'Schreiner', 'Schreinerin', 'Tischler', 'Maurer', 'Mechaniker', 'Mechanikerin', 'Fahrer', 'Fahrerin',
  'Koch', 'Köchin', 'Kellner', 'Kellnerin', 'Kassierer', 'Kassiererin', 'Reinigungskraft', 'Gärtner', 'Gärtnerin', 'Landwirt', 'Landwirtin',
  'Rentner', 'Rentnerin', 'Pensionär', 'Pensionärin', 'Student', 'Studentin', 'arbeitslos', 'selbständig', 'selbstständig', 'Berater', 'Beraterin',
  'Verkäufer', 'Verkäuferin', 'Sekretärin', 'Sozialarbeiter', 'Sozialarbeiterin', 'Architekt', 'Architektin', 'Journalist', 'Journalistin',
  'Friseur', 'Friseurin', 'Coiffeur', 'Coiffeuse', 'Bauleiter', 'Bauleiterin', 'Beamter', 'Beamtin', 'Kaufmann', 'Kauffrau', 'Erzieher', 'Erzieherin',
  'Hebamme', 'Physiotherapeut', 'Physiotherapeutin', 'Psychologe', 'Psychologin', 'Techniker', 'Technikerin', 'Hausmeister', 'Hauswart',
  // fr / it
  'enseignant', 'enseignante', 'infirmier', 'infirmière', 'électricien', 'électricienne', 'ingénieur', 'ingénieure', 'avocat', 'avocate', 'médecin',
  'retraité', 'retraitée', 'étudiant', 'étudiante', 'chômeur', 'chômeuse', 'insegnante', 'infermiere', 'infermiera', 'elettricista', 'ingegnere',
  'avvocato', 'avvocata', 'medico', 'pensionato', 'pensionata', 'studente', 'studentessa', 'disoccupato', 'disoccupata',
];
const esc = (s: string) => s.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
const JOB_WORDS = `(?:${[...new Set(JOBS)].sort((a, b) => b.length - a.length).map(esc).join('|')})`;
const NB = '(?<![\\p{L}\\p{N}])';
const NA = '(?![\\p{L}\\p{N}])';

// A form field: the label at the start of a line, then ":" / a tab / spaces, then the value up to the line's end.
const FIELD = (label: string, value: string) => new RegExp(`(?:^|\\n)[ \\t]*${label}[ \\t]*(?::|\\t|[ ]{1,3})[ \\t]*(${value})[ \\t]*(?=[\\n.,;]|$)`, 'giu');
const MARITAL_FIELD = FIELD(MARITAL_LABEL, MARITAL_WORDS);
// Any job name in a field: 1–5 words of letters ("Teacher", "Senior Software Engineer", "Pflegefachfrau HF").
const OCCUPATION_FIELD = FIELD(OCCUPATION_LABEL, String.raw`\p{L}[\p{L}'’./&-]*(?:[ ]\p{L}[\p{L}'’./&-]*){0,4}`);

// Statements about someone.
const MARITAL_SAID = new RegExp(
  `${NB}(?:is|am|are|was|were|now|recently|got|ist|bin|sind|war|est|suis|sont|è|sono)[ ]+(?:(?:now|currently|recently|newly|happily|jetzt|seit[ ]kurzem|frisch|nun)[ ]+)?(${MARITAL_WORDS})${NA}`,
  'giu',
);
const MARITAL_ROLE = new RegExp(`${NB}(single[ ](?:mother|father|parent|mom|mum|dad)|alleinerziehend(?:e|er)?|m[èe]re[ ]c[ée]libataire|ragazza[ ]madre)${NA}`, 'giu');
const OCCUPATION_SAID = new RegExp(
  `${NB}(?:works[ ]as|working[ ]as|worked[ ]as|employed[ ]as|job[ ]as|arbeitet[ ]als|t[äa]tig[ ]als|besch[äa]ftigt[ ]als|travaille[ ]comme|lavora[ ]come)[ ]+(?:an?[ ]|eine?[ ]|un(?:e)?[ ])?(\\p{L}[\\p{L}'’-]*(?:[ ]\\p{L}[\\p{L}'’-]*){0,2})`,
  'giu',
);
const OCCUPATION_IS = new RegExp(`${NB}(?:is[ ]an?|ist(?:[ ]von[ ]Beruf)?|est|è)[ ]+(${JOB_WORDS})${NA}`, 'giu');
// Words that end a job phrase after "works as": "works as a teacher at …", "arbeitet als Lehrer in …".
const PHRASE_STOP = /[ ](?:at|in|for|with|since|and|bei|in|für|seit|und|chez|pour|depuis|et|presso|per|da|e)(?:[ ].*)?$/i;

const ent = (text: string, start: number, value: string, type: EntityType, score = 0.9): Entity => ({ start, end: start + value.length, text: value, type, source: 'regex', score });

export function detectDemographic(text: string): Entity[] {
  const out: Entity[] = [];
  const add = (re: RegExp, type: EntityType, trim?: (v: string) => string) => {
    re.lastIndex = 0;
    for (const m of text.matchAll(re)) {
      let v = m[1];
      if (trim) v = trim(v);
      v = v.replace(/[ .,;:]+$/, '');
      if (v.length < 2 || /\d/.test(v)) continue;
      out.push(ent(text, m.index! + m[0].lastIndexOf(m[1]), v, type));
    }
  };
  add(MARITAL_FIELD, 'MARITAL_STATUS');
  add(MARITAL_SAID, 'MARITAL_STATUS');
  add(MARITAL_ROLE, 'MARITAL_STATUS');
  add(OCCUPATION_FIELD, 'OCCUPATION', (v) => v.replace(PHRASE_STOP, ''));
  add(OCCUPATION_SAID, 'OCCUPATION', (v) => v.replace(PHRASE_STOP, ''));
  add(OCCUPATION_IS, 'OCCUPATION');
  return out;
}

// ---------------------------------------------------------------- catalog (Rules sheet)

const D = 'demographic.ts';
export const DEMOGRAPHIC_CATALOG: RuleInfo[] = [
  { id: 'marital-field', group: 'detect', type: 'MARITAL_STATUS', file: D, definition: 'Marital status after its label at the start of a line (Marital status, Civil status, Familienstand, Zivilstand, État civil, Stato civile)', examples: ['Marital status Single', 'Zivilstand: ledig', 'État civil : mariée'], conditions: 'Value must be a marital word (single, married, divorced, widowed, ledig, verheiratet, célibataire, coniugato …)', re: MARITAL_FIELD },
  { id: 'marital-said', group: 'detect', type: 'MARITAL_STATUS', file: D, definition: 'Marital word after a verb about someone (is / am / was / ist / est / è, optionally now / recently)', examples: ['is divorced', 'ist verheiratet', 'recently married', 'est veuve'], re: MARITAL_SAID },
  { id: 'marital-role', group: 'detect', type: 'MARITAL_STATUS', file: D, definition: 'Roles that state a marital status', examples: ['single mother', 'alleinerziehend', 'mère célibataire'], re: MARITAL_ROLE },
  { id: 'occupation-field', group: 'detect', type: 'OCCUPATION', file: D, definition: 'Occupation after its label at the start of a line (Occupation, Profession, Job title, Position, Beruf, Tätigkeit, Funktion, Métier, Professione …)', examples: ['Position Teacher', 'Beruf: Informatiker', 'Job title Senior Software Engineer'], conditions: '1–5 words, no digits; cut before at / in / for / bei / chez …', re: OCCUPATION_FIELD },
  { id: 'occupation-said', group: 'detect', type: 'OCCUPATION', file: D, definition: 'Occupation after works as / employed as / arbeitet als / travaille comme / lavora come', examples: ['works as an electrician', 'arbeitet als Bauleiter', 'travaille comme infirmière'], conditions: 'Up to 3 words; cut before at / in / for / bei / chez …', re: OCCUPATION_SAID },
  { id: 'occupation-is', group: 'detect', type: 'OCCUPATION', file: D, definition: `Job from a list of ${new Set(JOBS).size} common jobs (EN/DE/FR/IT) after is a / ist / est / è`, examples: ['Der Mieter Kaiser ist Lehrer', 'she is a nurse', 'è infermiera'], re: OCCUPATION_IS },
];
