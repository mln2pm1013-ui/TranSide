import { NextResponse } from "next/server";
import {
  GeminiServiceError,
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
      { status: 400 }
    );
  }

  if (typeof body.text !== "string") {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "缺少待翻译文本字段 text。" },
      { status: 400 }
    );
  }

  if (!isLanguage(body.sourceLang) || !isLanguage(body.targetLang)) {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "无效的语言参数（仅支持 en 与 zh）。" },
      { status: 400 }
    );
  }

  try {
    const translation = await translateSentenceWithGemini({
      text: body.text,
      sourceLang: body.sourceLang,
      targetLang: body.targetLang,
      contextBefore:
        typeof body.contextBefore === "string" ? body.contextBefore : undefined,
      contextAfter:
        typeof body.contextAfter === "string" ? body.contextAfter : undefined,
      isHeading: Boolean(body.isHeading),
    });

    return NextResponse.json({ translation });
  } catch (err) {
    if (err instanceof GeminiServiceError) {
      return NextResponse.json(
        { code: err.code, error: err.message },
        { status: err.status }
      );
    }
    return NextResponse.json(
      { code: "UPSTREAM_ERROR", error: "服务端翻译请求发生未知异常，请重试。" },
      { status: 500 }
    );
  }
}
