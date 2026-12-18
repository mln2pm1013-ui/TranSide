import { NextResponse } from "next/server";
import { guardApiPostRequest, readBoundedJsonBody } from "@/lib/apiSecurity";
import {
  GeminiServiceError,
  resolveRequestGeminiCredentials,
  rewriteSentenceWithGemini,
  sanitizeCustomInstruction,
  sanitizeDomainPreset,
  sanitizeGlossaryList,
} from "@/lib/geminiServer";
import type { Language, RewriteStyle } from "@/lib/types";

const MAX_REWRITE_BODY_BYTES = 64_000;
const MAX_REWRITE_SENTENCE_CHARS = 5_000;
const MAX_REWRITE_CONTEXT_CHARS = 4_000;

interface RewriteRequestBody {
  text?: unknown;
  lang?: unknown;
  style?: unknown;
  context?: unknown;
  glossary?: unknown;
  domainPreset?: unknown;
  customInstruction?: unknown;
}

function isLanguage(val: unknown): val is Language {
  return val === "en" || val === "zh";
}

function isRewriteStyle(val: unknown): val is RewriteStyle {
  return val === "natural" || val === "concise" || val === "formal";
}

export async function POST(request: Request) {
  const guardErr = guardApiPostRequest(request, {
    bucket: "rewrite",
    limitPerMinute: 45,
  });
  if (guardErr) return guardErr;

  const parsed = await readBoundedJsonBody<RewriteRequestBody>(
    request,
    MAX_REWRITE_BODY_BYTES
  );
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  if (typeof body.text !== "string" || !body.text.trim()) {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "待改写句子不能为空。" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (body.text.length > MAX_REWRITE_SENTENCE_CHARS) {
    return NextResponse.json(
      {
        code: "BAD_REQUEST",
        error: `单句改写长度不能超过 ${MAX_REWRITE_SENTENCE_CHARS} 个字符。`,
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!isLanguage(body.lang)) {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "无效的语言参数（仅支持 en 与 zh）。" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!isRewriteStyle(body.style)) {
    return NextResponse.json(
      {
        code: "BAD_REQUEST",
        error: "无效的改写风格（仅支持 natural、concise、formal）。",
      },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  try {
    const creds = resolveRequestGeminiCredentials(request);
    const rewritten = await rewriteSentenceWithGemini({
      text: body.text,
      lang: body.lang,
      style: body.style,
      context:
        typeof body.context === "string"
          ? body.context.slice(0, MAX_REWRITE_CONTEXT_CHARS)
          : undefined,
      glossary: sanitizeGlossaryList(body.glossary),
      domainPreset: sanitizeDomainPreset(body.domainPreset),
      customInstruction: sanitizeCustomInstruction(body.customInstruction),
      provider: creds.provider,
      baseUrl: creds.baseUrl,
      apiKey: creds.apiKey,
      model: creds.model,
    });

    return NextResponse.json(
      { rewritten },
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
      { code: "UPSTREAM_ERROR", error: "服务端改写请求发生未知异常，请重试。" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
