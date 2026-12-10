import { connection, NextResponse } from "next/server";
import { getServerGeminiConfig } from "@/lib/geminiServer";

export async function GET() {
  await connection();
  const config = getServerGeminiConfig();
  return NextResponse.json(
    {
      configured: config.configured,
      model: config.model,
    },
    {
      headers: {
        "Cache-Control": "no-store",
      },
    }
  );
}
