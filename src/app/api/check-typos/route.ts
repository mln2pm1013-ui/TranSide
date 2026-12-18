import { NextResponse } from "next/server";
import { guardApiPostRequest, readBoundedJsonBody } from "@/lib/apiSecurity";
import {
  checkTyposWithGemini,
  GeminiServiceError,
  resolveRequestGeminiCredentials,
  type TypoCheckPairInput,
} from "@/lib/geminiServer";

const MAX_TYPO_BODY_BYTES = 96_000;
const MAX_TYPO_ITEMS_PER_BATCH = 25;
const MAX_TYPO_CELL_CHARS = 5_000;

interface CheckTyposBody {
  items?: unknown;
}

export async function POST(request: Request) {
  const guardErr = guardApiPostRequest(request, {
    bucket: "check-typos",
    limitPerMinute: 35,
  });
  if (guardErr) return guardErr;

  const parsed = await readBoundedJsonBody<CheckTyposBody>(
    request,
    MAX_TYPO_BODY_BYTES
  );
  if (!parsed.ok) return parsed.response;
  const body = parsed.data;

  if (!Array.isArray(body.items)) {
    return NextResponse.json(
      { code: "BAD_REQUEST", error: "请求参数 items 必须是句对数组。" },
      { status: 400, headers: { "Cache-Control": "no-store" } }
    );
  }

  if (body.items.length > MAX_TYPO_ITEMS_PER_BATCH) {
    return NextResponse.json(
      {
        code: "BAD_REQUEST",
        error: `单次错字检查批次不能超过 ${MAX_TYPO_ITEMS_PER_BATCH} 句对。`,
      },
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
      const en = typeof rec.en === "string" ? rec.en : "";
      const zh = typeof rec.zh === "string" ? rec.zh : "";
      if (en.length > MAX_TYPO_CELL_CHARS || zh.length > MAX_TYPO_CELL_CHARS) {
        return NextResponse.json(
          {
            code: "BAD_REQUEST",
            error: `单句长度不能超过 ${MAX_TYPO_CELL_CHARS} 个字符。`,
          },
          { status: 400, headers: { "Cache-Control": "no-store" } }
        );
      }
      sanitizedItems.push({
        pairId: (rec.pairId as string).slice(0, 120),
        en,
        zh,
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
