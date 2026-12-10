"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DocParseError,
  parsePlainEnglishText,
  parseUploadedFile,
} from "@/lib/docParser";
import {
  createInitialEditorState,
  directionForEditedLanguage,
  editorReducer,
  findPairInDocument,
  type EditorAction,
  type EditorState,
  type ExtendedBilingualDocument,
} from "@/lib/editorState";
import { createSampleDocument } from "@/lib/sampleDocument";
import {
  REWRITE_STYLE_LABELS,
  type ActiveSelection,
  type ApiErrorPayload,
  type BilingualDocument,
  type Language,
  type RewriteStyle,
  type TranslationDirection,
  type TypoIssue,
} from "@/lib/types";
import { SentencePairRow } from "./SentencePairRow";

const DEBOUNCE_DELAY_MS = 700;
const BATCH_CONCURRENCY = 2;
const TYPO_BATCH_SIZE = 15;

export interface BilingualEditorAppProps {
  initialApiConfigured?: boolean;
  modelName?: string;
}

interface PairContextInfo {
  contextBefore?: string;
  contextAfter?: string;
  isHeading: boolean;
}

function getPairContext(
  doc: ExtendedBilingualDocument,
  pairId: string,
  sourceLang: Language
): PairContextInfo {
  const flat: Array<{ id: string; text: string; isHeading: boolean }> = [];
  for (const block of doc.blocks) {
    const isHeading = block.type !== "paragraph";
    for (const p of block.pairs) {
      flat.push({
        id: p.id,
        text: sourceLang === "en" ? p.en : p.zh,
        isHeading,
      });
    }
  }
  const idx = flat.findIndex((item) => item.id === pairId);
  if (idx === -1) return { isHeading: false };
  return {
    contextBefore: idx > 0 ? flat[idx - 1].text : undefined,
    contextAfter: idx + 1 < flat.length ? flat[idx + 1].text : undefined,
    isHeading: flat[idx].isHeading,
  };
}

