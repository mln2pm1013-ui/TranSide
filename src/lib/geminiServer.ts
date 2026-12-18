import { selectPrioritizedGlossary } from "./glossaryMatcher";
import type {
  DomainPreset,
  GlossaryTermPair,
  Language,
  LlmProviderType,
  RewriteStyle,
  TypoIssue,
} from "./types";

export class GeminiServiceError extends Error {
  readonly code: "MISSING_API_KEY" | "BAD_REQUEST" | "UPSTREAM_ERROR";
  readonly status: number;

  constructor(
    code: "MISSING_API_KEY" | "BAD_REQUEST" | "UPSTREAM_ERROR",
    message: string,
    status: number
  ) {
    super(message);
    this.name = "GeminiServiceError";
    this.code = code;
    this.status = status;
  }
}

export const MISSING_KEY_USER_MESSAGE =
  "未检测到可用的 Gemini API 密钥。你可以点击右上角「客定 API」填入自己的免费 Gemini API Key，或在服务端配置 GEMINI_API_KEY。";

export function getServerGeminiConfig(): {
  configured: boolean;
  apiKey: string;
  model: string;
} {
  if (typeof window !== "undefined") {
    throw new Error("geminiServer must never be invoked on the client");
  }
  const apiKey = (process.env.GEMINI_API_KEY ?? "").trim();
  const model =
    (process.env.GEMINI_MODEL ?? "gemini-2.5-flash").trim() ||
    "gemini-2.5-flash";
  return {
    configured: apiKey.length > 0,
    apiKey,
    model,
  };
}

const ZERO_WIDTH_REGEX = /[\u200B-\u200D\uFEFF]/g;
const PRINTABLE_ASCII_REGEX = /^[\x20-\x7E]*$/;
const SAFE_MODEL_ID_REGEX = /^[A-Za-z0-9._:/-]{2,120}$/;

function cleanHeaderValue(raw: string | null): string {
  if (!raw) return "";
  return raw.replace(ZERO_WIDTH_REGEX, "").trim();
}

const ALLOWED_OPENAI_GATEWAYS: Record<string, string[]> = {
  "api.openai.com": ["/v1"],
  "api.deepseek.com": ["/v1", ""],
  "openrouter.ai": ["/api/v1"],
  "dashscope.aliyuncs.com": ["/compatible-mode/v1"],
  "dashscope-intl.aliyuncs.com": ["/compatible-mode/v1"],
  "api.siliconflow.cn": ["/v1"],
  "api.moonshot.cn": ["/v1"],
  "api.groq.com": ["/openai/v1"],
  "api.together.xyz": ["/v1"],
};

function isHardBlockedHostname(host: string): boolean {
  if (!host || host.includes("*") || host.endsWith(".")) return true;
  // Block IPv6 literals and raw colons
  if (host.startsWith("[") || host.endsWith("]") || host.includes(":")) {
    return true;
  }
  // Block all IPv4 dotted-quad or pure-integer IP literals (eliminates 127.0.0.1, 10/8, 172.16/12, 192.168/16, 169.254.169.254, 0.0.0.0)
  if (/^\d+(?:\.\d+){0,3}$/.test(host) || /^0x[0-9a-f]+$/i.test(host)) {
    return true;
  }
  // Block single-label hosts and local/internal suffixes
  if (!host.includes(".")) return true;
  if (
    host === "localhost" ||
    host.endsWith(".localhost") ||
    host.endsWith(".local") ||
    host.endsWith(".internal") ||
    host.endsWith(".home.arpa") ||
    host.endsWith(".lan") ||
    host.endsWith(".corp")
  ) {
    return true;
  }
  return false;
}

function getExtraAllowedHosts(): Set<string> {
  const raw = (process.env.EXTRA_ALLOWED_LLM_HOSTS ?? "").trim();
  if (!raw) return new Set();
  const set = new Set<string>();
  for (const part of raw.split(",")) {
    const h = part.trim().toLowerCase();
    if (!h || h.includes("/") || h.includes("*")) continue;
    if (isHardBlockedHostname(h)) continue;
    set.add(h);
  }
  return set;
}

/**
 * Validates and idempotently normalizes an OpenAI-compatible Base URL into a safe
 * `${origin}${prefix}/chat/completions` HTTPS endpoint.
 * Unconditionally blocks private/IP literals, non-HTTPS, non-443 ports, credentials,
 * path traversal, and unlisted hosts to prevent SSRF or API key exfiltration.
 */
