export type Language = "en" | "zh";

export type TranslationDirection = "en-to-zh" | "zh-to-en";

export type BlockType = "heading-1" | "heading-2" | "heading-3" | "paragraph";

export type RewriteStyle = "natural" | "concise" | "formal";

export const REWRITE_STYLE_LABELS: Record<RewriteStyle, string> = {
  natural: "更自然",
  concise: "更简洁",
  formal: "更正式",
};

export type DomainPreset =
  | "general"
  | "academic"
  | "technical"
  | "business"
  | "literary";

export const DOMAIN_PRESET_LABELS: Record<DomainPreset, string> = {
  general: "通用标准",
  academic: "学术论文",
  technical: "技术文档",
  business: "商务法务",
  literary: "人文出版",
};

export interface GlossaryEntry {
  id: string;
  en: string;
  zh: string;
  enabled: boolean;
}

export interface GlossaryTermPair {
  en: string;
  zh: string;
}

export interface CustomClientSettings {
  /** User-supplied Gemini API key (BYOK); empty string means use server env if available */
  apiKey: string;
  /** User-selected Gemini model ID */
  model: string;
  /** Default false: keep key in memory only; true: persist in user's own browser localStorage */
  rememberInBrowser: boolean;
  /** Domain tone preset for tailored translation & rewriting */
  domainPreset: DomainPreset;
  /** Optional free-text translation rule (e.g. "保留英文人名不音译") */
  customInstruction: string;
}

export type PairTranslationStatus =
  | "idle"
  | "queued"
  | "translating"
  | "conflict"
  | "error"
  | "missing_key";

export interface SentencePair {
  /** Stable unique identifier per sentence pair (never derived from sentence text) */
  id: string;
  en: string;
  zh: string;
  /** Incremented whenever English text is modified */
  enRevision: number;
  /** Incremented whenever Chinese text is modified */
  zhRevision: number;
  status: PairTranslationStatus;
  activeDirection?: TranslationDirection;
  /** Monotonic request token ensuring only the newest in-flight request can commit */
  activeRequestId?: number;
  errorMessage?: string;
}

export interface DocumentBlock {
  id: string;
  type: BlockType;
  pairs: SentencePair[];
}

export interface BilingualDocument {
  id: string;
  title: string;
  sourceLabel: string;
  isSample: boolean;
  blocks: DocumentBlock[];
}

export interface ActiveSelection {
  pairId: string;
  lang: Language;
}

export interface RewriteProposal {
  pairId: string;
  lang: Language;
  style: RewriteStyle;
  /** Snapshot of source sentence when rewrite was requested */
  originalText: string;
  /** Source revision at request time */
  sourceRevision: number;
  rewrittenText: string;
  status: "loading" | "ready" | "error" | "missing_key";
  requestId: number;
  errorMessage?: string;
}

export interface TypoIssue {
  id: string;
  pairId: string;
  lang: Language;
  /** Exact sentence snapshot when check ran; if sentence changes manually, issue becomes invalid */
  sourceSnapshot: string;
  original: string;
  suggestion: string;
  reason: string;
  startOffset: number;
  endOffset: number;
  status: "open" | "ignored" | "accepted";
}

export interface ApiErrorPayload {
  code?: "MISSING_API_KEY" | "BAD_REQUEST" | "UPSTREAM_ERROR";
  error: string;
}
