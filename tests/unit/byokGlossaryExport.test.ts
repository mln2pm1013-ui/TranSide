import { describe, expect, it, vi } from "vitest";
import { parseDocxBytes } from "@/lib/docParser";
import {
  buildBilingualDocxBytes,
  buildChineseDocxBytes,
} from "@/lib/docxBuilder";
import {
  createInitialEditorState,
  editorReducer,
  findPairInDocument,
} from "@/lib/editorState";
import {
  resolveRequestGeminiCredentials,
  translateSentenceWithGemini,
} from "@/lib/geminiServer";
import { createSampleDocument } from "@/lib/sampleDocument";

describe("BYOK headers, locked glossary, structural pair edits & bilingual .docx export", () => {
  it("prioritizes BYOK request header key and model over server env defaults", () => {
    const req = new Request("http://localhost/api/translate", {
      method: "POST",
      headers: {
        "x-user-gemini-key": "user-custom-byok-key",
        "x-user-gemini-model": "gemini-2.5-flash-lite",
      },
    });

    const creds = resolveRequestGeminiCredentials(req);
    expect(creds.apiKey).toBe("user-custom-byok-key");
    expect(creds.model).toBe("gemini-2.5-flash-lite");
  });

  it("injects glossary terms, domain preset, and custom instructions into Gemini system prompt", async () => {
    let capturedBody = "";
    const mockFetch = vi.fn(async (_url: RequestInfo | URL, init?: RequestInit) => {
      capturedBody = String(init?.body ?? "");
      return new Response(
        JSON.stringify({
          candidates: [
            {
              content: {
                parts: [
                  {
                    text: JSON.stringify({
                      translation: "万斯博士核查了标定日志。",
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

    const out = await translateSentenceWithGemini({
      text: "Dr. Vance checked the calibration log.",
      sourceLang: "en",
      targetLang: "zh",
      glossary: [{ en: "calibration log", zh: "标定日志" }],
      domainPreset: "academic",
      customInstruction: "严格保留博士头衔",
      apiKey: "byok-test-key",
      model: "gemini-2.5-flash-lite",
      fetchImpl: mockFetch,
    });

    expect(out).toBe("万斯博士核查了标定日志。");
    expect(capturedBody).toContain("calibration log = 标定日志");
    expect(capturedBody).toContain("学术论文语体");
    expect(capturedBody).toContain("严格保留博士头衔");
  });

  it("supports INSERT_PAIR_AFTER, MERGE_PAIR_WITH_NEXT, and DELETE_PAIR in editorReducer", () => {
    let state = createInitialEditorState(createSampleDocument());

    // Insert new blank pair after sample-b4-s1
    state = editorReducer(state, {
      type: "INSERT_PAIR_AFTER",
      pairId: "sample-b4-s1",
      newPairId: "inserted-1",
    });
    expect(findPairInDocument(state.document, "inserted-1")).toBeDefined();

    // Delete the blank pair
    state = editorReducer(state, {
      type: "DELETE_PAIR",
      pairId: "inserted-1",
    });
    expect(findPairInDocument(state.document, "inserted-1")).toBeUndefined();

    // Merge sample-b4-s1 and sample-b4-s2
    const s1Before = findPairInDocument(state.document, "sample-b4-s1")!;
    const s2Before = findPairInDocument(state.document, "sample-b4-s2")!;
    state = editorReducer(state, {
      type: "MERGE_PAIR_WITH_NEXT",
      pairId: "sample-b4-s1",
    });

    const merged = findPairInDocument(state.document, "sample-b4-s1")!;
    expect(merged.en).toBe(`${s1Before.en} ${s2Before.en}`);
    expect(merged.zh).toBe(`${s1Before.zh}${s2Before.zh}`);
    expect(findPairInDocument(state.document, "sample-b4-s2")).toBeUndefined();
  });

  it("exports valid bilingual .docx and Chinese-only .docx archives that parse back cleanly", async () => {
    const state = createInitialEditorState(createSampleDocument());

    const zhBytes = await buildChineseDocxBytes(state.document);
    expect(zhBytes.byteLength).toBeGreaterThan(500);
    const parsedZhDoc = await parseDocxBytes(zhBytes, "zh-export.docx");
    expect(parsedZhDoc.blocks[0].type).toBe("heading-1");
    expect(parsedZhDoc.blocks[0].pairs[0].zh).toContain(
      "科研实践中的双语精准对照编辑"
    );

    const biBytes = await buildBilingualDocxBytes(state.document);
    expect(biBytes.byteLength).toBeGreaterThan(500);
    const parsedBiDoc = await parseDocxBytes(biBytes, "bi-export.docx");
    expect(parsedBiDoc.blocks.length).toBeGreaterThanOrEqual(7);
  });
});