export function validateAndNormalizeOpenAiEndpoint(rawBaseUrl: string): string {
  const cleaned = rawBaseUrl.replace(ZERO_WIDTH_REGEX, "").trim();
  if (!cleaned) {
    throw new GeminiServiceError(
      "BAD_REQUEST",
      "OpenAI 兼容模式缺少接口地址（Base URL）。",
      400
    );
  }
  if (cleaned.includes("\\") || cleaned.includes("..")) {
    throw new GeminiServiceError(
      "BAD_REQUEST",
      "自定义接口地址包含非法路径字符。",
      400
    );
  }

  let parsed: URL;
  try {
    parsed = new URL(cleaned);
  } catch {
    throw new GeminiServiceError(
      "BAD_REQUEST",
      "自定义接口地址不是有效的 HTTPS URL。",
      400
    );
  }

  if (parsed.protocol !== "https:") {
    throw new GeminiServiceError(
      "BAD_REQUEST",
      "为保障密钥传输安全，自定义接口地址仅支持 https:// 协议。",
      400
    );
  }
  if (parsed.username || parsed.password || parsed.search || parsed.hash) {
    throw new GeminiServiceError(
      "BAD_REQUEST",
      "自定义接口地址不得包含账号密码、查询参数或锚点。",
      400
    );
  }
  if (parsed.port !== "" && parsed.port !== "443") {
    throw new GeminiServiceError(
      "BAD_REQUEST",
      "自定义接口地址仅允许标准 HTTPS 443 端口。",
      400
    );
  }

  const host = parsed.hostname.toLowerCase();
  // Step 1: Unconditional SSRF hard block BEFORE checking any allowlist
  if (isHardBlockedHostname(host)) {
    throw new GeminiServiceError(
      "BAD_REQUEST",
      "不允许访问内网、本机或纯 IP 接口地址。",
      400
    );
  }

  // Normalize pathname idempotently (strip trailing slashes and optional `/chat/completions`)
  let pathPrefix = parsed.pathname.replace(/\/+$/, "");
  if (pathPrefix.endsWith("/chat/completions")) {
    pathPrefix = pathPrefix
      .slice(0, -"/chat/completions".length)
      .replace(/\/+$/, "");
  }

  const builtInPrefixes = ALLOWED_OPENAI_GATEWAYS[host];
  if (builtInPrefixes) {
    if (!builtInPrefixes.includes(pathPrefix)) {
      throw new GeminiServiceError(
        "BAD_REQUEST",
        `接口域名 ${host} 的路径前缀不在安全白名单内（标准路径：${builtInPrefixes[0] || "/"}）。`,
        400
      );
    }
    return `https://${host}${pathPrefix}/chat/completions`;
  }

  const extraHosts = getExtraAllowedHosts();
  if (extraHosts.has(host)) {
    if (pathPrefix && !/^(\/[A-Za-z0-9._-]+)+$/.test(pathPrefix)) {
      throw new GeminiServiceError(
        "BAD_REQUEST",
        "自定义网关路径格式无效。",
        400
      );
    }
    return `https://${host}${pathPrefix}/chat/completions`;
  }

  throw new GeminiServiceError(
    "BAD_REQUEST",
    `不支持接口域名 "${host}"。为保护你的 API Key，当前仅允许官方 HTTPS 网关白名单（Gemini、DeepSeek、OpenAI、阿里百炼、OpenRouter 等）。`,
    400
  );
}

export interface ResolvedLlmCredentials {
  provider: LlmProviderType;
  apiKey: string;
  model: string;
  baseUrl?: string;
}

/**
 * Resolves per-request BYOK header credentials with strict cross-provider isolation:
 * - When `provider === "openai-compatible"`, NEVER falls back to server `GEMINI_API_KEY`.
 * - When `provider === "gemini"`, completely ignores `x-user-base-url`.
 * Never logs or persists user-provided keys.
 */
