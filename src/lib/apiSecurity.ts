import { NextResponse } from "next/server";

const RATE_WINDOW_MS = 60_000;
const MAX_TRACKED_CLIENT_BUCKETS = 2_000;

const requestBuckets = new Map<string, number[]>();

export function resetRateLimiterForTests(): void {
  requestBuckets.clear();
}

function extractClientIdentifier(request: Request): string {
  const forwarded = request.headers.get("x-forwarded-for");
  if (forwarded) {
    const firstIp = forwarded.split(",")[0]?.trim();
    if (firstIp) return firstIp.slice(0, 80);
  }
  const realIp = request.headers.get("x-real-ip")?.trim();
  if (realIp) return realIp.slice(0, 80);
  return "local-client";
}

/**
 * Blocks cross-site browser requests (CSRF / unauthorized third-party quota drain)
 * by validating `Sec-Fetch-Site` and `Origin` against the request's target `Host`.
 */
export function enforceSameOrigin(request: Request): NextResponse | null {
  const secFetchSite = (request.headers.get("sec-fetch-site") ?? "")
    .trim()
    .toLowerCase();

  if (secFetchSite === "cross-site") {
    return NextResponse.json(
      {
        code: "BAD_REQUEST",
        error: "拒绝跨站调用 API 接口（仅允许同源页面发起请求）。",
      },
      { status: 403, headers: { "Cache-Control": "no-store" } }
    );
  }

  const origin = request.headers.get("origin")?.trim();
  if (origin) {
    let originHost = "";
    try {
      originHost = new URL(origin).host.toLowerCase();
    } catch {
      return NextResponse.json(
        { code: "BAD_REQUEST", error: "无效的请求来源（Origin）。" },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }

    const expectedHost = (
      request.headers.get("x-forwarded-host") ||
      request.headers.get("host") ||
      ""
    )
      .split(",")[0]
      .trim()
      .toLowerCase();

    if (expectedHost && originHost !== expectedHost) {
      return NextResponse.json(
        {
          code: "BAD_REQUEST",
          error: "请求来源域名与当前站点不一致，已拒绝跨站请求。",
        },
        { status: 403, headers: { "Cache-Control": "no-store" } }
      );
    }
  }

  return null;
}

/**
 * Lightweight bounded in-memory sliding-window rate limiter protecting serverless
 * endpoints and default API keys against scripted abuse.
 */
export function enforceRateLimit(
  request: Request,
  bucketName: string,
  limitPerMinute: number
): NextResponse | null {
  const now = Date.now();
  const cutoff = now - RATE_WINDOW_MS;
  const clientKey = `${bucketName}:${extractClientIdentifier(request)}`;

  // Bound map cardinality against IP-spoofing memory growth
  if (
    !requestBuckets.has(clientKey) &&
    requestBuckets.size >= MAX_TRACKED_CLIENT_BUCKETS
  ) {
    for (const [k, stamps] of requestBuckets) {
      const fresh = stamps.filter((t) => t > cutoff);
      if (fresh.length === 0) {
        requestBuckets.delete(k);
      } else {
        requestBuckets.set(k, fresh);
      }
    }
    if (requestBuckets.size >= MAX_TRACKED_CLIENT_BUCKETS) {
      const oldestKey = requestBuckets.keys().next().value;
      if (oldestKey) requestBuckets.delete(oldestKey);
    }
  }

  const existing = requestBuckets.get(clientKey) ?? [];
  const activeStamps = existing.filter((t) => t > cutoff);

  if (activeStamps.length >= limitPerMinute) {
    requestBuckets.set(clientKey, activeStamps);
    return NextResponse.json(
      {
        code: "UPSTREAM_ERROR",
        error: "请求过于频繁，请稍候几秒后再试。",
      },
      {
        status: 429,
        headers: {
          "Cache-Control": "no-store",
          "Retry-After": "10",
        },
      }
    );
  }

  activeStamps.push(now);
  requestBuckets.set(clientKey, activeStamps);
  return null;
}

export function guardApiPostRequest(
  request: Request,
  options: { bucket: string; limitPerMinute: number }
): NextResponse | null {
  const originErr = enforceSameOrigin(request);
  if (originErr) return originErr;
  return enforceRateLimit(request, options.bucket, options.limitPerMinute);
}

const encoder = new TextEncoder();

/**
 * Reads and parses a JSON request body while strictly enforcing a maximum UTF-8 byte size
 * so oversized payloads cannot exhaust serverless memory.
 */
export async function readBoundedJsonBody<T>(
  request: Request,
  maxBytes: number
): Promise<{ ok: true; data: T } | { ok: false; response: NextResponse }> {
  const contentLengthHeader = request.headers.get("content-length");
  if (contentLengthHeader) {
    const declaredBytes = parseInt(contentLengthHeader, 10);
    if (Number.isFinite(declaredBytes) && declaredBytes > maxBytes) {
      return {
        ok: false,
        response: NextResponse.json(
          {
            code: "BAD_REQUEST",
            error: "单次请求内容超出允许体积上限，请分段处理。",
          },
          { status: 413, headers: { "Cache-Control": "no-store" } }
        ),
      };
    }
  }

  let rawText: string;
  try {
    rawText = await request.text();
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { code: "BAD_REQUEST", error: "读取请求体失败。" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  if (encoder.encode(rawText).byteLength > maxBytes) {
    return {
      ok: false,
      response: NextResponse.json(
        {
          code: "BAD_REQUEST",
          error: "单次请求内容超出允许体积上限，请分段处理。",
        },
        { status: 413, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }

  try {
    return { ok: true, data: JSON.parse(rawText) as T };
  } catch {
    return {
      ok: false,
      response: NextResponse.json(
        { code: "BAD_REQUEST", error: "请求体不是有效的 JSON。" },
        { status: 400, headers: { "Cache-Control": "no-store" } }
      ),
    };
  }
}
