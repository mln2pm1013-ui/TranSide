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

export type LlmProviderType = "gemini" | "openai-compatible";

export type LlmVendorPreset =
  | "gemini"
  | "deepseek"
  | "openai"
  | "qwen"
  | "openrouter";

export interface VendorPresetMeta {
  id: LlmVendorPreset;
  label: string;
  shortLabel: string;
  provider: LlmProviderType;
  defaultBaseUrl: string;
  keyPlaceholder: string;
  keyPortalUrl: string;
  keyPortalLabel: string;
  models: Array<{ id: string; label: string }>;
}

export const LLM_VENDOR_PRESETS: Record<LlmVendorPreset, VendorPresetMeta> = {
  gemini: {
    id: "gemini",
    label: "Google Gemini",
    shortLabel: "Gemini",
    provider: "gemini",
    defaultBaseUrl: "",
    keyPlaceholder: "粘贴 AIza... 开头的 Gemini API Key",
    keyPortalUrl: "https://aistudio.google.com/apikey",
    keyPortalLabel: "Google AI Studio 免费获取 ↗",
    models: [
      { id: "gemini-2.5-flash", label: "gemini-2.5-flash（推荐 · 均衡高速）" },
      {
        id: "gemini-2.5-flash-lite",
        label: "gemini-2.5-flash-lite（极速 · 免费额度宽裕）",
      },
      { id: "gemini-2.5-pro", label: "gemini-2.5-pro（高精度复杂长句）" },
    ],
  },
  deepseek: {
    id: "deepseek",
    label: "DeepSeek",
    shortLabel: "DeepSeek",
    provider: "openai-compatible",
    defaultBaseUrl: "https://api.deepseek.com/v1",
    keyPlaceholder: "粘贴 sk-... 开头的 DeepSeek API Key",
    keyPortalUrl: "https://platform.deepseek.com/api_keys",
    keyPortalLabel: "DeepSeek 开放平台获取 ↗",
    models: [
      { id: "deepseek-chat", label: "deepseek-chat（DeepSeek-V3 · 推荐）" },
      { id: "deepseek-reasoner", label: "deepseek-reasoner（深度推理 R1）" },
    ],
  },
  openai: {
    id: "openai",
    label: "OpenAI",
    shortLabel: "OpenAI",
    provider: "openai-compatible",
    defaultBaseUrl: "https://api.openai.com/v1",
    keyPlaceholder: "粘贴 sk-... 开头的 OpenAI API Key",
    keyPortalUrl: "https://platform.openai.com/api-keys",
    keyPortalLabel: "OpenAI Platform 获取 ↗",
    models: [
      { id: "gpt-4o-mini", label: "gpt-4o-mini（推荐 · 轻快高性价比）" },
      { id: "gpt-4o", label: "gpt-4o（旗舰多语种精翻）" },
    ],
  },
  qwen: {
    id: "qwen",
    label: "阿里百炼 Qwen",
    shortLabel: "Qwen",
    provider: "openai-compatible",
    defaultBaseUrl: "https://dashscope.aliyuncs.com/compatible-mode/v1",
    keyPlaceholder: "粘贴 sk-... 开头的百炼 DashScope API Key",
    keyPortalUrl: "https://bailian.console.aliyun.com/",
    keyPortalLabel: "阿里云百炼控制台获取 ↗",
    models: [
      { id: "qwen-plus", label: "qwen-plus（推荐 · 中英互译均衡）" },
      { id: "qwen-max", label: "qwen-max（高阶出版级语感）" },
      { id: "qwen-turbo", label: "qwen-turbo（极速响应）" },
    ],
  },
  openrouter: {
    id: "openrouter",
    label: "OpenRouter",
    shortLabel: "OpenRouter",
    provider: "openai-compatible",
    defaultBaseUrl: "https://openrouter.ai/api/v1",
    keyPlaceholder: "粘贴 sk-or-... 开头的 OpenRouter Key",
    keyPortalUrl: "https://openrouter.ai/keys",
    keyPortalLabel: "OpenRouter Keys 获取 ↗",
    models: [
      {
        id: "deepseek/deepseek-chat",
        label: "deepseek/deepseek-chat（热门高性价比）",
      },
      { id: "openai/gpt-4o-mini", label: "openai/gpt-4o-mini" },
      {
        id: "google/gemini-2.5-flash",
        label: "google/gemini-2.5-flash",
      },
    ],
  },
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
  provider: LlmProviderType;
  vendorPreset: LlmVendorPreset;
  /** User-supplied API key (BYOK); empty string means use server env if provider === "gemini" */
  apiKey: string;
  /** Selected model ID */
  model: string;
  /** Optional custom HTTPS Base URL for OpenAI-compatible gateways */
  baseUrl: string;
  /** Default false: keep key in memory only; true: persist in user's own browser localStorage */
  rememberInBrowser: boolean;
  /** Domain tone preset for tailored translation & rewriting */
  domainPreset: DomainPreset;
  /** Optional free-text translation rule */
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