export function resolveRequestGeminiCredentials(
  request: Request
): ResolvedLlmCredentials {
  const serverCfg = getServerGeminiConfig();
  const rawProvider = cleanHeaderValue(
    request.headers.get("x-user-llm-provider")
  );
  const provider: LlmProviderType =
    rawProvider === "openai-compatible" ? "openai-compatible" : "gemini";

  const headerKey =
    cleanHeaderValue(request.headers.get("x-user-api-key")) ||
    cleanHeaderValue(request.headers.get("x-user-gemini-key"));

  if (headerKey && !PRINTABLE_ASCII_REGEX.test(headerKey)) {
    throw new GeminiServiceError(
      "BAD_REQUEST",
      "API Key 包含无效的非 ASCII 字符，请重新复制粘贴纯文本密钥。",
      400
    );
  }

  const headerModel =
    cleanHeaderValue(request.headers.get("x-user-model")) ||
    cleanHeaderValue(request.headers.get("x-user-gemini-model"));

  const isModelValid =
    Boolean(headerModel) &&
    SAFE_MODEL_ID_REGEX.test(headerModel) &&
    !headerModel.includes("..");

  if (provider === "openai-compatible") {
    if (headerModel && !isModelValid) {
      throw new GeminiServiceError(
        "BAD_REQUEST",
        "所填模型 ID 格式无效，请检查模型名称。",
        400
      );
    }
    const rawBaseUrl =
      cleanHeaderValue(request.headers.get("x-user-base-url")) ||
      "https://api.openai.com/v1";
    return {
      provider: "openai-compatible",
      // Strict isolation: NEVER fall back to serverCfg.apiKey!
      apiKey: headerKey,
      model: isModelValid ? headerModel : "deepseek-chat",
      baseUrl: rawBaseUrl,
    };
  }

  return {
    provider: "gemini",
    apiKey: headerKey || serverCfg.apiKey,
    model: isModelValid ? headerModel : serverCfg.model,
    baseUrl: undefined,
  };
}

export const resolveRequestLlmCredentials = resolveRequestGeminiCredentials;

const DOMAIN_GUIDANCE: Record<DomainPreset, string> = {
  general: "准确、自然、流畅的标准书面语体。",
  academic: "严谨、客观、规范的学术论文语体，遵循学科通用术语规范。",
  technical: "清晰、精准、无歧义的工程与技术文档语体，保持参数与指令准确。",
  business: "专业、得体、措辞严密的商务与法务书面语体。",
  literary: "富有表现力、节奏自然、兼顾神韵与可读性的人文出版语体。",
};

export function sanitizeGlossaryList(raw: unknown): GlossaryTermPair[] {
  if (!Array.isArray(raw)) return [];
  const cleaned: GlossaryTermPair[] = [];
  for (const item of raw.slice(0, 500)) {
    if (!item || typeof item !== "object") continue;
    const rec = item as Record<string, unknown>;
    const en = typeof rec.en === "string" ? rec.en.trim() : "";
    const zh = typeof rec.zh === "string" ? rec.zh.trim() : "";
    if (en && zh && en.length <= 120 && zh.length <= 120) {
      cleaned.push({ en, zh });
    }
  }
  return cleaned;
}

export function sanitizeDomainPreset(raw: unknown): DomainPreset {
  if (
    raw === "general" ||
    raw === "academic" ||
    raw === "technical" ||
    raw === "business" ||
    raw === "literary"
  ) {
    return raw;
  }
  return "general";
}

export function sanitizeCustomInstruction(raw: unknown): string | undefined {
  if (typeof raw !== "string") return undefined;
  const trimmed = raw.trim().slice(0, 300);
  return trimmed.length > 0 ? trimmed : undefined;
}

function buildCustomizationLines(options: {
  glossary?: GlossaryTermPair[];
  domainPreset?: DomainPreset;
  customInstruction?: string;
  sourceText: string;
  sourceLang: Language;
}): string[] {
  const lines: string[] = [];
  if (options.domainPreset && options.domainPreset !== "general") {
    lines.push(`领域文风定位：${DOMAIN_GUIDANCE[options.domainPreset]}`);
  }
  if (options.customInstruction?.trim()) {
    lines.push(`用户客定翻译要求：${options.customInstruction.trim()}`);
  }
  if (options.glossary && options.glossary.length > 0) {
    const activeTerms = selectPrioritizedGlossary(
      options.sourceText,
      options.sourceLang,
      options.glossary
    );
    if (activeTerms.length > 0) {
      const formatted = activeTerms
        .map((g) => `${g.en} = ${g.zh}`)
        .join("；");
      lines.push(
        `强制术语表约束（若原句出现对应词汇，必须严格采用指定译法）：${formatted}`
      );
    }
  }
  return lines;
}

interface StructuredLlmCallOptions {
  provider?: LlmProviderType;
  baseUrl?: string;
  systemInstruction: string;
  userPrompt: string;
  jsonContractHint: string;
  responseSchema: Record<string, unknown>;
  temperature?: number;
  maxTokens?: number;
  fetchImpl?: typeof fetch;
  apiKey?: string;
  model?: string;
}

