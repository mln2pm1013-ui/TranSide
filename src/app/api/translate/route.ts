import { NextResponse } from "next/server";
import {
  GeminiServiceError,
  resolveRequestGeminiCredentials,
  sanitizeCustomInstruction,
  sanitizeDomainPreset,
  sanitizeGlossaryList,
  translateSentenceWithGemini,
} from "@/lib/geminiServer";
import type { Language } from "@/lib/types";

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
  let body: TranslateRequestBody;
  try {
    body = (await request.json()) as TranslateRequestBody;
  } catch {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "请求体不是有效的 JSON。" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (typeof body.text !== "string") {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "缺少待翻译文本字段 text。" },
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
        typeof body.contextBefore === "string" ? body.contextBefore : undefined,
      contextAfter:
        typeof body.contextAfter === "string" ? body.contextAfter : undefined,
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
