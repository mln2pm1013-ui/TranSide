import { NextResponse } from "next/server";
import {
  GeminiServiceError,
  resolveRequestGeminiCredentials,
  verifyGeminiConnection,
} from "@/lib/geminiServer";

export async function POST(request: Request) {
  const creds = resolveRequestGeminiCredentials(request);

  try {
    const result = await verifyGeminiConnection({
      apiKey: creds.apiKey,
      model: creds.model,
    });
    return NextResponse.json(result, {
      headers: { "Cache-Control": "no-store" },
    });
  } catch (err) {
    if (err instanceof GeminiServiceError) {
      return NextResponse.json(
        { code: err.code, error: err.message },
        { status: err.status, headers: { "Cache-Control": "no-store" } }
      );
    }
    return NextResponse.json(
      { code: "UPSTREAM_ERROR", error: "测试连接失败，请检查密钥与网络。" },
      { status: 500, headers: { "Cache-Control": "no-store" } }
    );
  }
}
