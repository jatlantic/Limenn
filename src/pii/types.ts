export type EntityType =
  | 'PERSON'
  | 'ORG'
  | 'LOCATION'
  | 'ADDRESS'
  | 'EMAIL'
  | 'PHONE'
  | 'IBAN'
  | 'CREDIT_CARD'
  | 'NATIONAL_ID'
  | 'ID_NUMBER'
  /** Case / file reference (Aktenzeichen): "Az. 12 O 345/24". */
  | 'CASE_REF'
  | 'DATE'
  /** Vehicle number plate: "ZH 123456", "M-AB 1234", "CA 123-456". */
  | 'VEHICLE_PLATE'
  | 'IP'
  | 'URL'
  | 'POSTAL_CODE'
  | 'HEALTH'
  /** Married, single, divorced, widowed … ("Marital status Single", "Zivilstand: ledig"). */
  | 'MARITAL_STATUS'
  /** Job or profession ("Position Teacher", "Beruf: Informatiker", "Der Mieter ist Lehrer"). */
  | 'OCCUPATION'
  | 'FINANCIAL';

export type Source = 'regex' | 'ner' | 'jev' | 'manual';

/**
 * A hand-written rule, as listed in the "Rules" sheet of the benchmark workbook (pii-data/bench/results/*.xlsx).
 * Every module keeps the definitions next to its patterns; a test checks that each example matches its pattern.
 */
export interface RuleInfo {
  id: string;
  /** detect: finds values · table: column/key labels · join: grows or merges values · exclude: keeps text readable */
  group: 'detect' | 'table' | 'join' | 'exclude';
  /** Entity type produced (detect/table/join) or affected (exclude). */
  type: string;
  file: string;
  definition: string;
  /** Texts the pattern must match (checked by tests/rules-catalog.test.ts). */
  examples: string[];
  /** Extra checks on a match (checksums, context words, length limits). */
  conditions?: string;
  re?: RegExp;
  /** For word lists that are not a single pattern. */
  words?: readonly string[];
  /** Extra check run on a match of `re` (e.g. a checksum), applied to the examples too. */
  validate?: (m: string) => boolean;
}

export interface Entity {
  start: number;
  end: number;
  text: string;
  type: EntityType;
  source: Source;
  score: number;
}

/** A span that stages 1+2 were unsure about, to be decided by the classifier. */
export interface Candidate {
  start: number;
  end: number;
  text: string;
  context: string;
  hint?: EntityType;
}

/** Result of an optional stage-3 classifier for uncertain spans (implemented by jev.ts in the desktop app). */
export interface ClassifierResult {
  entities: Entity[];
  costUsd: number;
  decisions: { candidate: Candidate; answer?: { choice: string; probabilities?: Record<string, number> } }[];
}

export type Classifier = (candidates: Candidate[], settings: Settings) => Promise<ClassifierResult>;

export interface Settings {
  openrouterKey: string;
  jevModel: string;
  jevThreshold: number;
  nerModel: string;
  nerThreshold: number;
  enableNer: boolean;
  enableJev: boolean;
  /** Terms never redacted (assistant names, your own product names, ...). */
  allowList: string[];
  /** Keep the placeholder mapping across browser restarts (stored locally, never sent anywhere). */
  persistMapping: boolean;
  /** Keep chats (and chat projects) after the browser closes: encrypted in this browser's storage, with the mapping
   *  they need. Off: chats live only for the browser session. */
  keepChats: boolean;
  /** 'none': amounts stay (the AI can calculate); 'context': only amounts next to salary/rent/debt… words; 'all': every money amount. */
  financialPolicy: 'none' | 'context' | 'all';
  /** Thresholds for combining a token model with a span model (see ensemble.ts); optional overrides. */
  ensemble?: Partial<import('./ensemble').EnsembleThresholds>;
  /** Next-generation span detector (local, CPU): off, only for vault documents (prepared ahead of time), or everywhere. */
  nextGen: 'off' | 'vault' | 'all';
  /** Document vault (beta): a linked folder whose documents are prepared ahead of time. Off by default. */
  docVault: boolean;
  /** Types sent unchanged (switched off in "What limenn replaces"); an organisation's locked policy overrides it. */
  disabledTypes: EntityType[];
  /** Word, Excel and PowerPoint files go out as cleaned copies of the same file instead of text (3.1). */
  sameFormat: boolean;
  /** The law chosen under "Start from a law" (marks its types, sets the examples); '' = none. */
  jurisdiction?: 'fadp' | 'gdpr' | 'popia' | '';
}

export const DEFAULT_SETTINGS: Settings = {
  openrouterKey: '',
  jevModel: 'typesafe/jev-1.13',
  jevThreshold: 0.6,
  nerModel: 'Xenova/distilbert-base-multilingual-cased-ner-hrl',
  nerThreshold: 0.85,
  enableNer: true,
  enableJev: true,
  allowList: ['Claude', 'Anthropic', 'ChatGPT', 'OpenAI'],
  persistMapping: false,
  keepChats: false,
  financialPolicy: 'none',
  nextGen: 'vault',
  docVault: false,
  disabledTypes: [],
  sameFormat: true,
};