export function stripReasoningBlocks(rawText: string): string {
  return rawText.replace(/<think>[\s\S]*?<\/think>/gi, "").trim();
}

export function extractJsonObject(rawText: string): unknown {
  const cleaned = stripReasoningBlocks(rawText);
  try {
    return JSON.parse(cleaned);
  } catch {
    const fenced = cleaned.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      return JSON.parse(fenced[1].trim());
    }
    // Extract first balanced-looking JSON object or array
    const firstBrace = cleaned.indexOf("{");
    const lastBrace = cleaned.lastIndexOf("}");
    if (firstBrace !== -1 && lastBrace > firstBrace) {
      try {
        return JSON.parse(cleaned.slice(firstBrace, lastBrace + 1));
      } catch {
        // fall through
      }
    }
    const firstBracket = cleaned.indexOf("[");
    const lastBracket = cleaned.lastIndexOf("]");
    if (firstBracket !== -1 && lastBracket > firstBracket) {
      return JSON.parse(cleaned.slice(firstBracket, lastBracket + 1));
    }
    throw new Error("Invalid JSON returned from model");
  }
}

function isReasoningModel(modelId: string): boolean {
  return /reasoner|\br1\b|qwq|^o1(?:-|$)|^o3(?:-|$)|^o4(?:-|$)/i.test(modelId);
}

async function callOpenAiCompatibleStructured<T>(
  options: StructuredLlmCallOptions
): Promise<T> {
  const apiKey = (options.apiKey ?? "").replace(ZERO_WIDTH_REGEX, "").trim();
  const model = (options.model ?? "").trim() || "deepseek-chat";

  if (!apiKey) {
    throw new GeminiServiceError(
      "MISSING_API_KEY",
      "未检测到所选厂商的 API Key。请点击右上角「客定 API」粘贴对应厂商密钥后重试。",
      503
    );
  }

  const endpoint = validateAndNormalizeOpenAiEndpoint(
    options.baseUrl || "https://api.openai.com/v1"
  );
  const fetchFn = options.fetchImpl ?? fetch;

  // OpenAI / DeepSeek / Qwen `json_object` mode strictly requires the word "JSON" in messages
  const systemWithJsonContract = `${options.systemInstruction}\n\n请严格只输出符合要求的 JSON 格式结果（${options.jsonContractHint}），不要输出任何额外解释文字。`;

  const reasoning = isReasoningModel(model);

  const sendOnce = async (useJsonObjectFormat: boolean): Promise<Response> => {
    const payload: Record<string, unknown> = {
      model,
      messages: [
        { role: "system", content: systemWithJsonContract },
        { role: "user", content: options.userPrompt },
      ],
    };
    if (!reasoning && options.temperature !== undefined) {
      payload.temperature = options.temperature;
    }
    if (options.maxTokens !== undefined) {
      payload.max_tokens = options.maxTokens;
    }
    if (useJsonObjectFormat) {
      payload.response_format = { type: "json_object" };
    }

    return fetchFn(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Authorization: `Bearer ${apiKey}`,
      },
      body: JSON.stringify(payload),
      redirect: "error",
      signal: AbortSignal.timeout(35000),
    });
  };

  let response: Response;
  try {
    response = await sendOnce(!reasoning);
    // Fallback retry once without response_format if gateway returns HTTP 400 on json_object
    if (!reasoning && response.status === 400) {
      response = await sendOnce(false);
    }
  } catch (err) {
    const msg =
      err instanceof Error && err.name === "TimeoutError"
        ? "请求大模型接口超时，请点击重试。"
        : "连接大模型接口失败，请检查网络或代理地址后重试。";
    throw new GeminiServiceError("UPSTREAM_ERROR", msg, 502);
  }

  if (!response.ok) {
    let detail = "";
    try {
      const errJson = (await response.json()) as {
        error?: { message?: string } | string;
      };
      if (typeof errJson?.error === "string") {
        detail = errJson.error;
      } else {
        detail = errJson?.error?.message ?? "";
      }
    } catch {
      // ignore
    }
    const safeDetail = redactUpstreamErrorDetail(detail);

    const friendly =
      response.status === 401 || response.status === 403
        ? "API 密钥无效、已过期或余额不足，请在「客定 API」中核对密钥。"
        : response.status === 404
          ? `未找到模型 "${model}" 或接口路径不匹配，请在「客定 API」中核对模型名。`
          : response.status === 429
            ? "API 请求频率或配额触达上限（429），请稍后重试。"
            : `模型服务返回错误（HTTP ${response.status}）${safeDetail ? `：${safeDetail}` : ""}`;
    throw new GeminiServiceError("UPSTREAM_ERROR", friendly, 502);
  }

  const data = (await response.json()) as {
    choices?: Array<{
      message?: { content?: string | null };
    }>;
  };

  const content = (data.choices?.[0]?.message?.content ?? "").trim();
  if (!content) {
    throw new GeminiServiceError(
      "UPSTREAM_ERROR",
      "模型接口未返回有效内容，请重试。",
      502
    );
  }

  try {
    return extractJsonObject(content) as T;
  } catch {
    throw new GeminiServiceError(
      "UPSTREAM_ERROR",
      "解析模型返回的 JSON 结构失败，请重试或切换推荐模型。",
      502
    );
  }
}

