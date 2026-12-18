import { beforeEach, describe, expect, it } from "vitest";
import { POST as translatePost } from "@/app/api/translate/route";
import { POST as checkTyposPost } from "@/app/api/check-typos/route";
import {
  enforceRateLimit,
  enforceSameOrigin,
  readBoundedJsonBody,
  resetRateLimiterForTests,
} from "@/lib/apiSecurity";
import {
  DocParseError,
  MAX_UPLOAD_FILE_BYTES,
  parseDocxBytes,
  parseUploadedFile,
} from "@/lib/docParser";
import { buildDocxBytes, sanitizeXmlText } from "@/lib/docxBuilder";

describe("API origin/rate-limit security & OOXML .docx sanitization", () => {
  beforeEach(() => {
    resetRateLimiterForTests();
  });

  it("blocks cross-site Sec-Fetch-Site and mismatched Origin headers while allowing same-origin requests", () => {
    const crossSiteReq = new Request("https://transide.vercel.app/api/translate", {
      method: "POST",
      headers: {
        host: "transide.vercel.app",
        "sec-fetch-site": "cross-site",
      },
    });
    const res1 = enforceSameOrigin(crossSiteReq);
    expect(res1?.status).toBe(403);

    const mismatchedOriginReq = new Request(
      "https://transide.vercel.app/api/translate",
      {
        method: "POST",
        headers: {
          host: "transide.vercel.app",
          origin: "https://evil-phishing.example.com",
        },
      }
    );
    const res2 = enforceSameOrigin(mismatchedOriginReq);
    expect(res2?.status).toBe(403);

    const sameOriginReq = new Request(
      "https://transide.vercel.app/api/translate",
      {
        method: "POST",
        headers: {
          host: "transide.vercel.app",
          origin: "https://transide.vercel.app",
          "sec-fetch-site": "same-origin",
        },
      }
    );
    expect(enforceSameOrigin(sameOriginReq)).toBeNull();
  });

  it("enforces sliding-window per-IP rate limiting with 429 Retry-After", () => {
    const makeReq = () =>
      new Request("https://transide.vercel.app/api/verify-key", {
        method: "POST",
        headers: { "x-forwarded-for": "203.0.113.42" },
      });

    expect(enforceRateLimit(makeReq(), "test-bucket", 3)).toBeNull();
    expect(enforceRateLimit(makeReq(), "test-bucket", 3)).toBeNull();
    expect(enforceRateLimit(makeReq(), "test-bucket", 3)).toBeNull();

    const blocked = enforceRateLimit(makeReq(), "test-bucket", 3);
    expect(blocked?.status).toBe(429);
    expect(blocked?.headers.get("Retry-After")).toBe("10");
  });

  it("rejects oversized JSON request payloads (413) and excessive sentence/batch lengths (400)", async () => {
    const hugeBody = JSON.stringify({ text: "A".repeat(80_000) });
    const rawBounded = await readBoundedJsonBody(
      new Request("http://localhost/api/translate", {
        method: "POST",
        body: hugeBody,
      }),
      64_000
    );
    expect(rawBounded.ok).toBe(false);
    if (!rawBounded.ok) {
      expect(rawBounded.response.status).toBe(413);
    }

    // Sentence > 5,000 chars rejected with 400 before hitting LLM
    const overlongTranslate = await translatePost(
      new Request("http://localhost/api/translate", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          text: "x".repeat(5_050),
          sourceLang: "en",
          targetLang: "zh",
        }),
      })
    );
    expect(overlongTranslate.status).toBe(400);

    // Typo batch > 25 items rejected with 400
    const tooManyTypoItems = await checkTyposPost(
      new Request("http://localhost/api/check-typos", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          items: Array.from({ length: 26 }, (_, i) => ({
            pairId: `p-${i}`,
            en: "Hello.",
            zh: "你好。",
          })),
        }),
      })
    );
    expect(tooManyTypoItems.status).toBe(400);
  });

  it("strips XML 1.0 illegal ASCII control characters and lone UTF-16 surrogates when exporting .docx", async () => {
    const dirtyFromPdf =
      "Sensor\u000Bcalibration\u000Clog\u0000\u0007\u001F\uFFFE with \uD800valid text.";
    const cleaned = sanitizeXmlText(dirtyFromPdf);
    expect(cleaned).toBe("Sensor calibration log with valid text.");
    expect(/[\u0000-\u0008\u000B\u000C\u000E-\u001F\uFFFE\uFFFF]/.test(cleaned)).toBe(
      false
    );

    const docxBytes = await buildDocxBytes([
      { type: "paragraph", text: dirtyFromPdf },
    ]);
    const parsedBack = await parseDocxBytes(docxBytes, "clean.docx");
    expect(parsedBack.blocks[0].pairs[0].en).toBe(
      "Sensor calibration log with valid text."
    );
  });

  it("rejects uploaded files exceeding 15 MB with FILE_TOO_LARGE before decompression", async () => {
    const oversized = new Uint8Array(MAX_UPLOAD_FILE_BYTES + 1);
    await expect(
      parseUploadedFile("huge.docx", oversized)
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocParseError && err.code === "FILE_TOO_LARGE"
    );
  });
});
