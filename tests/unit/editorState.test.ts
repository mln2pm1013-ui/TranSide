import { describe, expect, it } from "vitest";
import {
  createInitialEditorState,
  editorReducer,
  findPairInDocument,
} from "@/lib/editorState";
import { createSampleDocument } from "@/lib/sampleDocument";
import type { TypoIssue } from "@/lib/types";

describe("editorReducer concurrency, conflict & proofreading rules", () => {
  it("Scenario 1: 3 consecutive edits with out-of-order responses keep only the latest translation and never trigger reverse translation", () => {
    let state = createInitialEditorState(createSampleDocument());
    const pairId = "sample-b2-s1";

    // Edit 1 -> request #101 starts
    state = editorReducer(state, {
      type: "USER_EDIT_SENTENCE",
      pairId,
      lang: "en",
      text: "Version one.",
    });
    state = editorReducer(state, {
      type: "START_TRANSLATION",
      pairId,
      direction: "en-to-zh",
      requestId: 101,
      sourceRevision: 1,
    });

    // Edit 2 -> request #102 starts
    state = editorReducer(state, {
      type: "USER_EDIT_SENTENCE",
      pairId,
      lang: "en",
      text: "Version two.",
    });
    state = editorReducer(state, {
      type: "START_TRANSLATION",
      pairId,
      direction: "en-to-zh",
      requestId: 102,
      sourceRevision: 2,
    });

    // Edit 3 -> request #103 starts
    state = editorReducer(state, {
      type: "USER_EDIT_SENTENCE",
      pairId,
      lang: "en",
      text: "Version three.",
    });
    state = editorReducer(state, {
      type: "START_TRANSLATION",
      pairId,
      direction: "en-to-zh",
      requestId: 103,
      sourceRevision: 3,
    });

    // #103 returns FIRST
    state = editorReducer(state, {
      type: "COMPLETE_TRANSLATION",
      pairId,
      direction: "en-to-zh",
      requestId: 103,
      sourceRevision: 3,
      translatedText: "第三版译文。",
    });

    // #102 returns second (stale)
    state = editorReducer(state, {
      type: "COMPLETE_TRANSLATION",
      pairId,
      direction: "en-to-zh",
      requestId: 102,
      sourceRevision: 2,
      translatedText: "第二版旧译文。",
    });

    // #101 returns LAST (stale)
    state = editorReducer(state, {
      type: "COMPLETE_TRANSLATION",
      pairId,
      direction: "en-to-zh",
      requestId: 101,
      sourceRevision: 1,
      translatedText: "第一版旧译文。",
    });

    const pair = findPairInDocument(state.document, pairId)!;
    expect(pair.en).toBe("Version three.");
    expect(pair.zh).toBe("第三版译文。");
    expect(pair.status).toBe("idle");
    // Programmatic write must not leave pendingDirection set
    expect(pair.pendingDirection).toBeUndefined();
    expect(pair.activeRequestId).toBeUndefined();
  });

  it("Scenario 2: editing the opposite side before translation returns enters conflict, preserves both handwritten texts, and resolves via explicit choice", () => {
    let state = createInitialEditorState(createSampleDocument());
    const pairId = "sample-b2-s1";

    // User edits English and translation request #201 is in flight
    state = editorReducer(state, {
      type: "USER_EDIT_SENTENCE",
      pairId,
      lang: "en",
      text: "Handwritten English update.",
    });
    state = editorReducer(state, {
      type: "START_TRANSLATION",
      pairId,
      direction: "en-to-zh",
      requestId: 201,
      sourceRevision: 1,
    });

    // Before #201 returns, user starts manually editing Chinese on the same row!
    state = editorReducer(state, {
      type: "USER_EDIT_SENTENCE",
      pairId,
      lang: "zh",
      text: "用户手写的中文内容。",
    });

    let pair = findPairInDocument(state.document, pairId)!;
    expect(pair.status).toBe("conflict");
    expect(pair.en).toBe("Handwritten English update.");
    expect(pair.zh).toBe("用户手写的中文内容。");

    // Now the slow in-flight #201 response arrives — it MUST NOT overwrite user's handwritten Chinese!
    state = editorReducer(state, {
      type: "COMPLETE_TRANSLATION",
      pairId,
      direction: "en-to-zh",
      requestId: 201,
      sourceRevision: 1,
      translatedText: "迟到的机器译文（不应覆盖手写）",
    });

    pair = findPairInDocument(state.document, pairId)!;
    expect(pair.status).toBe("conflict");
    expect(pair.zh).toBe("用户手写的中文内容。");

    // User clicks "以中文为准重译"
    state = editorReducer(state, {
      type: "START_TRANSLATION",
      pairId,
      direction: "zh-to-en",
      requestId: 202,
      sourceRevision: pair.zhRevision,
      forceResolveConflict: true,
    });
    state = editorReducer(state, {
      type: "COMPLETE_TRANSLATION",
      pairId,
      direction: "zh-to-en",
      requestId: 202,
      sourceRevision: pair.zhRevision,
      translatedText: "User's handwritten Chinese content.",
    });

    pair = findPairInDocument(state.document, pairId)!;
    expect(pair.status).toBe("idle");
    expect(pair.en).toBe("User's handwritten Chinese content.");
    expect(pair.zh).toBe("用户手写的中文内容。");
  });

  it("canceling rewrite keeps text unchanged; adopting rewrite replaces only target sentence and translates opposite side", () => {
    let state = createInitialEditorState(createSampleDocument());
    const pairId = "sample-b4-s1";
    const untouchedPairId = "sample-b4-s2";
    const beforeUntouched = structuredClone(
      findPairInDocument(state.document, untouchedPairId)
    );
    const originalEn = findPairInDocument(state.document, pairId)!.en;
    const originalZh = findPairInDocument(state.document, pairId)!.zh;

    state = editorReducer(state, {
      type: "START_REWRITE",
      pairId,
      lang: "en",
      style: "concise",
      requestId: 301,
    });
    state = editorReducer(state, {
      type: "COMPLETE_REWRITE",
      requestId: 301,
      rewrittenText: "Details matter.",
    });

    // Cancel rewrite -> completely unchanged
    const canceled = editorReducer(state, { type: "CANCEL_REWRITE" });
    expect(canceled.rewriteProposal).toBeNull();
    expect(findPairInDocument(canceled.document, pairId)!.en).toBe(originalEn);
    expect(findPairInDocument(canceled.document, pairId)!.zh).toBe(originalZh);

    // Adopt rewrite -> updates en and starts en-to-zh translation
    state = editorReducer(state, {
      type: "ADOPT_REWRITE",
      nextTranslationRequestId: 302,
    });
    const adoptedPair = findPairInDocument(state.document, pairId)!;
    expect(adoptedPair.en).toBe("Details matter.");
    expect(adoptedPair.status).toBe("translating");
    expect(adoptedPair.activeDirection).toBe("en-to-zh");
    expect(findPairInDocument(state.document, untouchedPairId)).toEqual(
      beforeUntouched
    );
  });

  it("prevents applying stale typo suggestions once a sentence has been manually edited by the user", () => {
    let state = createInitialEditorState(createSampleDocument());
    const pairId = "sample-b4-s1"; // "Every detail matters."
    const snapshot = findPairInDocument(state.document, pairId)!.en;

    const fakeIssue: TypoIssue = {
      id: "typo-1",
      pairId,
      lang: "en",
      sourceSnapshot: snapshot,
      original: "detail",
      suggestion: "aspect",
      reason: "测试纠错项",
      startOffset: snapshot.indexOf("detail"),
      endOffset: snapshot.indexOf("detail") + "detail".length,
      status: "open",
    };

    state = editorReducer(state, { type: "START_TYPO_CHECK" });
    state = editorReducer(state, {
      type: "COMPLETE_TYPO_CHECK",
      issues: [fakeIssue],
    });
    expect(state.typoIssues).toHaveLength(1);

    // User manually edits that sentence
    state = editorReducer(state, {
      type: "USER_EDIT_SENTENCE",
      pairId,
      lang: "en",
      text: "Every single detail matters deeply.",
    });

    // Old typo issue is automatically invalidated
    expect(state.typoIssues).toHaveLength(0);

    // Even if a stale APPLY_TYPO_FIX were dispatched against a manually injected stale issue, sourceSnapshot mismatch blocks mutation
    const stateWithForcedStale: typeof state = {
      ...state,
      typoIssues: [fakeIssue],
    };
    const afterAttempt = editorReducer(stateWithForcedStale, {
      type: "APPLY_TYPO_FIX",
      issueId: "typo-1",
      nextTranslationRequestId: 401,
    });
    expect(findPairInDocument(afterAttempt.document, pairId)!.en).toBe(
      "Every single detail matters deeply."
    );
    expect(afterAttempt.typoIssues).toHaveLength(0);
  });
});
