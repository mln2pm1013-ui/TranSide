import type { Language, RewriteStyle, TypoIssue } from "./types";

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
  "未检测到服务端 GEMINI_API_KEY。请在项目根目录创建 .env.local 并配置 GEMINI_API_KEY 后重启服务。";

export function getServerGeminiConfig(): {
  configured: boolean;
  apiKey: string;
  model: string;
} {
  if (typeof window !== "undefined") {
    throw new Error("geminiServer must never be invoked on the client");
  }
  const apiKey = (process.env.GEMINI_API_KEY ?? "").trim();
  const model = (process.env.GEMINI_MODEL ?? "gemini-2.5-flash").trim() || "gemini-2.5-flash";
  return {
    configured: apiKey.length > 0,
    apiKey,
    model,
  };
}

interface GeminiGenerateOptions {
  systemInstruction: string;
  userPrompt: string;
  responseSchema: Record<string, unknown>;
  temperature?: number;
  fetchImpl?: typeof fetch;
  apiKey?: string;
  model?: string;
}

function extractJsonObject(rawText: string): unknown {
  const trimmed = rawText.trim();
  try {
    return JSON.parse(trimmed);
  } catch {
    // Strip optional ```json ... ``` fences if present
    const fenced = trimmed.match(/```(?:json)?\s*([\s\S]*?)```/i);
    if (fenced) {
      return JSON.parse(fenced[1].trim());
    }
    throw new Error("Invalid JSON returned from Gemini");
  }
}

async function callGeminiStructured<T>(
  options: GeminiGenerateOptions
): Promise<T> {
  const serverCfg = getServerGeminiConfig();
  const apiKey = (options.apiKey ?? serverCfg.apiKey).trim();
  const model = options.model ?? serverCfg.model;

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
    const friendly =
      response.status === 401 || response.status === 403
        ? "GEMINI_API_KEY 无效或无访问权限，请检查服务端环境变量配置。"
        : response.status === 429
          ? "Gemini API 请求频率超限（429），请稍后点击重试。"
          : `Gemini 服务返回错误（HTTP ${response.status}）${detail ? `：${detail}` : ""}`;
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

export interface TranslateSentenceInput {
  text: string;
  sourceLang: Language;
  targetLang: Language;
  contextBefore?: string;
  contextAfter?: string;
  isHeading?: boolean;
  fetchImpl?: typeof fetch;
  apiKey?: string;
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

  const systemInstruction = [
    "你是一位专业的英中双向学术与出版级翻译专家。",
    `请将用户提供的单句（或标题）精准翻译为${targetDesc}。`,
    "严格要求：",
    "1. 只翻译当前目标句本身，不要合并上下文句子，也不要添加任何解释或注释。",
    "2. 严格保留原文中的所有数字（如 3.14）、单位、人名、机构名与专业术语准确性。",
    input.isHeading
      ? "3. 当前文本是章节标题，请采用简洁规范的标题体裁，结尾不加多余句号。"
      : "3. 保持完整单句语义和恰当标点。",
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

  const result = await callGeminiStructured<{ translation: string }>({
    systemInstruction,
    userPrompt,
    temperature: 0.15,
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
  fetchImpl?: typeof fetch;
  apiKey?: string;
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

  const styleGuide = STYLE_INSTRUCTIONS[input.style];
  const systemInstruction =
    input.lang === "zh"
      ? [
          "你是一位资深中文编辑。请在不改变原意的前提下，用【简体中文】改写给定句子。",
          `改写风格要求：${styleGuide.zh}。`,
          "铁律：必须完整保留原意，且严格保留原句中的所有数字、人名、地名与专业术语。只输出改写后的单句简体中文，不得切换成英文。",
        ].join("\n")
      : [
          "You are a senior English editor. Rewrite the provided sentence IN ENGLISH only.",
          `Target style: ${styleGuide.en}.`,
          "Strict rules: Preserve the exact original meaning, and strictly keep all numbers, person names, proper nouns, and technical terms intact. Output only the rewritten English sentence.",
        ].join("\n");

  const userPrompt = [
    input.context?.trim() ? `上下文参考：${input.context.trim()}` : "",
    `原句：${sourceText}`,
  ]
    .filter(Boolean)
    .join("\n");

  const result = await callGeminiStructured<{ rewritten: string }>({
    systemInstruction,
    userPrompt,
    temperature: 0.3,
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

/**
 * Resolves raw typo items returned by Gemini against exact sentence snapshots,
 * computing character offsets [startOffset, endOffset] and discarding any invalid items.
 */
export function resolveTypoIssues(
  pairs: TypoCheckPairInput[],
  rawItems: RawGeminiTypoItem[]
): TypoIssue[] {
  const pairLookup = new Map<string, TypoCheckPairInput>();
  for (const p of pairs) {
    pairLookup.set(p.pairId, p);
  }

  // Track occupied spans per `${pairId}:${lang}` so multiple occurrences don't collide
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
      const overlaps = occupied.some(
        ([s, e]) => idx < e && end > s
      );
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
  apiKey?: string;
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

  const result = await callGeminiStructured<{ issues: RawGeminiTypoItem[] }>({
    systemInstruction,
    userPrompt,
    temperature: 0.1,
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
  });

  return resolveTypoIssues(nonEmptyItems, result.issues ?? []);
}
