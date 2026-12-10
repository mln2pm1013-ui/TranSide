import { describe, expect, it, vi } from "vitest";
import {
  checkTyposWithGemini,
  GeminiServiceError,
  resolveTypoIssues,
  rewriteSentenceWithGemini,
  translateSentenceWithGemini,
} from "@/lib/geminiServer";

describe("geminiServer", () => {
  it("throws 503 MISSING_API_KEY when no API key is configured", async () => {
    await expect(
      translateSentenceWithGemini({
        text: "Hello world.",
        sourceLang: "en",
        targetLang: "zh",
        apiKey: "",
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof GeminiServiceError &&
        err.code === "MISSING_API_KEY" &&
        err.status === 503
    );
  });

  it("passes API key in x-goog-api-key header (never in URL) and parses structured responses", async () => {
    const mockFetch = vi.fn(async (input: RequestInfo | URL, init?: RequestInit) => {
      const url = String(input);
      expect(url).not.toContain("test-secret-key");
      const headers = init?.headers as Record<string, string>;
      expect(headers["x-goog-api-key"]).toBe("test-secret-key");

      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [{ text: JSON.stringify({ translation: "你好，世界。" }) }],
              },
            },
          ],
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    }) as unknown as typeof fetch;

    const translated = await translateSentenceWithGemini({
      text: "Hello, world.",
      sourceLang: "en",
      targetLang: "zh",
      apiKey: "test-secret-key",
      fetchImpl: mockFetch,
    });
    expect(translated).toBe("你好，世界。");

    const rewriteFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      rewritten: "Dr. Lin measured 3.14 V across the sensor.",
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const rewritten = await rewriteSentenceWithGemini({
      text: "Dr. Lin was able to measure 3.14 V across the sensor.",
      lang: "en",
      style: "concise",
      apiKey: "test-secret-key",
      fetchImpl: rewriteFetch,
    });
    expect(rewritten).toContain("3.14");
    expect(rewritten).toContain("Dr. Lin");
  });

  it("resolves exact character offsets for English & Chinese typos including repeated occurrences", async () => {
    const pairs = [
      {
        pairId: "p1",
        en: "Teh first teh was misspelled.",
        zh: "我们要再接再励完成实验。",
      },
    ];

    const resolved = resolveTypoIssues(pairs, [
      {
        pairId: "p1",
        lang: "en",
        original: "Teh",
        suggestion: "The",
        reason: "首词拼写错误",
      },
      {
        pairId: "p1",
        lang: "en",
        original: "teh",
        suggestion: "the",
        reason: "拼写错误",
      },
      {
        pairId: "p1",
        lang: "zh",
        original: "再接再励",
        suggestion: "再接再厉",
        reason: "成语错别字，应为“厉”",
      },
      {
        pairId: "p1",
        lang: "en",
        original: "nonexistent",
        suggestion: "valid",
        reason: "不存在的词应被过滤",
      },
    ]);

    expect(resolved).toHaveLength(3);
    expect(resolved[0].startOffset).toBe(0);
    expect(resolved[0].endOffset).toBe(3);
    expect(resolved[1].startOffset).toBe(10);
    expect(resolved[1].endOffset).toBe(13);
    expect(resolved[2].lang).toBe("zh");
    expect(
      pairs[0].zh.slice(resolved[2].startOffset, resolved[2].endOffset)
    ).toBe("再接再励");

    // Also verify checkTyposWithGemini end-to-end with mock fetch
    const typoFetch = vi.fn(async () => {
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      issues: [
                        {
                          pairId: "p1",
                          lang: "zh",
                          original: "再接再励",
                          suggestion: "再接再厉",
                          reason: "成语用字错误",
                        },
                      ],
                    }),
                  },
                ],
              },
            },
          ],
        }),
        { status: 200 }
      );
    }) as unknown as typeof fetch;

    const checked = await checkTyposWithGemini({
      items: pairs,
      apiKey: "test-secret-key",
      fetchImpl: typoFetch,
    });
    expect(checked).toHaveLength(1);
    expect(checked[0].suggestion).toBe("再接再厉");
  });
});
