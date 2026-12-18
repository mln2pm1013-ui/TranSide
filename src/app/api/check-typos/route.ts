import { NextResponse } from "next/server";
import {
  checkTyposWithGemini,
  GeminiServiceError,
  resolveRequestGeminiCredentials,
  type TypoCheckPairInput,
} from "@/lib/geminiServer";

interface CheckTyposBody {
  items?: unknown;
}

export async function POST(request: Request) {
  let body: CheckTyposBody;
  try {
    body = (await request.json()) as CheckTyposBody;
  } catch {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "请求体不是有效的 JSON。" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (!Array.isArray(body.items)) {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "请求参数 items 必须是句对数组。" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  const sanitizedItems: TypoCheckPairInput[] = [];
  for (const raw of body.items) {
    if (
      raw &&
      typeof raw === "object" &&
      typeof (raw as Record<string, unknown>).pairId === "string"
    ) {
      const rec = raw as Record<string, unknown>;
      sanitizedItems.push({
        pairId: rec.pairId as string,
        en: typeof rec.en === "string" ? rec.en : "",
        zh: typeof rec.zh === "string" ? rec.zh : "",
      });
    }
  }

  try {
    const creds = resolveRequestGeminiCredentials(request);
    const issues = await checkTyposWithGemini({
      items: sanitizedItems,
      provider: creds.provider,
      baseUrl: creds.baseUrl,
      apiKey: creds.apiKey,
      model: creds.model,
    });
    return NextResponse.json(
      { issues },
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
      { code: "UPSTREAM_ERROR", error: "服务端错字检查请求发生未知异常，请重试。" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