export function BilingualEditorApp({
  initialApiConfigured,
  modelName: initialModelName = "gemini-2.5-flash",
}: BilingualEditorAppProps = {}) {
  const [state, setState] = useState<EditorState>(() =>
    createInitialEditorState(createSampleDocument())
  );
  const stateRef = useRef<EditorState>(state);

  const dispatch = useCallback((action: EditorAction): EditorState => {
    const next = editorReducer(stateRef.current, action);
    stateRef.current = next;
    setState(next);
    return next;
  }, []);

  const [apiStatus, setApiStatus] = useState<
    "checking" | "configured" | "missing"
  >(
    initialApiConfigured === undefined
      ? "checking"
      : initialApiConfigured
        ? "configured"
        : "missing"
  );
  const [modelName, setModelName] = useState<string>(initialModelName);
  const apiConfigured = apiStatus === "configured";

  useEffect(() => {
    if (initialApiConfigured !== undefined) return;
    let active = true;
    fetch("/api/status", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { configured?: boolean; model?: string } | null) => {
        if (!active || !data) return;
        setApiStatus(data.configured ? "configured" : "missing");
        if (data.model) setModelName(data.model);
      })
      .catch(() => {
        if (active) setApiStatus("missing");
      });
    return () => {
      active = false;
    };
  }, [initialApiConfigured]);
  const [missingKeyAlert, setMissingKeyAlert] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [toolbarHint, setToolbarHint] = useState<string | null>(null);

  const [isPasteOpen, setIsPasteOpen] = useState<boolean>(false);
  const [pasteText, setPasteText] = useState<string>("");

  // Track both currently focused editing cell (for continuous editing highlight)
  // and last selected sentence (so toolbar "改写" knows which sentence & language to operate on)
  const [editingCell, setEditingCell] = useState<ActiveSelection | null>(null);
  const [selectedTarget, setSelectedTarget] = useState<ActiveSelection | null>(
    null
  );

  const [isRewriteMenuOpen, setIsRewriteMenuOpen] = useState<boolean>(false);
  const [openTypoId, setOpenTypoId] = useState<string | null>(null);

  const [batchProgress, setBatchProgress] = useState<{
    running: boolean;
    completed: number;
    total: number;
  }>({ running: false, completed: 0, total: 0 });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rewriteMenuRef = useRef<HTMLDivElement | null>(null);
  const requestCounterRef = useRef<number>(100);
  const batchGenerationRef = useRef<number>(0);
  const debounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  const clearPairDebounce = useCallback((pairId: string) => {
    const existing = debounceTimersRef.current.get(pairId);
    if (existing !== undefined) {
      clearTimeout(existing);
      debounceTimersRef.current.delete(pairId);
    }
  }, []);

  const clearAllDebounceTimers = useCallback(() => {
    for (const timer of debounceTimersRef.current.values()) {
      clearTimeout(timer);
    }
    debounceTimersRef.current.clear();
  }, []);

  useEffect(() => {
    return () => {
      clearAllDebounceTimers();
    };
  }, [clearAllDebounceTimers]);

  // Close rewrite dropdown on outside click
  useEffect(() => {
    if (!isRewriteMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        rewriteMenuRef.current &&
        !rewriteMenuRef.current.contains(e.target as Node)
      ) {
        setIsRewriteMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [isRewriteMenuOpen]);

  const sendTranslationHttpRequest = useCallback(
    async (params: {
      pairId: string;
      direction: TranslationDirection;
      requestId: number;
      sourceRevision: number;
      sourceText: string;
    }): Promise<{ missingKey?: boolean }> => {
      const sourceLang: Language =
        params.direction === "en-to-zh" ? "en" : "zh";
      const targetLang: Language =
        params.direction === "en-to-zh" ? "zh" : "en";

      if (!params.sourceText.trim()) {
        dispatch({
          type: "COMPLETE_TRANSLATION",
          pairId: params.pairId,
          direction: params.direction,
          requestId: params.requestId,
          sourceRevision: params.sourceRevision,
          translatedText: "",
        });
        return {};
      }

      const ctx = getPairContext(
        stateRef.current.document,
        params.pairId,
        sourceLang
      );

      try {
        const res = await fetch("/api/translate", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: params.sourceText,
            sourceLang,
            targetLang,
            contextBefore: ctx.contextBefore,
            contextAfter: ctx.contextAfter,
            isHeading: ctx.isHeading,
          }),
        });

        if (!res.ok) {
          let payload: ApiErrorPayload = { error: "翻译请求失败，请点击重试。" };
          try {
            payload = (await res.json()) as ApiErrorPayload;
          } catch {
            // keep fallback error
          }

          if (payload.code === "MISSING_API_KEY" || res.status === 503) {
            setApiStatus("missing");
            setMissingKeyAlert(
              payload.error ||
                "服务端尚未配置 GEMINI_API_KEY。请在项目根目录 .env.local 中填入密钥后重启服务。"
            );
            dispatch({
              type: "FAIL_TRANSLATION",
              pairId: params.pairId,
              requestId: params.requestId,
              status: "missing_key",
              errorMessage:
                payload.error ||
                "未配置 GEMINI_API_KEY，配置后可点击重试。",
            });
            return { missingKey: true };
          }

          dispatch({
            type: "FAIL_TRANSLATION",
            pairId: params.pairId,
            requestId: params.requestId,
            status: "error",
            errorMessage: payload.error || "翻译请求失败，请点击重试。",
          });
          return {};
        }

        const data = (await res.json()) as { translation: string };
        setApiStatus("configured");
        setMissingKeyAlert(null);

        dispatch({
          type: "COMPLETE_TRANSLATION",
          pairId: params.pairId,
          direction: params.direction,
          requestId: params.requestId,
          sourceRevision: params.sourceRevision,
          translatedText: data.translation ?? "",
        });
        return {};
      } catch {
        dispatch({
          type: "FAIL_TRANSLATION",
          pairId: params.pairId,
          requestId: params.requestId,
          status: "error",
          errorMessage: "网络连接异常，翻译未完成。",
        });
        return {};
      }
    },
    [dispatch]
  );

  const triggerPairTranslation = useCallback(
    async (
      pairId: string,
      direction: TranslationDirection,
      forceResolveConflict = false
    ): Promise<{ missingKey?: boolean }> => {
      const livePair = findPairInDocument(stateRef.current.document, pairId);
      if (!livePair) return {};
      if (livePair.status === "conflict" && !forceResolveConflict) {
        return {};
      }

      const sourceText =
        direction === "en-to-zh" ? livePair.en : livePair.zh;
      const sourceRevision =
        direction === "en-to-zh"
          ? livePair.enRevision
          : livePair.zhRevision;

      const requestId = ++requestCounterRef.current;
      dispatch({
        type: "START_TRANSLATION",
        pairId,
        direction,
        requestId,
        sourceRevision,
        forceResolveConflict,
      });

      return sendTranslationHttpRequest({
        pairId,
        direction,
        requestId,
        sourceRevision,
        sourceText,
      });
    },
    [dispatch, sendTranslationHttpRequest]
  );

  const scheduleDebouncedTranslation = useCallback(
    (pairId: string, editedLang: Language) => {
      clearPairDebounce(pairId);
      const direction = directionForEditedLanguage(editedLang);
      const timer = setTimeout(() => {
        debounceTimersRef.current.delete(pairId);
        const livePair = findPairInDocument(stateRef.current.document, pairId);
        if (!livePair || livePair.status === "conflict") return;
        void triggerPairTranslation(pairId, direction, false);
      }, DEBOUNCE_DELAY_MS);
      debounceTimersRef.current.set(pairId, timer);
    },
    [clearPairDebounce, triggerPairTranslation]
  );

  const startBatchTranslationQueue = useCallback(
    async (importedDoc: BilingualDocument) => {
      const generation = ++batchGenerationRef.current;
      const pairIds: string[] = [];
      for (const block of importedDoc.blocks) {
        for (const pair of block.pairs) {
          pairIds.push(pair.id);
        }
      }

      const total = pairIds.length;
      if (total === 0) {
        setBatchProgress({ running: false, completed: 0, total: 0 });
        return;
      }

      setBatchProgress({ running: true, completed: 0, total });

      let nextIndex = 0;
      let completedCount = 0;
      let haltedByMissingKey = false;

      const worker = async () => {
        while (
          !haltedByMissingKey &&
          batchGenerationRef.current === generation
        ) {
          const currentIdx = nextIndex;
          nextIndex += 1;
          if (currentIdx >= pairIds.length) break;

          const pairId = pairIds[currentIdx];
          const livePair = findPairInDocument(
            stateRef.current.document,
            pairId
          );
          if (!livePair || livePair.status !== "queued") {
            completedCount += 1;
            if (batchGenerationRef.current === generation) {
              setBatchProgress({
                running: completedCount < total,
                completed: completedCount,
                total,
              });
            }
            continue;
          }

          const outcome = await triggerPairTranslation(
            pairId,
            "en-to-zh",
            false
          );

          if (batchGenerationRef.current !== generation) return;

          if (outcome.missingKey) {
            haltedByMissingKey = true;
            dispatch({
              type: "MARK_QUEUED_MISSING_KEY",
              errorMessage:
                "未配置 GEMINI_API_KEY，配置后可点击重试翻译该句。",
            });
            setBatchProgress({
              running: false,
              completed: completedCount,
              total,
            });
            return;
          }

          completedCount += 1;
          setBatchProgress({
            running: completedCount < total,
            completed: completedCount,
            total,
          });
        }
      };

      const workerCount = Math.min(BATCH_CONCURRENCY, pairIds.length);
      await Promise.all(
        Array.from({ length: workerCount }, () => worker())
      );

      if (batchGenerationRef.current === generation && !haltedByMissingKey) {
        setBatchProgress({ running: false, completed: total, total });
      }
    },
    [dispatch, triggerPairTranslation]
  );

  const loadImportedDocument = useCallback(
    (doc: BilingualDocument) => {
      clearAllDebounceTimers();
      setImportError(null);
      setToolbarHint(null);
      setOpenTypoId(null);
      setIsRewriteMenuOpen(false);
      setEditingCell(null);
      setSelectedTarget(null);
      dispatch({ type: "LOAD_DOCUMENT", document: doc });
      void startBatchTranslationQueue(doc);
    },
    [clearAllDebounceTimers, dispatch, startBatchTranslationQueue]
  );

  // --- Top Entry Handlers: File Upload (.docx, .txt, legacy .doc prompt) & Paste English ---

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    // Reset input value so uploading the same filename again still triggers onChange
    e.target.value = "";
    if (!file) return;

    setImportError(null);
    try {
      const buffer = await file.arrayBuffer();
      const doc = await parseUploadedFile(file.name, new Uint8Array(buffer));
      setIsPasteOpen(false);
      loadImportedDocument(doc);
    } catch (err) {
      if (err instanceof DocParseError) {
        setImportError(err.message);
      } else {
        setImportError("读取文件失败，请确认文件格式为英文 .docx 或 UTF-8 .txt。");
      }
    }
  };

  const handleStartPasteTranslate = () => {
    setImportError(null);
    try {
      const doc = parsePlainEnglishText(pasteText);
      setIsPasteOpen(false);
      setPasteText("");
      loadImportedDocument(doc);
    } catch (err) {
      if (err instanceof DocParseError) {
        setImportError(err.message);
      } else {
        setImportError("解析粘贴的英文文本失败，请检查内容后重试。");
      }
    }
  };

  // --- Sentence Hover, Focus & Bidirectional Editing ---

  const handleHoverEnter = useCallback(
    (pairId: string) => {
      dispatch({ type: "SET_HOVERED_PAIR", pairId });
    },
    [dispatch]
  );

  const handleHoverLeave = useCallback(
    (pairId: string) => {
      if (stateRef.current.hoveredPairId === pairId) {
        dispatch({ type: "SET_HOVERED_PAIR", pairId: null });
      }
    },
    [dispatch]
  );

  const handleFocusCell = useCallback(
    (pairId: string, lang: Language) => {
      const sel: ActiveSelection = { pairId, lang };
      setEditingCell(sel);
      setSelectedTarget(sel);
      setToolbarHint(null);
      dispatch({ type: "SET_ACTIVE_SELECTION", selection: sel });
    },
    [dispatch]
  );

  const handleBlurCell = useCallback((pairId: string, lang: Language) => {
    setEditingCell((prev) =>
      prev?.pairId === pairId && prev?.lang === lang ? null : prev
    );
  }, []);

  const handleCompositionStartCell = useCallback(
    (pairId: string) => {
      clearPairDebounce(pairId);
    },
    [clearPairDebounce]
  );

  const handleEditText = useCallback(
    (
      pairId: string,
      lang: Language,
      newText: string,
      isComposing: boolean
    ) => {
      clearPairDebounce(pairId);
      const existing = findPairInDocument(stateRef.current.document, pairId);
      if (!existing) return;
      const prevText = lang === "en" ? existing.en : existing.zh;
      if (prevText === newText) return;

      const nextState = dispatch({
        type: "USER_EDIT_SENTENCE",
        pairId,
        lang,
        text: newText,
      });

      const updatedPair = findPairInDocument(nextState.document, pairId);
      if (!updatedPair || updatedPair.status === "conflict") {
        return;
      }

      if (!isComposing) {
        scheduleDebouncedTranslation(pairId, lang);
      }
    },
    [clearPairDebounce, dispatch, scheduleDebouncedTranslation]
  );

  const handleCompositionEndCell = useCallback(
    (pairId: string, lang: Language, committedText: string) => {
      const existing = findPairInDocument(stateRef.current.document, pairId);
      if (!existing) return;

      const currentText = lang === "en" ? existing.en : existing.zh;
      let latestPair = existing;

      if (currentText !== committedText) {
        const nextState = dispatch({
          type: "USER_EDIT_SENTENCE",
          pairId,
          lang,
          text: committedText,
        });
        const found = findPairInDocument(nextState.document, pairId);
        if (!found) return;
        latestPair = found;
      }

      if (latestPair.status === "conflict") {
        clearPairDebounce(pairId);
        return;
      }

      if (
        latestPair.pendingDirection === directionForEditedLanguage(lang)
      ) {
        scheduleDebouncedTranslation(pairId, lang);
      }
    },
    [clearPairDebounce, dispatch, scheduleDebouncedTranslation]
  );

  const handleRetryPair = useCallback(
    (pairId: string) => {
      clearPairDebounce(pairId);
      const pair = findPairInDocument(stateRef.current.document, pairId);
      if (!pair) return;
      const dir = pair.activeDirection ?? "en-to-zh";
      void triggerPairTranslation(pairId, dir, false);
    },
    [clearPairDebounce, triggerPairTranslation]
  );

  const handleResolveConflict = useCallback(
    (pairId: string, direction: TranslationDirection) => {
      clearPairDebounce(pairId);
      void triggerPairTranslation(pairId, direction, true);
    },
    [clearPairDebounce, triggerPairTranslation]
  );

  // --- Rewrite Handlers ("更自然" | "更简洁" | "更正式") ---

  const requestRewriteForTarget = useCallback(
    async (pairId: string, lang: Language, style: RewriteStyle) => {
      setIsRewriteMenuOpen(false);
      setToolbarHint(null);
      const pair = findPairInDocument(stateRef.current.document, pairId);
      if (!pair) return;

      const sourceText = (lang === "en" ? pair.en : pair.zh).trim();
      if (!sourceText) {
        setToolbarHint("当前选中的句子为空，请先输入内容后再点击“改写”。");
        return;
      }

      const reqId = ++requestCounterRef.current;
      dispatch({
        type: "START_REWRITE",
        pairId,
        lang,
        style,
        requestId: reqId,
      });

      const ctx = getPairContext(stateRef.current.document, pairId, lang);
      const combinedContext = [ctx.contextBefore, ctx.contextAfter]
        .filter(Boolean)
        .join(" ");

      try {
        const res = await fetch("/api/rewrite", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            text: sourceText,
            lang,
            style,
            context: combinedContext || undefined,
          }),
        });

        if (!res.ok) {
          let payload: ApiErrorPayload = { error: "获取改写建议失败，请重试。" };
          try {
            payload = (await res.json()) as ApiErrorPayload;
          } catch {
            // ignore
          }
          if (payload.code === "MISSING_API_KEY" || res.status === 503) {
            setApiStatus("missing");
            setMissingKeyAlert(
              payload.error ||
                "服务端尚未配置 GEMINI_API_KEY，无法调用在线改写。"
            );
            dispatch({
              type: "FAIL_REWRITE",
              requestId: reqId,
              status: "missing_key",
              errorMessage:
                payload.error || "未配置 GEMINI_API_KEY，请配置后重试。",
            });
            return;
          }

          dispatch({
            type: "FAIL_REWRITE",
            requestId: reqId,
            status: "error",
            errorMessage: payload.error || "获取改写建议失败，请重试。",
          });
          return;
        }

        const data = (await res.json()) as { rewritten: string };
        setApiStatus("configured");
        setMissingKeyAlert(null);
        dispatch({
          type: "COMPLETE_REWRITE",
          requestId: reqId,
          rewrittenText: data.rewritten,
        });
      } catch {
        dispatch({
          type: "FAIL_REWRITE",
          requestId: reqId,
          status: "error",
          errorMessage: "网络异常，无法获取改写建议。",
        });
      }
    },
    [dispatch]
  );

  const handleAdoptRewrite = useCallback(() => {
    const proposal = stateRef.current.rewriteProposal;
    if (!proposal || proposal.status !== "ready") return;

    clearPairDebounce(proposal.pairId);
    const transReqId = ++requestCounterRef.current;
    const nextState = dispatch({
      type: "ADOPT_REWRITE",
      nextTranslationRequestId: transReqId,
    });

    const updatedPair = findPairInDocument(
      nextState.document,
      proposal.pairId
    );
    if (!updatedPair) return;

    const dir = directionForEditedLanguage(proposal.lang);
    const sourceRevision =
      proposal.lang === "en"
        ? updatedPair.enRevision
        : updatedPair.zhRevision;
    const sourceText =
      proposal.lang === "en" ? updatedPair.en : updatedPair.zh;

    void sendTranslationHttpRequest({
      pairId: proposal.pairId,
      direction: dir,
      requestId: transReqId,
      sourceRevision,
      sourceText,
    });
  }, [clearPairDebounce, dispatch, sendTranslationHttpRequest]);

  const handleCancelRewrite = useCallback(() => {
    dispatch({ type: "CANCEL_REWRITE" });
  }, [dispatch]);

  // --- Typo Check Handlers ("检查错字") ---

  const handleCheckTypos = useCallback(async () => {
    setToolbarHint(null);
    setOpenTypoId(null);

    const allPairs: Array<{ pairId: string; en: string; zh: string }> = [];
    for (const block of stateRef.current.document.blocks) {
      for (const pair of block.pairs) {
        if (pair.en.trim() || pair.zh.trim()) {
          allPairs.push({
            pairId: pair.id,
            en: pair.en,
            zh: pair.zh,
          });
        }
      }
    }

    if (allPairs.length === 0) return;

    dispatch({ type: "START_TYPO_CHECK" });

    const collectedIssues: TypoIssue[] = [];

    try {
      for (let i = 0; i < allPairs.length; i += TYPO_BATCH_SIZE) {
        const chunk = allPairs.slice(i, i + TYPO_BATCH_SIZE);
        const res = await fetch("/api/check-typos", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ items: chunk }),
        });

        if (!res.ok) {
          let payload: ApiErrorPayload = { error: "错字检查请求失败，请重试。" };
          try {
            payload = (await res.json()) as ApiErrorPayload;
          } catch {
            // ignore
          }
          if (payload.code === "MISSING_API_KEY" || res.status === 503) {
            setApiStatus("missing");
            const msg =
              payload.error ||
              "服务端尚未配置 GEMINI_API_KEY，无法调用错字检查。";
            setMissingKeyAlert(msg);
            dispatch({
              type: "FAIL_TYPO_CHECK",
              status: "missing_key",
              message: msg,
            });
            return;
          }

          dispatch({
            type: "FAIL_TYPO_CHECK",
            status: "error",
            message: payload.error || "错字检查请求失败，请稍后重试。",
          });
          return;
        }

        const data = (await res.json()) as { issues: TypoIssue[] };
        if (Array.isArray(data.issues)) {
          collectedIssues.push(...data.issues);
        }
      }

      setApiStatus("configured");
      setMissingKeyAlert(null);
      dispatch({
        type: "COMPLETE_TYPO_CHECK",
        issues: collectedIssues,
      });
    } catch {
      dispatch({
        type: "FAIL_TYPO_CHECK",
        status: "error",
        message: "网络连接异常，错字检查未能完成。",
      });
    }
  }, [dispatch]);

  const handleApplyTypo = useCallback(
    (issueId: string) => {
      const targetIssue = stateRef.current.typoIssues.find(
        (item) => item.id === issueId && item.status === "open"
      );
      if (!targetIssue) return;

      const livePair = findPairInDocument(
        stateRef.current.document,
        targetIssue.pairId
      );
      if (!livePair) return;

      const liveText =
        targetIssue.lang === "en" ? livePair.en : livePair.zh;
      if (
        liveText !== targetIssue.sourceSnapshot ||
        liveText.slice(targetIssue.startOffset, targetIssue.endOffset) !==
          targetIssue.original
      ) {
        // Stale suggestion on an already-edited sentence: discard safely without applying
        dispatch({ type: "IGNORE_TYPO_ISSUE", issueId });
        setOpenTypoId(null);
        return;
      }

      clearPairDebounce(targetIssue.pairId);
      const transReqId = ++requestCounterRef.current;
      const nextState = dispatch({
        type: "APPLY_TYPO_FIX",
        issueId,
        nextTranslationRequestId: transReqId,
      });
      setOpenTypoId(null);

      const updatedPair = findPairInDocument(
        nextState.document,
        targetIssue.pairId
      );
      if (!updatedPair) return;

      const dir = directionForEditedLanguage(targetIssue.lang);
      const sourceRevision =
        targetIssue.lang === "en"
          ? updatedPair.enRevision
          : updatedPair.zhRevision;
      const sourceText =
        targetIssue.lang === "en" ? updatedPair.en : updatedPair.zh;

      void sendTranslationHttpRequest({
        pairId: targetIssue.pairId,
        direction: dir,
        requestId: transReqId,
        sourceRevision,
        sourceText,
      });
    },
    [clearPairDebounce, dispatch, sendTranslationHttpRequest]
  );

  const handleIgnoreTypo = useCallback(
    (issueId: string) => {
      dispatch({ type: "IGNORE_TYPO_ISSUE", issueId });
      setOpenTypoId((prev) => (prev === issueId ? null : prev));
    },
    [dispatch]
  );

  // Pre-group typo issues by `${pairId}:${lang}` for O(1) per-row lookup
  const typoIssuesByCell = useMemo(() => {
    const map = new Map<string, TypoIssue[]>();
    for (const issue of state.typoIssues) {
      if (issue.status !== "open") continue;
      const key = `${issue.pairId}:${issue.lang}`;
      const list = map.get(key);
      if (list) {
        list.push(issue);
      } else {
        map.set(key, [issue]);
      }
    }
    return map;
  }, [state.typoIssues]);

  const totalSentenceCount = useMemo(() => {
    let count = 0;
    for (const b of state.document.blocks) {
      count += b.pairs.length;
    }
    return count;
  }, [state.document.blocks]);

  const openTypoCount = useMemo(
    () => state.typoIssues.filter((i) => i.status === "open").length,
    [state.typoIssues]
  );

  return (
    <div className="app-shell">
      <header className="top-header">
        <div className="top-header-inner">
          <div className="brand-group">
            <h1 className="brand-title">
              <span className="brand-mark" aria-hidden="true">
                译
              </span>
              <span>TranSide 英中对照翻译编辑器</span>
            </h1>
            <span className="brand-subtitle">
              逐句对齐 · 双栏直接编辑 · 自动双向重译
            </span>
          </div>

          <div className="entry-actions">
            <input
              ref={fileInputRef}
              id="file-upload-input"
              data-testid="file-upload-input"
              type="file"
              accept=".docx,.txt,.doc"
              className="hidden-file-input"
              onChange={handleFileChange}
            />
            <button
              type="button"
              id="upload-file-btn"
              data-testid="upload-file-btn"
              className="btn"
              onClick={() => fileInputRef.current?.click()}
            >
              上传文件
            </button>

            <button
              type="button"
              id="paste-english-btn"
              data-testid="paste-english-btn"
              className={`btn ${isPasteOpen ? "" : "btn-primary"}`}
              aria-expanded={isPasteOpen}
              onClick={() => {
                setImportError(null);
                setIsPasteOpen((prev) => !prev);
              }}
            >
              粘贴英文
            </button>
          </div>
        </div>
      </header>

      {isPasteOpen && (
        <section
          className="paste-drawer"
          aria-label="粘贴英文导入面板"
          data-testid="paste-drawer"
        >
          <div className="paste-drawer-inner">
            <div className="paste-drawer-header">
              <label
                htmlFor="paste-english-input"
                className="paste-drawer-label"
              >
                粘贴英文正文
              </label>
              <span className="paste-drawer-hint">
                保留换行段落分组，自动识别 Dr.、e.g.、3.14 等常见缩写与小数分句
              </span>
            </div>
            <textarea
              id="paste-english-input"
              data-testid="paste-english-input"
              className="paste-textarea"
              placeholder="在此粘贴一段或多段英文内容，点击下方“开始对照翻译”立即进入双栏编辑…"
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
            />
            <div className="paste-drawer-footer">
              <button
                type="button"
                id="cancel-paste-btn"
                className="btn btn-sm"
                onClick={() => setIsPasteOpen(false)}
              >
                取消
              </button>
              <button
                type="button"
                id="start-paste-translate-btn"
                data-testid="start-paste-translate-btn"
                className="btn btn-primary btn-sm"
                disabled={!pasteText.trim()}
                onClick={handleStartPasteTranslate}
              >
                开始对照翻译
              </button>
            </div>
          </div>
        </section>
      )}

      <div className="banners-stack">
        {apiStatus === "missing" && (
          <div
            className="notice-banner notice-banner-amber"
            role="status"
            data-testid="api-config-banner"
          >
            <div>
              <strong>当前未检测到服务端 API 密钥（示例体验模式）：</strong>
              {missingKeyAlert ? (
                <span> {missingKeyAlert} </span>
              ) : (
                <span>
                  页面已加载内置双语示例，可直接体验双栏排版、句对同步高亮与就地编辑。如需实际调用 Gemini 翻译、改写与错字检查，请复制{" "}
                  <code>.env.example</code> 为 <code>.env.local</code> 并填入{" "}
                  <code>GEMINI_API_KEY</code> 后重启服务。
                </span>
              )}
            </div>
          </div>
        )}

        {importError && (
          <div
            className="notice-banner notice-banner-danger"
            role="alert"
            data-testid="import-error-banner"
          >
            <span>{importError}</span>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => setImportError(null)}
            >
              关闭
            </button>
          </div>
        )}

        {toolbarHint && (
          <div
            className="notice-banner notice-banner-info"
            role="status"
            data-testid="toolbar-hint-banner"
          >
            <span>{toolbarHint}</span>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={() => setToolbarHint(null)}
            >
              知道了
            </button>
          </div>
        )}

        {state.typoCheckMessage && (
          <div
            className={`notice-banner ${
              state.typoCheckStatus === "error" ||
              state.typoCheckStatus === "missing_key"
                ? "notice-banner-danger"
                : "notice-banner-info"
            }`}
            role="status"
            data-testid="typo-status-banner"
          >
            <span>{state.typoCheckMessage}</span>
          </div>
        )}
      </div>

      <div className="editor-toolbar-wrap">
        <nav className="editor-toolbar" aria-label="编辑器工具栏">
          <div className="doc-meta">
            <span className="doc-title-badge" title={state.document.title}>
              {state.document.title}
            </span>
            {state.document.isSample && (
              <span className="sample-tag" data-testid="sample-doc-badge">
                双语示例文档
              </span>
            )}
            <span className="api-status-pill" title={`服务端模型：${modelName}`}>
              <span
                className={`status-dot ${
                  apiConfigured ? "status-dot-ready" : "status-dot-demo"
                }`}
                aria-hidden="true"
              />
              <span>
                {apiConfigured ? "Gemini 服务就绪" : "未配置密钥 · 示例可编辑"}
              </span>
            </span>
            <span className="selection-indicator">
              共 {totalSentenceCount} 句对
            </span>
          </div>

          <div className="toolbar-tools">
            <span
              className="selection-indicator"
              data-testid="selection-indicator"
            >
              {selectedTarget
                ? `已选：${selectedTarget.lang === "en" ? "英文句" : "中文句"}`
                : "点击任一句子可改写"}
            </span>

            <div className="rewrite-menu-container" ref={rewriteMenuRef}>
              <button
                type="button"
                id="rewrite-menu-btn"
                data-testid="rewrite-menu-btn"
                className="btn btn-sm"
                aria-haspopup="menu"
                aria-expanded={isRewriteMenuOpen}
                onMouseDown={(e) => {
                  // Prevent stealing focus from the currently edited sentence textarea
                  e.preventDefault();
                }}
                onClick={() => {
                  if (!selectedTarget) {
                    setToolbarHint(
                      "请先点击左侧英文或右侧中文中的任意一句，再选择“改写”。"
                    );
                    return;
                  }
                  setIsRewriteMenuOpen((prev) => !prev);
                }}
              >
                改写 ▾
              </button>

              {isRewriteMenuOpen && selectedTarget && (
                <div
                  className="rewrite-dropdown"
                  role="menu"
                  data-testid="rewrite-dropdown"
                >
                  {(
                    [
                      ["natural", "贴近母语流畅表达"],
                      ["concise", "精简冗余保留原意"],
                      ["formal", "严谨规范书面语体"],
                    ] as Array<[RewriteStyle, string]>
                  ).map(([style, desc]) => (
                    <button
                      key={style}
                      type="button"
                      role="menuitem"
                      id={`rewrite-style-${style}`}
                      data-testid={`rewrite-style-${style}`}
                      className="rewrite-option-btn"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        void requestRewriteForTarget(
                          selectedTarget.pairId,
                          selectedTarget.lang,
                          style
                        );
                      }}
                    >
                      <span>{REWRITE_STYLE_LABELS[style]}</span>
                      <span className="rewrite-option-desc">{desc}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

            <span className="toolbar-divider" aria-hidden="true" />

            <button
              type="button"
              id="check-typos-btn"
              data-testid="check-typos-btn"
              className="btn btn-sm"
              disabled={state.typoCheckStatus === "checking"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => {
                void handleCheckTypos();
              }}
            >
              {state.typoCheckStatus === "checking"
                ? "正在检查错字…"
                : openTypoCount > 0
                  ? `检查错字 (${openTypoCount})`
                  : "检查错字"}
            </button>
          </div>
        </nav>

        {batchProgress.running && batchProgress.total > 0 && (
          <div
            className="batch-progress-strip"
            role="status"
            data-testid="batch-progress-strip"
          >
            <span>
              正在分批翻译导入文稿：已完成 {batchProgress.completed} /{" "}
              {batchProgress.total} 句
            </span>
            <div className="progress-track" aria-hidden="true">
              <div
                className="progress-fill"
                style={{
                  width: `${Math.round(
                    (batchProgress.completed / batchProgress.total) * 100
                  )}%`,
                }}
              />
            </div>
          </div>
        )}
      </div>

      <main className="manuscript-wrapper">
        <article
          className="manuscript-sheet"
          aria-label="英中双向对照文档正文"
        >
          <div className="column-header-row" aria-hidden="true">
            <div className="column-header-cell">
              <span>英文 · ENGLISH</span>
              <span>点击任意句直接编辑</span>
            </div>
            <div className="column-header-cell">
              <span>简体中文 · SIMPLIFIED CHINESE</span>
              <span>修改任一侧自动重译对应句</span>
            </div>
          </div>

          <div className="document-body" data-testid="document-body">
            {state.document.blocks.map((block) => (
              <section
                key={block.id}
                id={`block-${block.id}`}
                data-testid={`block-${block.id}`}
                data-block-type={block.type}
                className="paragraph-block"
              >
                {block.pairs.map((pair) => {
                  const isHovered = state.hoveredPairId === pair.id;
                  const isActive =
                    editingCell?.pairId === pair.id ||
                    state.rewriteProposal?.pairId === pair.id ||
                    (openTypoId !== null &&
                      state.typoIssues.some(
                        (i) => i.id === openTypoId && i.pairId === pair.id
                      ));

                  const rowRewriteProposal =
                    state.rewriteProposal?.pairId === pair.id
                      ? state.rewriteProposal
                      : null;

                  return (
                    <SentencePairRow
                      key={pair.id}
                      pair={pair}
                      isHovered={isHovered}
                      isActive={isActive}
                      batchCompletedCount={batchProgress.completed}
                      batchTotalCount={batchProgress.total}
                      enTypoIssues={
                        typoIssuesByCell.get(`${pair.id}:en`) ?? []
                      }
                      zhTypoIssues={
                        typoIssuesByCell.get(`${pair.id}:zh`) ?? []
                      }
                      openTypoId={openTypoId}
                      rewriteProposal={rowRewriteProposal}
                      onOpenTypo={setOpenTypoId}
                      onApplyTypo={handleApplyTypo}
                      onIgnoreTypo={handleIgnoreTypo}
                      onHoverEnter={handleHoverEnter}
                      onHoverLeave={handleHoverLeave}
                      onFocusCell={handleFocusCell}
                      onBlurCell={handleBlurCell}
                      onEditText={handleEditText}
                      onCompositionStartCell={handleCompositionStartCell}
                      onCompositionEndCell={handleCompositionEndCell}
                      onRetryPair={handleRetryPair}
                      onResolveConflict={handleResolveConflict}
                      onRequestRewriteStyle={(pId, l, st) => {
                        void requestRewriteForTarget(pId, l, st);
                      }}
                      onAdoptRewrite={handleAdoptRewrite}
                      onCancelRewrite={handleCancelRewrite}
                    />
                  );
                })}
              </section>
            ))}
          </div>
        </article>
      </main>
    </div>
  );
}