function redactUpstreamErrorDetail(raw: string): string {
  if (!raw) return "";
  return raw
    .replace(/\b(?:sk-[A-Za-z0-9_-]{6,}|AIza[A-Za-z0-9_-]{6,})\b/g, "[REDACTED_KEY]")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, 180);
}

async function callStructuredLlm<T>(
  options: StructuredLlmCallOptions
): Promise<T> {
  if (options.provider === "openai-compatible") {
    return callOpenAiCompatibleStructured<T>(options);
  }

  const serverCfg = getServerGeminiConfig();
  const apiKey = (options.apiKey ?? serverCfg.apiKey)
    .replace(ZERO_WIDTH_REGEX, "")
    .trim();
  const model = (options.model ?? serverCfg.model).trim() || "gemini-2.5-flash";

  if (!apiKey) {
    throw new GeminiServiceError(
      "MISSING_API_KEY",
      MISSING_KEY_USER_MESSAGE,
      503
    );
  }

  const fetchFn = options.fetchImpl ?? fetch;
  const endpoint = `https://generativelanguage.googleapis.com/v1beta/models/${encodeURIComponent(model)}:generateContent`;

  let response: Response;
  try {
    response = await fetchFn(endpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        "x-goog-api-key": apiKey,
      },
      body: JSON.stringify({
        systemInstruction: {
          parts: [{ text: options.systemInstruction }],
        },
        contents: [
          {
            role: "user",
            parts: [{ text: options.userPrompt }],
          },
        ],
        generationConfig: {
          temperature: options.temperature ?? 0.2,
          responseMimeType: "application/json",
          responseSchema: options.responseSchema,
        },
      }),
      signal: AbortSignal.timeout(30000),
    });
  } catch (err) {
    const msg =
      err instanceof Error && err.name === "TimeoutError"
        ? "请求 Gemini API 超时，请点击重试。"
        : "连接 Gemini API 失败，请检查网络后重试。";
    throw new GeminiServiceError("UPSTREAM_ERROR", msg, 502);
  }

  if (!response.ok) {
    let detail = "";
    try {
      const errJson = (await response.json()) as {
        error?: { message?: string };
      };
      detail = errJson?.error?.message ?? "";
    } catch {
      // ignore body parse failure
    }
    const safeDetail = redactUpstreamErrorDetail(detail);
    const friendly =
      response.status === 400 && detail.toLowerCase().includes("api key")
        ? "所填 Gemini API Key 格式或权限无效，请在「客定 API」中核对密钥。"
        : response.status === 401 || response.status === 403
          ? "Gemini API 密钥无效或无访问权限，请检查「客定 API」或服务端配置。"
          : response.status === 404
            ? `未找到模型 "${model}"，请在「客定 API」中切换为 gemini-2.5-flash 等可用模型。`
            : response.status === 429
              ? "Gemini API 请求频率触达限额（429），请稍等片刻后点击重试。"
              : `Gemini 服务返回错误（HTTP ${response.status}）${safeDetail ? `：${safeDetail}` : ""}`;
    throw new GeminiServiceError("UPSTREAM_ERROR", friendly, 502);
  }

  const payload = (await response.json()) as {
    candidates?: Array<{
      content?: { parts?: Array<{ text?: string }> };
    }>;
  };

  const textPart =
    payload.candidates?.[0]?.content?.parts
      ?.map((p) => p.text ?? "")
      .join("")
      .trim() ?? "";

  if (!textPart) {
    throw new GeminiServiceError(
      "UPSTREAM_ERROR",
      "Gemini API 未返回有效内容，请重试。",
      502
    );
  }

  try {
    return extractJsonObject(textPart) as T;
  } catch {
    throw new GeminiServiceError(
      "UPSTREAM_ERROR",
      "解析 Gemini 返回结果失败，请重试。",
      502
    );
  }
}

