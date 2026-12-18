import { NextResponse } from "next/server";
import { guardApiPostRequest, readBoundedJsonBody } from "@/lib/apiSecurity";
import {
  GeminiServiceError,
  resolveRequestGeminiCredentials,
  sanitizeCustomInstruction,
  sanitizeDomainPreset,
  sanitizeGlossaryList,
  translateSentenceWithGemini,
} from "@/lib/geminiServer";
import type { Language } from "@/lib/types";

const MAX_TRANSLATE_BODY_BYTES = 64_000;
const MAX_SENTENCE_CHARS = 5_000;
const MAX_CONTEXT_CHARS = 2_500;

interface TranslateRequestBody {
  text?: unknown;
  sourceLang?: unknown;
  targetLang?: unknown;
  contextBefore?: unknown;
  contextAfter?: unknown;
  isHeading?: unknown;
  glossary?: unknown;
  domainPreset?: unknown;
  customInstruction?: unknown;
}

function isLanguage(val: unknown): val is Language {
  return val === "en" || val === "zh";
}

export async function POST(request: Request) {
  const guardErr = guardApiPostRequest(request, {
    bucket: "translate",
    limitPerMinute: 120,
  });
  if (guardErr) return guardErr;

  const parsed = await readBoundedJsonBody<TranslateRequestBody>(
    request,
    MAX_TRANSLATE_BODY_BYTES
  );
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  if (typeof body.text !== "string") {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "缺少待翻译文本字段 text。" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (body.text.length > MAX_SENTENCE_CHARS) {
    return NextResponse.json(
      {
        code: "BAD_REQUEST",
        error: `单句文本长度不能超过 ${MAX_SENTENCE_CHARS} 个字符，请先将长段拆分为多句。`,
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!isLanguage(body.sourceLang) || !isLanguage(body.targetLang)) {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "无效的语言参数（仅支持 en 与 zh）。" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const creds = resolveRequestGeminiCredentials(request);
    const translation = await translateSentenceWithGemini({
      text: body.text,
      sourceLang: body.sourceLang,
      targetLang: body.targetLang,
      contextBefore:
        typeof body.contextBefore === "string"
          ? body.contextBefore.slice(0, MAX_CONTEXT_CHARS)
          : undefined,
      contextAfter:
        typeof body.contextAfter === "string"
          ? body.contextAfter.slice(0, MAX_CONTEXT_CHARS)
          : undefined,
      isHeading: Boolean(body.isHeading),
      glossary: sanitizeGlossaryList(body.glossary),
      domainPreset: sanitizeDomainPreset(body.domainPreset),
      customInstruction: sanitizeCustomInstruction(body.customInstruction),
      provider: creds.provider,
      baseUrl: creds.baseUrl,
      apiKey: creds.apiKey,
      model: creds.model,
    });

    return NextResponse.json(
      { translation },
      { headers: { "Cache-Control": "no-store" } }
    );
  } catch (err) {
    if (err instanceof GeminiServiceError) {
      return NextResponse.json(
        { code: err.code, error: err.message },
        { status: err.status, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json(
      { code: "UPSTREAM_ERROR", error: "服务端翻译请求发生未知异常，请重试。" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
