import { afterEach, describe, expect, it, vi } from "vitest";
import { createBlankDocument, parseBilingualInputText } from "@/lib/docParser";
import { buildEnglishDocxBytes } from "@/lib/docxBuilder";
import {
  deserializeWorkspaceDraft,
  isEquivalentToInitialSample,
  serializeWorkspaceDraft,
  shouldPersistDraftDocument,
} from "@/lib/draftStorage";
import {
  createInitialEditorState,
  editorReducer,
  findPairInDocument,
} from "@/lib/editorState";
import {
  GeminiServiceError,
  resolveRequestGeminiCredentials,
  translateSentenceWithGemini,
  validateAndNormalizeOpenAiEndpoint,
} from "@/lib/geminiServer";
import {
  detectPairGlossaryMismatches,
  matchesEnglishTerm,
  parseBulkGlossaryInput,
  selectPrioritizedGlossary,
} from "@/lib/glossaryMatcher";
import { createSampleDocument } from "@/lib/sampleDocument";
import {
  computeSafeSentenceSplit,
  detectDominantLanguage,
  splitChineseSentences,
} from "@/lib/sentenceSplitter";

describe("TranSide bidirectional import, patch undo/redo, draft persistence & multi-provider BYOK", () => {
  const originalEnvKey = process.env.GEMINI_API_KEY;
  const originalExtraHosts = process.env.EXTRA_ALLOWED_LLM_HOSTS;

  afterEach(() => {
    if (originalEnvKey === undefined) {
      delete process.env.GEMINI_API_KEY;
    } else {
      process.env.GEMINI_API_KEY = originalEnvKey;
    }
    if (originalExtraHosts === undefined) {
      delete process.env.EXTRA_ALLOWED_LLM_HOSTS;
    } else {
      process.env.EXTRA_ALLOWED_LLM_HOSTS = originalExtraHosts;
    }
  });

  it("supports operation-delta Undo/Redo including whole-block delete restoration and non-top-of-stack async translation backfill", () => {
    let state = createInitialEditorState(createSampleDocument());

    // 1) Whole-block delete: sample-b3 is a 1-sentence heading-2 block at index 2
    expect(state.document.blocks[2].id).toBe("sample-b3");
    expect(state.document.blocks[2].type).toBe("heading-2");

    state = editorReducer(state, {
      type: "DELETE_PAIR",
      pairId: "sample-b3-s1",
    });
    expect(
      state.document.blocks.some((b) => b.id === "sample-b3")
    ).toBe(false);

    // Undo restores sample-b3 at exact blockIndex 2 with heading-2 intact
    state = editorReducer(state, { type: "UNDO" });
    expect(state.document.blocks[2].id).toBe("sample-b3");
    expect(state.document.blocks[2].type).toBe("heading-2");
    expect(state.document.blocks[2].pairs[0].en).toBe(
      "Consistency Across Repeated Phrases"
    );

    // Redo removes sample-b3 again, and Undo restores it cleanly
    state = editorReducer(state, { type: "REDO" });
    expect(state.document.blocks.some((b) => b.id === "sample-b3")).toBe(false);
    state = editorReducer(state, { type: "UNDO" });
    expect(state.document.blocks[2].id).toBe("sample-b3");

    // 2) Non-top-of-stack async translation backfill + zero collateral wipeout:
    // Edit Pair A (sample-b4-s1), then edit Pair B (sample-b4-s2) BEFORE Pair A's translation completes,
    // while Pair C (sample-b2-s2) finishes a background translation independently.
    const origA = structuredClone(
      findPairInDocument(state.document, "sample-b4-s1")!
    );
    const origB = structuredClone(
      findPairInDocument(state.document, "sample-b4-s2")!
    );

    state = editorReducer(state, {
      type: "USER_EDIT_SENTENCE",
      pairId: "sample-b4-s1",
      lang: "en",
      text: "Edited Pair A.",
      timestamp: 1000,
    });
    const revA = findPairInDocument(state.document, "sample-b4-s1")!.enRevision;
    state = editorReducer(state, {
      type: "START_TRANSLATION",
      pairId: "sample-b4-s1",
      direction: "en-to-zh",
      requestId: 501,
      sourceRevision: revA,
    });

    // User edits Pair B while Pair A request 501 is still in flight
    state = editorReducer(state, {
      type: "USER_EDIT_SENTENCE",
      pairId: "sample-b4-s2",
      lang: "en",
      text: "Edited Pair B.",
      timestamp: 3000,
    });

    // Background translation completes on unrelated Pair C (sample-b2-s2)
    const revC = findPairInDocument(state.document, "sample-b2-s2")!.enRevision;
    state = editorReducer(state, {
      type: "START_TRANSLATION",
      pairId: "sample-b2-s2",
      direction: "en-to-zh",
      requestId: 502,
      sourceRevision: revC,
    });
    state = editorReducer(state, {
      type: "COMPLETE_TRANSLATION",
      pairId: "sample-b2-s2",
      direction: "en-to-zh",
      requestId: 502,
      sourceRevision: revC,
      translatedText: "后台刚译好的无关句对C译文。",
    });

    // Now Pair A's async translation 501 arrives (Pair A's patch is NOT at the top of state.past!)
    state = editorReducer(state, {
      type: "COMPLETE_TRANSLATION",
      pairId: "sample-b4-s1",
      direction: "en-to-zh",
      requestId: 501,
      sourceRevision: revA,
      translatedText: "句对A同步回填的新译文。",
    });

    expect(findPairInDocument(state.document, "sample-b4-s1")!.zh).toBe(
      "句对A同步回填的新译文。"
    );

    // First UNDO reverts ONLY Pair B; Pair A and background Pair C stay untouched!
    state = editorReducer(state, { type: "UNDO" });
    expect(findPairInDocument(state.document, "sample-b4-s2")!.en).toBe(
      origB.en
    );
    expect(findPairInDocument(state.document, "sample-b4-s1")!.zh).toBe(
      "句对A同步回填的新译文。"
    );
    expect(findPairInDocument(state.document, "sample-b2-s2")!.zh).toBe(
      "后台刚译好的无关句对C译文。"
    );

    // Second UNDO reverts Pair A's English AND its backfilled Chinese translation, still preserving Pair C!
    state = editorReducer(state, { type: "UNDO" });
    expect(findPairInDocument(state.document, "sample-b4-s1")!.en).toBe(
      origA.en
    );
    expect(findPairInDocument(state.document, "sample-b4-s1")!.zh).toBe(
      origA.zh
    );
    expect(findPairInDocument(state.document, "sample-b2-s2")!.zh).toBe(
      "后台刚译好的无关句对C译文。"
    );

    // REDO restores BOTH Pair A's edited English and its backfilled Chinese translation
    state = editorReducer(state, { type: "REDO" });
    expect(findPairInDocument(state.document, "sample-b4-s1")!.en).toBe(
      "Edited Pair A."
    );
    expect(findPairInDocument(state.document, "sample-b4-s1")!.zh).toBe(
      "句对A同步回填的新译文。"
    );
  });

  it("coalesces IME composition edits across >1.2s into a single Undo patch", () => {
    let state = createInitialEditorState(createSampleDocument());
    const initialPastLen = state.past.length;

    state = editorReducer(state, {
      type: "USER_EDIT_SENTENCE",
      pairId: "sample-b4-s1",
      lang: "zh",
      text: "每一个细节 shiyan",
      timestamp: 1000,
      isComposing: true,
    });
    // Candidate selection takes 2.5 seconds (> 1200ms window)
    state = editorReducer(state, {
      type: "USER_EDIT_SENTENCE",
      pairId: "sample-b4-s1",
      lang: "zh",
      text: "每一个细节实验数据。",
      timestamp: 3500,
      isComposing: false,
    });

    expect(state.past.length - initialPastLen).toBe(1);
    state = editorReducer(state, { type: "UNDO" });
    expect(findPairInDocument(state.document, "sample-b4-s1")!.zh).toBe(
      "每一个细节都至关重要。"
    );
  });

  it("splits Chinese paragraphs accurately (protecting brackets, decimals, abbreviations) and detects dominant language safely", () => {
    const zhParagraph =
      "林博士在 3.14 秒核查了日志（例如阶段一。阶段二均正常），系统运行平稳！“数据已归档。”";
    const split = splitChineseSentences(zhParagraph);
    expect(split).toEqual([
      "林博士在 3.14 秒核查了日志（例如阶段一。阶段二均正常），系统运行平稳！",
      "“数据已归档。”",
    ]);

    // Chinese with long URLs and model names must still detect as "zh"
    expect(
      detectDominantLanguage(
        "请参考 https://platform.deepseek.com/api_keys/documentation/very/long/path 配置 deepseek-reasoner 模型。"
      )
    ).toBe("zh");

    // English scientific text with 2 CJK characters in citation must still detect as "en"
    expect(
      detectDominantLanguage(
        "Dr. Vance analyzed twenty calibration curves across cryogenic sensors (参见表1) and confirmed thermal convergence."
      )
    ).toBe("en");

    // Bidirectional Chinese paste sets activeDirection = "zh-to-en"
    const zhDoc = parseBilingualInputText("第一句中文测试。第二句中文测试。");
    expect(zhDoc.blocks[0].pairs).toHaveLength(2);
    expect(zhDoc.blocks[0].pairs[0].zh).toBe("第一句中文测试。");
    expect(zhDoc.blocks[0].pairs[0].en).toBe("");
    expect(zhDoc.blocks[0].pairs[0].activeDirection).toBe("zh-to-en");
  });

  it("computes zero-data-loss natural sentence splits even when cursor is at sentence end", () => {
    const source =
      "Dr. Vance checked 3.14 V across the bridge, and all optical channels stabilized.";
    const oppositeUnpunctuated = "万斯博士核查了电桥电压且所有光学通道均已稳定";

    // Cursor at very end of sentence (source.length) -> auto-finds comma boundary without error
    const res = computeSafeSentenceSplit({
      sourceText: source,
      lang: "en",
      cursorOffset: source.length,
      oppositeText: oppositeUnpunctuated,
    });

    expect(res).not.toBeNull();
    expect(res!.firstSource).toBe(
      "Dr. Vance checked 3.14 V across the bridge,"
    );
    expect(res!.secondSource).toBe("and all optical channels stabilized.");
    // Opposite text has no punctuation -> 100% kept on firstOpposite so zero characters are lost
    expect(res!.firstOpposite).toBe(oppositeUnpunctuated);
    expect(res!.secondOpposite).toBe("");
  });

  it("serializes workspace drafts without API keys, preserving zh-to-en direction and normalizing translating -> queued", () => {
    const sample = createSampleDocument();
    expect(isEquivalentToInitialSample(sample)).toBe(true);
    expect(shouldPersistDraftDocument(sample)).toBe(false);
    expect(shouldPersistDraftDocument(createBlankDocument())).toBe(false);

    let state = createInitialEditorState(
      parseBilingualInputText("中文原句一。中文原句二。")
    );
    // Simulate pair 1 actively translating zh-to-en when browser tab closes
    const p1Id = state.document.blocks[0].pairs[0].id;
    state = editorReducer(state, {
      type: "START_TRANSLATION",
      pairId: p1Id,
      direction: "zh-to-en",
      requestId: 999,
      sourceRevision: 0,
    });

    const rawJson = serializeWorkspaceDraft(state.document);
    expect(rawJson).not.toContain("activeRequestId");
    expect(rawJson).not.toContain("apiKey");

    const restored = deserializeWorkspaceDraft(rawJson);
    expect(restored).not.toBeNull();
    expect(restored!.blocks[0].pairs[0].status).toBe("queued");
    expect(restored!.blocks[0].pairs[0].activeDirection).toBe("zh-to-en");
    expect(deserializeWorkspaceDraft("{corrupt-json")).toBeNull();
  });

  it("safely matches metacharacter & plural glossary terms, parses TSV/CSV/JSON bulk input, and prioritizes matched terms", () => {
    // Metacharacters C++ and .NET never throw and respect boundaries
    expect(matchesEnglishTerm("Modern C++ supports modules.", "C++")).toBe(
      true
    );
    expect(matchesEnglishTerm("Migrating to .NET 9 runtime.", ".NET")).toBe(
      true
    );
    expect(matchesEnglishTerm("Visit example.NET for details.", ".NET")).toBe(
      false
    );

    // Singular/plural bidirectional stemming
    expect(
      matchesEnglishTerm(
        "A primary thermocouple drifted.",
        "thermocouples"
      )
    ).toBe(true);
    expect(
      matchesEnglishTerm(
        "Cryogenic batteries maintained voltage.",
        "battery"
      )
    ).toBe(true);

    // Live mismatch detection on settled pair
    const state = createInitialEditorState(createSampleDocument());
    const pair = state.document.blocks[1].pairs[0]; // contains "calibration log" & "校准日志"
    const mismatches = detectPairGlossaryMismatches(pair, [
      {
        id: "g1",
        en: "calibration log",
        zh: "标定日志",
        enabled: true,
      },
    ]);
    expect(mismatches).toHaveLength(1);
    expect(mismatches[0].zh).toBe("标定日志");

    // Bulk parser: skips header row, parses TSV, arrow, and CSV
    const parsedBulk = parseBulkGlossaryInput(
      "English\tChinese\nthermocouple\t热电偶\ncalibration log -> 标定日志\n\"optical probe\", \"光学探针\""
    );
    expect(parsedBulk).toEqual([
      { en: "thermocouple", zh: "热电偶" },
      { en: "calibration log", zh: "标定日志" },
      { en: "optical probe", zh: "光学探针" },
    ]);

    // Prioritization: term #120 matching sentence is selected ahead of 100 unrelated terms
    const largeGlossary = Array.from({ length: 120 }, (_, i) => ({
      en: `unrelated_term_${i}`,
      zh: `无关词_${i}`,
    }));
    largeGlossary.push({ en: "calibration log", zh: "标定日志" });

    const selected = selectPrioritizedGlossary(
      "Review the calibration log carefully.",
      "en",
      largeGlossary
    );
    expect(selected[0]).toEqual({ en: "calibration log", zh: "标定日志" });
  });

  it("enforces strict OpenAI-compatible credential isolation, SSRF hard-blocking, and reasoning <think> tag stripping", async () => {
    // Even if server has GEMINI_API_KEY configured, openai-compatible MUST NEVER read or leak it!
    process.env.GEMINI_API_KEY = "SERVER_PRIVATE_GEMINI_SECRET";

    const openAiReqWithoutKey = new Request("http://localhost/api/translate", {
      method: "POST",
      headers: {
        "x-user-llm-provider": "openai-compatible",
        "x-user-model": "deepseek/deepseek-chat:free",
        "x-user-base-url": "https://openrouter.ai/api/v1",
        "x-user-api-key": "   ",
      },
    });

    const creds = resolveRequestGeminiCredentials(openAiReqWithoutKey);
    expect(creds.provider).toBe("openai-compatible");
    expect(creds.apiKey).toBe("");
    // Slash and colon in OpenRouter model ID preserved!
    expect(creds.model).toBe("deepseek/deepseek-chat:free");

    await expect(
      translateSentenceWithGemini({
        text: "Hello.",
        sourceLang: "en",
        targetLang: "zh",
        provider: creds.provider,
        baseUrl: creds.baseUrl,
        apiKey: "\u200B\uFEFF",
        model: creds.model,
      })
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof GeminiServiceError && err.code === "MISSING_API_KEY"
    );

    // SSRF allowlist & unconditional private/IP hard-blocking (even if EXTRA_ALLOWED_LLM_HOSTS has bad entries)
    process.env.EXTRA_ALLOWED_LLM_HOSTS =
      "127.0.0.1,*.evil.com,localhost,gateway.corp-trusted.example";

    expect(
      validateAndNormalizeOpenAiEndpoint("https://api.deepseek.com/v1/")
    ).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(
      validateAndNormalizeOpenAiEndpoint(
        "https://api.deepseek.com/v1/chat/completions"
      )
    ).toBe("https://api.deepseek.com/v1/chat/completions");
    expect(
      validateAndNormalizeOpenAiEndpoint(
        "https://dashscope.aliyuncs.com/compatible-mode/v1"
      )
    ).toBe(
      "https://dashscope.aliyuncs.com/compatible-mode/v1/chat/completions"
    );
    expect(
      validateAndNormalizeOpenAiEndpoint(
        "https://gateway.corp-trusted.example/v1"
      )
    ).toBe("https://gateway.corp-trusted.example/v1/chat/completions");

    for (const blockedUrl of [
      "http://api.openai.com/v1",
      "https://127.0.0.1/v1",
      "https://169.254.169.254/latest/meta-data",
      "https://localhost/v1",
      "https://api.openai.com:8443/v1",
      "https://unlisted.attacker.example/v1",
      "https://sub.evil.com/v1",
      "https://api.openai.com/v1/../admin",
    ]) {
      expect(() => validateAndNormalizeOpenAiEndpoint(blockedUrl)).toThrow(
        GeminiServiceError
      );
    }

    // Reasoning model (<think>...</think>) + JSON prompt contract + redirect: "error"
    let capturedInit: RequestInit | undefined;
    const mockOpenAiFetch = vi.fn(
      async (_input: RequestInfo | URL, init?: RequestInit) => {
        capturedInit = init;
        return new Response(
          JSON.stringify({
            choices: [
              {
                message: {
                  content:
                    '<think>Analyzing technical terminology...</think>\n```json\n{"translation":"万斯博士核查了日志。"}\n```',
                },
              },
            ],
          }),
          { status: 200 }
        );
      }
    ) as unknown as typeof fetch;

    const translated = await translateSentenceWithGemini({
      text: "Dr. Vance checked the log.",
      sourceLang: "en",
      targetLang: "zh",
      provider: "openai-compatible",
      baseUrl: "https://api.deepseek.com/v1",
      apiKey: "sk-user-deepseek-test",
      model: "deepseek-reasoner",
      fetchImpl: mockOpenAiFetch,
    });

    expect(translated).toBe("万斯博士核查了日志。");
    expect(capturedInit?.redirect).toBe("error");
    const sentPayload = JSON.parse(String(capturedInit?.body ?? "{}")) as {
      response_format?: unknown;
      messages: Array<{ content: string }>;
    };
    // Reasoning model omits response_format and explicitly includes "JSON" in system prompt
    expect(sentPayload.response_format).toBeUndefined();
    expect(sentPayload.messages[0].content).toContain("JSON");

    // Verify English-only .docx export builds valid bytes
    const enBytes = await buildEnglishDocxBytes(
      createInitialEditorState(createSampleDocument()).document
    );
    expect(enBytes.byteLength).toBeGreaterThan(500);
  });
});