export async function verifyGeminiConnection(input: {
  provider?: LlmProviderType;
  baseUrl?: string;
  apiKey: string;
  model?: string;
  fetchImpl?: typeof fetch;
}): Promise<{ ok: true; model: string; provider: LlmProviderType }> {
  const provider: LlmProviderType = input.provider ?? "gemini";
  const key = input.apiKey.replace(ZERO_WIDTH_REGEX, "").trim();
  const model =
    (input.model ?? (provider === "gemini" ? "gemini-2.5-flash" : "deepseek-chat")).trim() ||
    (provider === "gemini" ? "gemini-2.5-flash" : "deepseek-chat");

  if (!key) {
    throw new GeminiServiceError(
      "MISSING_API_KEY",
      "请先输入你的 API Key 再测试连接。",
      400
    );
  }

  await callStructuredLlm<{ status: string }>({
    provider,
    baseUrl: input.baseUrl,
    systemInstruction: 'Return JSON {"status":"ok"}.',
    userPrompt: 'ping (respond in JSON: {"status":"ok"})',
    jsonContractHint: '{"status": "ok"}',
    temperature: 0,
    maxTokens: 64,
    responseSchema: {
      type: "OBJECT",
      properties: {
        status: { type: "STRING" },
      },
      required: ["status"],
    },
    apiKey: key,
    model,
    fetchImpl: input.fetchImpl,
  });

  return { ok: true, model, provider };
}

