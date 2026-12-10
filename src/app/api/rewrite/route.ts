import { NextResponse } from "next/server";
import {
  GeminiServiceError,
  rewriteSentenceWithGemini,
} from "@/lib/geminiServer";
import type { Language, RewriteStyle } from "@/lib/types";

interface RewriteRequestBody {
  text?: unknown;
  lang?: unknown;
  style?: unknown;
  context?: unknown;
}

function isLanguage(val: unknown): val is Language {
  return val === "en" || val === "zh";
}

function isRewriteStyle(val: unknown): val is RewriteStyle {
  return val === "natural" || val === "concise" || val === "formal";
}

export async function POST(request: Request) {
  let body: RewriteRequestBody;
  try {
    body = (await request.json()) as RewriteRequestBody;
  } catch {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "请求体不是有效的 JSON。" },
      { status: 400 }
    );
  }

  if (typeof body.text !== "string" || !body.text.trim()) {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "待改写句子不能为空。" },
      { status: 400 }
    );
  }

  if (!isLanguage(body.lang)) {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "无效的语言参数（仅支持 en 与 zh）。" },
      { status: 400 }
    );
  }

  if (!isRewriteStyle(body.style)) {
    return NextResponse.json(
      {
        code: "BAD_REQUEST",
        error: "无效的改写风格（仅支持 natural、concise、formal）。",
      },
      { status: 400 }
    );
  }

  try {
    const rewritten = await rewriteSentenceWithGemini({
      text: body.text,
      lang: body.lang,
      style: body.style,
      context: typeof body.context === "string" ? body.context : undefined,
    });

    return NextResponse.json({ rewritten });
  } catch (err) {
    if (err instanceof GeminiServiceError) {
      return NextResponse.json(
        { code: err.code, error: err.message },
        { status: err.status }
      );
    }
    return NextResponse.json(
      { code: "UPSTREAM_ERROR", error: "服务端改写请求发生未知异常，请重试。" },
      { status: 500 }
    );
  }
}