export interface TranslateSentenceInput {
  text: string;
  sourceLang: Language;
  targetLang: Language;
  contextBefore?: string;
  contextAfter?: string;
  isHeading?: boolean;
  glossary?: GlossaryTermPair[];
  domainPreset?: DomainPreset;
  customInstruction?: string;
  fetchImpl?: typeof fetch;
  provider?: LlmProviderType;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

export async function translateSentenceWithGemini(
  input: TranslateSentenceInput
): Promise<string> {
  const sourceText = input.text.trim();
  if (!sourceText) {
    return "";
  }
  if (input.sourceLang === input.targetLang) {
    throw new GeminiServiceError(
      "BAD_REQUEST",
      "源语言与目标语言不能相同。",
      400
    );
  }

  const targetDesc =
    input.targetLang === "zh"
      ? "地道、准确的简体中文（Simplified Chinese）"
      : "natural, accurate, idiomatic English";

  const customLines = buildCustomizationLines({
    glossary: input.glossary,
    domainPreset: input.domainPreset,
    customInstruction: input.customInstruction,
    sourceText,
    sourceLang: input.sourceLang,
  });

  const systemInstruction = [
    "你是一位专业的英中双向学术与出版级翻译专家。",
    `请将用户提供的单句（或标题）精准翻译为${targetDesc}。`,
    "严格要求：",
    "1. 只翻译当前目标句本身，不要合并上下文句子，也不要添加任何解释或注释。",
    "2. 严格保留原文中的所有数字（如 3.14）、单位、人名、机构名与专业术语准确性。",
    input.isHeading
      ? "3. 当前文本是章节标题，请采用简洁规范的标题体裁，结尾不加多余句号。"
      : "3. 保持完整单句语义和恰当标点。",
    ...customLines,
  ].join("\n");

  const contextLines: string[] = [];
  if (input.contextBefore?.trim()) {
    contextLines.push(`前文参考（切勿翻译此句）：${input.contextBefore.trim()}`);
  }
  if (input.contextAfter?.trim()) {
    contextLines.push(`后文参考（切勿翻译此句）：${input.contextAfter.trim()}`);
  }

  const userPrompt = [
    ...contextLines,
    `待翻译原句（${input.sourceLang === "en" ? "英文" : "简体中文"}）：`,
    sourceText,
  ].join("\n");

  const result = await callStructuredLlm<{ translation: string }>({
    provider: input.provider,
    baseUrl: input.baseUrl,
    systemInstruction,
    userPrompt,
    jsonContractHint: '{"translation": "译文字符串"}',
    temperature: 0.15,
    maxTokens: 2048,
    responseSchema: {
      type: "OBJECT",
      properties: {
        translation: {
          type: "STRING",
          description: "The translated sentence only.",
        },
      },
      required: ["translation"],
    },
    fetchImpl: input.fetchImpl,
    apiKey: input.apiKey,
    model: input.model,
  });

  const translated = (result.translation ?? "").trim();
  if (!translated) {
    throw new GeminiServiceError(
      "UPSTREAM_ERROR",
      "模型返回了空译文，请点击重试。",
      502
    );
  }
  return translated;
}

export interface RewriteSentenceInput {
  text: string;
  lang: Language;
  style: RewriteStyle;
  context?: string;
  glossary?: GlossaryTermPair[];
  domainPreset?: DomainPreset;
  customInstruction?: string;
  fetchImpl?: typeof fetch;
  provider?: LlmProviderType;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}

const STYLE_INSTRUCTIONS: Record<
  RewriteStyle,
  { zh: string; en: string }
> = {
  natural: {
    zh: "更自然流畅、符合母语表达习惯，消除生硬翻译腔",
    en: "more natural, idiomatic, and fluent to a native reader",
  },
  concise: {
    zh: "更简洁凝练，删去冗余虚词与重复表达，但绝不丢失信息",
    en: "more concise, direct, and tight without losing any information",
  },
  formal: {
    zh: "更正式、严谨、规范，适合学术论文、商业报告或正式出版物",
    en: "more formal, polished, and professional for academic or business publication",
  },
};

export async function rewriteSentenceWithGemini(
  input: RewriteSentenceInput
): Promise<string> {
  const sourceText = input.text.trim();
  if (!sourceText) {
    throw new GeminiServiceError("BAD_REQUEST", "待改写句子不能为空。", 400);
  }

  const customLines = buildCustomizationLines({
    glossary: input.glossary,
    domainPreset: input.domainPreset,
    customInstruction: input.customInstruction,
    sourceText,
    sourceLang: input.lang,
  });

  const styleGuide = STYLE_INSTRUCTIONS[input.style];
  const systemInstruction =
    input.lang === "zh"
      ? [
          "你是一位资深中文编辑。请在不改变原意的前提下，用【简体中文】改写给定句子。",
          `改写风格要求：${styleGuide.zh}。`,
          "铁律：必须完整保留原意，且严格保留原句中的所有数字、人名、地名与专业术语。只输出改写后的单句简体中文，不得切换成英文。",
          ...customLines,
        ].join("\n")
      : [
          "You are a senior English editor. Rewrite the provided sentence IN ENGLISH only.",
          `Target style: ${styleGuide.en}.`,
          "Strict rules: Preserve the exact original meaning, and strictly keep all numbers, person names, proper nouns, and technical terms intact. Output only the rewritten English sentence.",
          ...customLines,
        ].join("\n");

  const userPrompt = [
    input.context?.trim() ? `上下文参考：${input.context.trim()}` : "",
    `原句：${sourceText}`,
  ]
    .filter(Boolean)
    .join("\n");

  const result = await callStructuredLlm<{ rewritten: string }>({
    provider: input.provider,
    baseUrl: input.baseUrl,
    systemInstruction,
    userPrompt,
    jsonContractHint: '{"rewritten": "改写后的单句字符串"}',
    temperature: 0.3,
    maxTokens: 2048,
    responseSchema: {
      type: "OBJECT",
      properties: {
        rewritten: {
          type: "STRING",
          description: "The rewritten sentence in the exact same language.",
        },
      },
      required: ["rewritten"],
    },
    fetchImpl: input.fetchImpl,
    apiKey: input.apiKey,
    model: input.model,
  });

  const rewritten = (result.rewritten ?? "").trim();
  if (!rewritten) {
    throw new GeminiServiceError(
      "UPSTREAM_ERROR",
      "模型未返回有效的改写建议，请重试。",
      502
    );
  }
  return rewritten;
}

export interface TypoCheckPairInput {
  pairId: string;
  en: string;
  zh: string;
}

interface RawGeminiTypoItem {
  pairId: string;
  lang: Language;
  original: string;
  suggestion: string;
  reason: string;
}

export function resolveTypoIssues(
  pairs: TypoCheckPairInput[],
  rawItems: RawGeminiTypoItem[]
): TypoIssue[] {
  const pairLookup = new Map<string, TypoCheckPairInput>();
  for (const p of pairs) {
    pairLookup.set(p.pairId, p);
  }

  const usedSpans = new Map<string, Array<[number, number]>>();
  const resolved: TypoIssue[] = [];
  let seq = 0;

  for (const item of rawItems) {
    if (!item || (item.lang !== "en" && item.lang !== "zh")) continue;
    const pair = pairLookup.get(item.pairId);
    if (!pair) continue;

    const sentence = item.lang === "en" ? pair.en : pair.zh;
    const original = item.original ?? "";
    const suggestion = item.suggestion ?? "";
    const reason = (item.reason ?? "").trim() || "疑似拼写或用字错误";

    if (!original || !suggestion || original === suggestion) continue;

    const spanKey = `${item.pairId}:${item.lang}`;
    const occupied = usedSpans.get(spanKey) ?? [];

    let searchFrom = 0;
    let foundStart = -1;
    while (searchFrom <= sentence.length - original.length) {
      const idx = sentence.indexOf(original, searchFrom);
      if (idx === -1) break;
      const end = idx + original.length;
      const overlaps = occupied.some(([s, e]) => idx < e && end > s);
      if (!overlaps) {
        foundStart = idx;
        break;
      }
      searchFrom = idx + 1;
    }

    if (foundStart === -1) continue;

    const foundEnd = foundStart + original.length;
    occupied.push([foundStart, foundEnd]);
    usedSpans.set(spanKey, occupied);

    seq += 1;
    resolved.push({
      id: `typo-${Date.now().toString(36)}-${seq}`,
      pairId: item.pairId,
      lang: item.lang,
      sourceSnapshot: sentence,
      original,
      suggestion,
      reason,
      startOffset: foundStart,
      endOffset: foundEnd,
      status: "open",
    });
  }

  return resolved;
}

export async function checkTyposWithGemini(input: {
  items: TypoCheckPairInput[];
  fetchImpl?: typeof fetch;
  provider?: LlmProviderType;
  baseUrl?: string;
  apiKey?: string;
  model?: string;
}): Promise<TypoIssue[]> {
  const nonEmptyItems = input.items.filter(
    (item) => item.en.trim().length > 0 || item.zh.trim().length > 0
  );
  if (nonEmptyItems.length === 0) {
    return [];
  }

  const systemInstruction = [
    "你是一位严谨的双语校对专家。请检查输入句对中的【英文拼写错误】与【简体中文错别字/明显误用字词】。",
    "严格要求：",
    "1. 只报告明确的英文单词拼写错误（如 recieved -> received）和中文错别字/明显搭配错字（如 再接再励 -> 再接再厉、按步就班 -> 按部就班）。",
    "2. 不要挑剔文风偏好或正常的同义词选择；如果没有错误，返回空数组。",
    "3. original 必须是原句中一字不差出现的被标记词或短语（尽量精确到具体错词，不要整句返回）。",
    "4. suggestion 为修正后的词，reason 用简短中文说明原因（不超过 25 个字）。",
  ].join("\n");

  const userPrompt = JSON.stringify(
    nonEmptyItems.map((item) => ({
      pairId: item.pairId,
      en: item.en,
      zh: item.zh,
    })),
    null,
    2
  );

  const result = await callStructuredLlm<
    { issues?: RawGeminiTypoItem[] } | RawGeminiTypoItem[]
  >({
    provider: input.provider,
    baseUrl: input.baseUrl,
    systemInstruction,
    userPrompt,
    jsonContractHint:
      '{"issues": [{"pairId": "...", "lang": "en|zh", "original": "...", "suggestion": "...", "reason": "..."}]}',
    temperature: 0.1,
    maxTokens: 4096,
    responseSchema: {
      type: "OBJECT",
      properties: {
        issues: {
          type: "ARRAY",
          items: {
            type: "OBJECT",
            properties: {
              pairId: { type: "STRING" },
              lang: { type: "STRING", enum: ["en", "zh"] },
              original: { type: "STRING" },
              suggestion: { type: "STRING" },
              reason: { type: "STRING" },
            },
            required: ["pairId", "lang", "original", "suggestion", "reason"],
          },
        },
      },
      required: ["issues"],
    },
    fetchImpl: input.fetchImpl,
    apiKey: input.apiKey,
    model: input.model,
  });

  const rawList: RawGeminiTypoItem[] = Array.isArray(result)
    ? result
    : Array.isArray(result?.issues)
      ? result.issues
      : [];

  return resolveTypoIssues(nonEmptyItems, rawList);
}
