"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  DocParseError,
  parsePlainEnglishText,
  parseUploadedFile,
} from "@/lib/docParser";
import {
  buildBilingualDocxBytes,
  buildChineseDocxBytes,
} from "@/lib/docxBuilder";
import {
  createInitialEditorState,
  directionForEditedLanguage,
  editorReducer,
  findPairInDocument,
  type EditorAction,
  type EditorState,
  type ExtendedBilingualDocument,
} from "@/lib/editorState";
import {
  computeDocumentStats,
  formatBilingualText,
  formatChineseOnly,
} from "@/lib/exportFormatter";
import { createSampleDocument } from "@/lib/sampleDocument";
import {
  DOMAIN_PRESET_LABELS,
  REWRITE_STYLE_LABELS,
  type ActiveSelection,
  type ApiErrorPayload,
  type BilingualDocument,
  type CustomClientSettings,
  type GlossaryEntry,
  type GlossaryTermPair,
  type Language,
  type RewriteStyle,
  type TranslationDirection,
  type TypoIssue,
} from "@/lib/types";
import { ApiSettingsModal } from "./ApiSettingsModal";
import { GlossaryDrawer } from "./GlossaryDrawer";
import { SentencePairRow } from "./SentencePairRow";

const DEBOUNCE_DELAY_MS = 700;
const BATCH_CONCURRENCY = 2;
const TYPO_BATCH_SIZE = 15;

const STORAGE_KEY_SETTINGS = "transide_byok_settings_v2";
const STORAGE_KEY_GLOSSARY = "transide_glossary_v2";

const DEFAULT_CLIENT_SETTINGS: CustomClientSettings = {
  apiKey: "",
  model: "gemini-2.5-flash",
  rememberInBrowser: false,
  domainPreset: "general",
  customInstruction: "",
};

const SAMPLE_GLOSSARY_TERMS: Array<{ en: string; zh: string }> = [
  { en: "calibration log", zh: "标定日志" },
  { en: "thermocouples", zh: "热电偶" },
  { en: "optical probes", zh: "光学探针" },
  { en: "thermal drift", zh: "热漂移" },
];

const QUICK_DEMO_PASTE_TEXT = `# Field Calibration Summary
Dr. Carter recorded 3.14 volts across the optical bridge, e.g. under low-temperature stress. Signal stability exceeded baseline expectations.

Every measurement counts. Careful bilingual review eliminates ambiguity before publication. Every measurement counts.`;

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

  const [serverApiStatus, setServerApiStatus] = useState<
    "checking" | "configured" | "missing"
  >(
    initialApiConfigured === undefined
      ? "checking"
      : initialApiConfigured
        ? "configured"
        : "missing"
  );
  const [serverModelName, setServerModelName] =
    useState<string>(initialModelName);

  // V2 Custom BYOK & Domain Preferences
  const [clientSettings, setClientSettings] = useState<CustomClientSettings>(
    DEFAULT_CLIENT_SETTINGS
  );
  const clientSettingsRef = useRef<CustomClientSettings>(clientSettings);

  const [isSettingsModalOpen, setIsSettingsModalOpen] =
    useState<boolean>(false);

  // V2 Terminology Glossary
  const [glossaryEntries, setGlossaryEntries] = useState<GlossaryEntry[]>([]);
  const glossaryRef = useRef<GlossaryEntry[]>(glossaryEntries);
  const [isGlossaryOpen, setIsGlossaryOpen] = useState<boolean>(false);

  // V2 Search & Filter
  const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [onlyIssuesFilter, setOnlyIssuesFilter] = useState<boolean>(false);

  const hasUserByokKey = clientSettings.apiKey.trim().length > 0;
  const effectiveApiReady =
    hasUserByokKey || serverApiStatus === "configured";
  const effectiveModelName =
    clientSettings.model.trim() || serverModelName || "gemini-2.5-flash";

  const [isConfigBannerCollapsed, setIsConfigBannerCollapsed] =
    useState<boolean>(false);
  const [showSetupSteps, setShowSetupSteps] = useState<boolean>(false);

  // Hydrate opt-in localStorage settings & glossary asynchronously after mount
  useEffect(() => {
    queueMicrotask(() => {
      try {
        const rawSettings = window.localStorage.getItem(STORAGE_KEY_SETTINGS);
        if (rawSettings) {
          const parsed = JSON.parse(rawSettings) as Partial<CustomClientSettings>;
          if (parsed && parsed.rememberInBrowser) {
            const hydrated: CustomClientSettings = {
              apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
              model:
                typeof parsed.model === "string" && parsed.model.trim()
                  ? parsed.model
                  : "gemini-2.5-flash",
              rememberInBrowser: true,
              domainPreset:
                parsed.domainPreset === "academic" ||
                parsed.domainPreset === "technical" ||
                parsed.domainPreset === "business" ||
                parsed.domainPreset === "literary"
                  ? parsed.domainPreset
                  : "general",
              customInstruction:
                typeof parsed.customInstruction === "string"
                  ? parsed.customInstruction
                  : "",
            };
            clientSettingsRef.current = hydrated;
            setClientSettings(hydrated);
          }
        }

        const rawGlossary = window.localStorage.getItem(STORAGE_KEY_GLOSSARY);
        if (rawGlossary) {
          const parsedG = JSON.parse(rawGlossary) as GlossaryEntry[];
          if (Array.isArray(parsedG)) {
            glossaryRef.current = parsedG;
            setGlossaryEntries(parsedG);
          }
        }
      } catch {
        // ignore storage errors in restricted environments
      }
    });
  }, []);

  useEffect(() => {
    if (initialApiConfigured !== undefined) return;
    let active = true;
    fetch("/api/status", { cache: "no-store" })
      .then((res) => (res.ok ? res.json() : null))
      .then((data: { configured?: boolean; model?: string } | null) => {
        if (!active || !data) return;
        setServerApiStatus(data.configured ? "configured" : "missing");
        if (data.model) setServerModelName(data.model);
      })
      .catch(() => {
        if (active) setServerApiStatus("missing");
      });
    return () => {
      active = false;
    };
  }, [initialApiConfigured]);

  const [missingKeyAlert, setMissingKeyAlert] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [toolbarHint, setToolbarHint] = useState<string | null>(null);
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const [isPasteOpen, setIsPasteOpen] = useState<boolean>(false);
  const [pasteText, setPasteText] = useState<string>("");
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);
  const [layoutMode, setLayoutMode] = useState<"side-by-side" | "stacked">(
    "side-by-side"
  );

  const [editingCell, setEditingCell] = useState<ActiveSelection | null>(null);
  const [selectedTarget, setSelectedTarget] = useState<ActiveSelection | null>(
    null
  );

  const [isRewriteMenuOpen, setIsRewriteMenuOpen] = useState<boolean>(false);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState<boolean>(false);
  const [openTypoId, setOpenTypoId] = useState<string | null>(null);

  const [batchProgress, setBatchProgress] = useState<{
    running: boolean;
    completed: number;
    total: number;
  }>({ running: false, completed: 0, total: 0 });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rewriteMenuRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef<number>(0);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const requestCounterRef = useRef<number>(100);
  const pairUidCounterRef = useRef<number>(1);
  const batchGenerationRef = useRef<number>(0);
  const debounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  const showToast = useCallback((msg: string) => {
    setToastMessage(msg);
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      setToastMessage(null);
      toastTimerRef.current = null;
    }, 2400);
  }, []);

  const buildRequestAuthHeaders = useCallback((): Record<string, string> => {
    const cfg = clientSettingsRef.current;
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
    };
    if (cfg.apiKey.trim()) {
      headers["x-user-gemini-key"] = cfg.apiKey.trim();
    }
    if (cfg.model.trim()) {
      headers["x-user-gemini-model"] = cfg.model.trim();
    }
    return headers;
  }, []);

  const getActiveGlossaryPairs = useCallback((): GlossaryTermPair[] => {
    return glossaryRef.current
      .filter((g) => g.enabled && g.en.trim() && g.zh.trim())
      .map((g) => ({ en: g.en.trim(), zh: g.zh.trim() }));
  }, []);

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
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [clearAllDebounceTimers]);

  // Close dropdowns on outside click
  useEffect(() => {
    if (!isRewriteMenuOpen && !isExportMenuOpen) return;
    const handleOutside = (e: MouseEvent) => {
      if (
        isRewriteMenuOpen &&
        rewriteMenuRef.current &&
        !rewriteMenuRef.current.contains(e.target as Node)
      ) {
        setIsRewriteMenuOpen(false);
      }
      if (
        isExportMenuOpen &&
        exportMenuRef.current &&
        !exportMenuRef.current.contains(e.target as Node)
      ) {
        setIsExportMenuOpen(false);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [isRewriteMenuOpen, isExportMenuOpen]);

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
      const cfg = clientSettingsRef.current;

      try {
        const res = await fetch("/api/translate", {
          method: "POST",
          headers: buildRequestAuthHeaders(),
          body: JSON.stringify({
            text: params.sourceText,
            sourceLang,
            targetLang,
            contextBefore: ctx.contextBefore,
            contextAfter: ctx.contextAfter,
            isHeading: ctx.isHeading,
            glossary: getActiveGlossaryPairs(),
            domainPreset: cfg.domainPreset,
            customInstruction: cfg.customInstruction || undefined,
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
            if (!clientSettingsRef.current.apiKey.trim()) {
              setServerApiStatus("missing");
            }
            setIsConfigBannerCollapsed(false);
            setMissingKeyAlert(
              payload.error ||
                "未检测到可用密钥。可点击右上角「客定 API」填入你自己的免费 Gemini API Key。"
            );
            dispatch({
              type: "FAIL_TRANSLATION",
              pairId: params.pairId,
              requestId: params.requestId,
              status: "missing_key",
              errorMessage:
                payload.error ||
                "未配置 GEMINI_API_KEY，可点击右上角「客定 API」填入密钥后重试。",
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
        if (!clientSettingsRef.current.apiKey.trim()) {
          setServerApiStatus("configured");
        }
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
    [buildRequestAuthHeaders, dispatch, getActiveGlossaryPairs]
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

      const sourceText = direction === "en-to-zh" ? livePair.en : livePair.zh;
      const sourceRevision =
        direction === "en-to-zh" ? livePair.enRevision : livePair.zhRevision;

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
                "未配置 GEMINI_API_KEY，可点击右上角「客定 API」填入密钥后重试。",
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
      await Promise.all(Array.from({ length: workerCount }, () => worker()));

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
      setIsExportMenuOpen(false);
      setEditingCell(null);
      setSelectedTarget(null);
      dispatch({ type: "LOAD_DOCUMENT", document: doc });
      void startBatchTranslationQueue(doc);
    },
    [clearAllDebounceTimers, dispatch, startBatchTranslationQueue]
  );

  const handleRestoreSample = useCallback(() => {
    clearAllDebounceTimers();
    batchGenerationRef.current += 1;
    setBatchProgress({ running: false, completed: 0, total: 0 });
    setImportError(null);
    setToolbarHint(null);
    setOpenTypoId(null);
    setEditingCell(null);
    setSelectedTarget(null);
    dispatch({ type: "LOAD_DOCUMENT", document: createSampleDocument() });
    showToast("已恢复内置双语示例文稿");
  }, [clearAllDebounceTimers, dispatch, showToast]);

  // --- V2 BYOK Settings & Glossary Handlers ---

  const handleRetryAllFailed = useCallback(async () => {
    const failedPairs: Array<{ id: string; dir: TranslationDirection }> = [];
    for (const block of stateRef.current.document.blocks) {
      for (const pair of block.pairs) {
        if (pair.status === "error" || pair.status === "missing_key") {
          failedPairs.push({
            id: pair.id,
            dir: pair.activeDirection ?? "en-to-zh",
          });
        }
      }
    }
    for (const item of failedPairs) {
      const outcome = await triggerPairTranslation(item.id, item.dir, false);
      if (outcome.missingKey) break;
    }
  }, [triggerPairTranslation]);

  const handleSaveClientSettings = useCallback(
    (next: CustomClientSettings) => {
      clientSettingsRef.current = next;
      setClientSettings(next);
      setIsSettingsModalOpen(false);

      try {
        if (next.rememberInBrowser) {
          window.localStorage.setItem(
            STORAGE_KEY_SETTINGS,
            JSON.stringify(next)
          );
        } else {
          window.localStorage.removeItem(STORAGE_KEY_SETTINGS);
        }
      } catch {
        // ignore storage restrictions
      }

      if (next.apiKey.trim()) {
        setMissingKeyAlert(null);
        showToast("已启用你的客定 API 设置");
        // Automatically retry any pending missing_key rows!
        const hasPendingMissing = stateRef.current.document.blocks.some((b) =>
          b.pairs.some((p) => p.status === "missing_key")
        );
        if (hasPendingMissing) {
          void handleRetryAllFailed();
        }
      } else {
        showToast("已更新翻译偏好设置");
      }
    },
    [handleRetryAllFailed, showToast]
  );

  const handleClearByokKey = useCallback(() => {
    const cleared: CustomClientSettings = {
      ...clientSettingsRef.current,
      apiKey: "",
      rememberInBrowser: false,
    };
    clientSettingsRef.current = cleared;
    setClientSettings(cleared);
    try {
      window.localStorage.removeItem(STORAGE_KEY_SETTINGS);
    } catch {
      // ignore
    }
    showToast("已清除浏览器中的自定义密钥");
  }, [showToast]);

  const persistGlossary = useCallback((next: GlossaryEntry[]) => {
    glossaryRef.current = next;
    setGlossaryEntries(next);
    try {
      window.localStorage.setItem(STORAGE_KEY_GLOSSARY, JSON.stringify(next));
    } catch {
      // ignore
    }
  }, []);

  const handleAddGlossaryEntry = useCallback(
    (en: string, zh: string) => {
      const exists = glossaryRef.current.some(
        (g) => g.en.toLowerCase() === en.toLowerCase()
      );
      const updated = exists
        ? glossaryRef.current.map((g) =>
            g.en.toLowerCase() === en.toLowerCase()
              ? { ...g, zh, enabled: true }
              : g
          )
        : [
            ...glossaryRef.current,
            {
              id: `gl-${Date.now().toString(36)}-${glossaryRef.current.length + 1}`,
              en,
              zh,
              enabled: true,
            },
          ];
      persistGlossary(updated);
      showToast(`已锁定术语：${en} → ${zh}`);
    },
    [persistGlossary, showToast]
  );

  const handleToggleGlossaryEntry = useCallback(
    (id: string) => {
      const updated = glossaryRef.current.map((g) =>
        g.id === id ? { ...g, enabled: !g.enabled } : g
      );
      persistGlossary(updated);
    },
    [persistGlossary]
  );

  const handleRemoveGlossaryEntry = useCallback(
    (id: string) => {
      const updated = glossaryRef.current.filter((g) => g.id !== id);
      persistGlossary(updated);
    },
    [persistGlossary]
  );

  const handleLoadSampleGlossary = useCallback(() => {
    let next = [...glossaryRef.current];
    for (const item of SAMPLE_GLOSSARY_TERMS) {
      if (!next.some((g) => g.en.toLowerCase() === item.en.toLowerCase())) {
        next = [
          ...next,
          {
            id: `gl-sample-${next.length + 1}`,
            en: item.en,
            zh: item.zh,
            enabled: true,
          },
        ];
      }
    }
    persistGlossary(next);
    showToast("已载入 4 条科研示例术语");
  }, [persistGlossary, showToast]);

  // --- V2 Structural Sentence-Pair Editing ---

  const handleInsertPairAfter = useCallback(
    (pairId: string) => {
      const newPairId = `custom-pair-${Date.now().toString(36)}-${pairUidCounterRef.current++}`;
      dispatch({ type: "INSERT_PAIR_AFTER", pairId, newPairId });
      showToast("已在下方插入新句对");
      requestAnimationFrame(() => {
        const el = document.getElementById(
          `input-${newPairId}-en`
        ) as HTMLTextAreaElement | null;
        el?.focus();
      });
    },
    [dispatch, showToast]
  );

  const handleMergeWithNext = useCallback(
    (pairId: string) => {
      clearPairDebounce(pairId);
      dispatch({ type: "MERGE_PAIR_WITH_NEXT", pairId });
      showToast("已合并相邻两句对");
    },
    [clearPairDebounce, dispatch, showToast]
  );

  const handleDeletePair = useCallback(
    (pairId: string) => {
      clearPairDebounce(pairId);
      dispatch({ type: "DELETE_PAIR", pairId });
      showToast("已删除空句对");
    },
    [clearPairDebounce, dispatch, showToast]
  );

  // --- File Upload & Drag-and-Drop ---

  const processFileObject = useCallback(
    async (file: File) => {
      setImportError(null);
      try {
        const buffer = await file.arrayBuffer();
        const doc = await parseUploadedFile(file.name, new Uint8Array(buffer));
        setIsPasteOpen(false);
        loadImportedDocument(doc);
        showToast(`已导入《${doc.title}》`);
      } catch (err) {
        if (err instanceof DocParseError) {
          setImportError(err.message);
        } else {
          setImportError(
            "读取文件失败，请确认文件格式为英文 .docx 或 UTF-8 .txt。"
          );
        }
      }
    },
    [loadImportedDocument, showToast]
  );

  const handleFileChange = async (e: React.ChangeEvent<HTMLInputElement>) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    await processFileObject(file);
  };

  const handleDragEnter = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current += 1;
    setIsDraggingFile(true);
  };

  const handleDragOver = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
  };

  const handleDragLeave = (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = Math.max(0, dragDepthRef.current - 1);
    if (dragDepthRef.current === 0) {
      setIsDraggingFile(false);
    }
  };

  const handleDrop = async (e: React.DragEvent<HTMLDivElement>) => {
    if (!e.dataTransfer.types.includes("Files")) return;
    e.preventDefault();
    dragDepthRef.current = 0;
    setIsDraggingFile(false);
    const file = e.dataTransfer.files?.[0];
    if (file) {
      await processFileObject(file);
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

      if (latestPair.pendingDirection === directionForEditedLanguage(lang)) {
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
      const cfg = clientSettingsRef.current;

      try {
        const res = await fetch("/api/rewrite", {
          method: "POST",
          headers: buildRequestAuthHeaders(),
          body: JSON.stringify({
            text: sourceText,
            lang,
            style,
            context: combinedContext || undefined,
            glossary: getActiveGlossaryPairs(),
            domainPreset: cfg.domainPreset,
            customInstruction: cfg.customInstruction || undefined,
          }),
        });

        if (!res.ok) {
          let payload: ApiErrorPayload = {
            error: "获取改写建议失败，请重试。",
          };
          try {
            payload = (await res.json()) as ApiErrorPayload;
          } catch {
            // ignore
          }
          if (payload.code === "MISSING_API_KEY" || res.status === 503) {
            if (!clientSettingsRef.current.apiKey.trim()) {
              setServerApiStatus("missing");
            }
            setIsConfigBannerCollapsed(false);
            setMissingKeyAlert(
              payload.error ||
                "未检测到可用密钥，可点击右上角「客定 API」填入你的免费 Gemini API Key。"
            );
            dispatch({
              type: "FAIL_REWRITE",
              requestId: reqId,
              status: "missing_key",
              errorMessage:
                payload.error ||
                "未配置密钥，请点击右上角「客定 API」配置后重试。",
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
        if (!clientSettingsRef.current.apiKey.trim()) {
          setServerApiStatus("configured");
        }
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
    [buildRequestAuthHeaders, dispatch, getActiveGlossaryPairs]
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

    const updatedPair = findPairInDocument(nextState.document, proposal.pairId);
    if (!updatedPair) return;

    const dir = directionForEditedLanguage(proposal.lang);
    const sourceRevision =
      proposal.lang === "en" ? updatedPair.enRevision : updatedPair.zhRevision;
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
          headers: buildRequestAuthHeaders(),
          body: JSON.stringify({ items: chunk }),
        });

        if (!res.ok) {
          let payload: ApiErrorPayload = {
            error: "错字检查请求失败，请重试。",
          };
          try {
            payload = (await res.json()) as ApiErrorPayload;
          } catch {
            // ignore
          }
          if (payload.code === "MISSING_API_KEY" || res.status === 503) {
            if (!clientSettingsRef.current.apiKey.trim()) {
              setServerApiStatus("missing");
            }
            setIsConfigBannerCollapsed(false);
            const msg =
              payload.error ||
              "未检测到可用密钥，可点击右上角「客定 API」填入你的免费 Gemini API Key。";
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

      if (!clientSettingsRef.current.apiKey.trim()) {
        setServerApiStatus("configured");
      }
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
  }, [buildRequestAuthHeaders, dispatch]);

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

  // --- Copy & Export Handlers (.docx, .md, .txt, Clipboard) ---

  const copyTextToClipboard = useCallback(
    async (content: string, successLabel: string) => {
      setIsExportMenuOpen(false);
      if (!content.trim()) {
        showToast("当前没有可复制的文本内容");
        return;
      }
      try {
        await navigator.clipboard.writeText(content);
        showToast(successLabel);
      } catch {
        showToast("浏览器未授予剪贴板权限，请改用下载导出");
      }
    },
    [showToast]
  );

  const handleCopySingleSentence = useCallback(
    (text: string, lang: Language) => {
      void copyTextToClipboard(
        text,
        lang === "en" ? "已复制该句英文" : "已复制该句中文"
      );
    },
    [copyTextToClipboard]
  );

  const triggerBlobDownload = useCallback((blob: Blob, filename: string) => {
    const url = URL.createObjectURL(blob);
    const link = document.createElement("a");
    link.href = url;
    link.download = filename;
    document.body.appendChild(link);
    link.click();
    link.remove();
    URL.revokeObjectURL(url);
  }, []);

  const handleDownloadTextFile = useCallback(
    (format: "md" | "txt") => {
      setIsExportMenuOpen(false);
      const content = formatBilingualText(
        stateRef.current.document,
        format === "md"
      );
      const safeTitle =
        stateRef.current.document.title
          .replace(/[\\/:*?"<>|]+/g, "-")
          .trim() || "transide-bilingual";
      const blob = new Blob([content], {
        type: "text/plain;charset=utf-8",
      });
      const filename = `${safeTitle}-双语对照.${format}`;
      triggerBlobDownload(blob, filename);
      showToast(`已下载 ${filename}`);
    },
    [showToast, triggerBlobDownload]
  );

  const handleDownloadDocxFile = useCallback(
    async (mode: "bilingual" | "zh-only") => {
      setIsExportMenuOpen(false);
      const safeTitle =
        stateRef.current.document.title
          .replace(/[\\/:*?"<>|]+/g, "-")
          .trim() || "transide";
      try {
        const bytes =
          mode === "bilingual"
            ? await buildBilingualDocxBytes(stateRef.current.document)
            : await buildChineseDocxBytes(stateRef.current.document);
        const blob = new Blob([bytes as unknown as BlobPart], {
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        });
        const suffix = mode === "bilingual" ? "双语对照" : "纯中文译文";
        const filename = `${safeTitle}-${suffix}.docx`;
        triggerBlobDownload(blob, filename);
        showToast(`已导出 Word 文档：${filename}`);
      } catch {
        showToast("生成 .docx 文件失败，请稍后重试");
      }
    },
    [showToast, triggerBlobDownload]
  );

  // Pre-group typo issues by `${pairId}:${lang}`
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

  const docStats = useMemo(
    () => computeDocumentStats(state.document),
    [state.document]
  );

  const openTypoCount = useMemo(
    () => state.typoIssues.filter((i) => i.status === "open").length,
    [state.typoIssues]
  );

  const activeGlossaryCount = useMemo(
    () => glossaryEntries.filter((g) => g.enabled).length,
    [glossaryEntries]
  );

  const pastePreviewStats = useMemo(() => {
    const trimmed = pasteText.trim();
    if (!trimmed) return null;
    const paragraphs = trimmed
      .split(/\r?\n+/)
      .filter((line) => line.trim().length > 0).length;
    const words = trimmed.split(/\s+/).length;
    return { paragraphs, words };
  }, [pasteText]);

  // Precompute global sentence indices & search/filter visibility across blocks
  const blockWithIndices = useMemo(() => {
    const normalizedQuery = searchQuery.trim().toLowerCase();
    const result: Array<{
      block: ExtendedBilingualDocument["blocks"][number];
      items: Array<{
        pair: ExtendedBilingualDocument["blocks"][number]["pairs"][number];
        index: number;
        hasNextInBlock: boolean;
        isSearchHidden: boolean;
      }>;
    }> = [];
    let nextIndex = 1;
    let visibleCount = 0;

    for (const block of state.document.blocks) {
      const items = [];
      for (let i = 0; i < block.pairs.length; i++) {
        const pair = block.pairs[i];
        const matchesSearch =
          !normalizedQuery ||
          pair.en.toLowerCase().includes(normalizedQuery) ||
          pair.zh.toLowerCase().includes(normalizedQuery);

        const hasOpenTypo =
          (typoIssuesByCell.get(`${pair.id}:en`)?.length ?? 0) > 0 ||
          (typoIssuesByCell.get(`${pair.id}:zh`)?.length ?? 0) > 0;
        const hasIssueStatus =
          pair.status === "conflict" ||
          pair.status === "error" ||
          pair.status === "missing_key" ||
          hasOpenTypo;

        const matchesFilter = !onlyIssuesFilter || hasIssueStatus;
        const hidden = !(matchesSearch && matchesFilter);
        if (!hidden) visibleCount += 1;

        items.push({
          pair,
          index: nextIndex,
          hasNextInBlock: i + 1 < block.pairs.length,
          isSearchHidden: hidden,
        });
        nextIndex += 1;
      }
      result.push({ block, items });
    }
    return { blocks: result, visibleCount };
  }, [
    onlyIssuesFilter,
    searchQuery,
    state.document.blocks,
    typoIssuesByCell,
  ]);

  const showMissingKeyBanner =
    !hasUserByokKey &&
    serverApiStatus === "missing" &&
    !isConfigBannerCollapsed;

  return (
    <div
      className="app-shell"
      onDragEnter={handleDragEnter}
      onDragOver={handleDragOver}
      onDragLeave={handleDragLeave}
      onDrop={handleDrop}
    >
      {isDraggingFile && (
        <div className="dropzone-overlay" aria-hidden="true">
          <div className="dropzone-card">
            <svg
              width="32"
              height="32"
              viewBox="0 0 24 24"
              fill="none"
              stroke="currentColor"
              strokeWidth="1.7"
              strokeLinecap="round"
              strokeLinejoin="round"
              style={{ color: "var(--accent-primary)", margin: "0 auto" }}
            >
              <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
              <polyline points="17 8 12 3 7 8" />
              <line x1="12" y1="3" x2="12" y2="15" />
            </svg>
            <p className="dropzone-title">松开鼠标导入文稿</p>
            <p className="dropzone-desc">
              支持英文 .docx（保留标题与段落层级）及 UTF-8 .txt
            </p>
          </div>
        </div>
      )}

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
              逐句对齐 · 双栏直接编辑 · 客定 API 与术语库
            </span>
          </div>

          <div className="entry-actions">
            <button
              type="button"
              id="api-settings-btn"
              data-testid="api-settings-btn"
              className="btn"
              title="配置你自己的 Gemini API 密钥、模型与领域文风（BYOK）"
              onClick={() => setIsSettingsModalOpen(true)}
            >
              <span
                className={`status-dot ${
                  effectiveApiReady ? "status-dot-ready" : "status-dot-demo"
                }`}
                aria-hidden="true"
              />
              <span>
                {hasUserByokKey ? "客定 API (已启用)" : "客定 API"}
              </span>
            </button>

            <button
              type="button"
              id="glossary-btn"
              data-testid="glossary-btn"
              className="btn"
              aria-expanded={isGlossaryOpen}
              onClick={() => setIsGlossaryOpen((prev) => !prev)}
            >
              <span>
                {activeGlossaryCount > 0
                  ? `术语表 (${activeGlossaryCount})`
                  : "术语表"}
              </span>
            </button>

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
              title="支持英文 .docx 与 UTF-8 .txt，也可直接拖拽文件到页面"
              onClick={() => fileInputRef.current?.click()}
            >
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M21 15v4a2 2 0 0 1-2 2H5a2 2 0 0 1-2-2v-4" />
                <polyline points="17 8 12 3 7 8" />
                <line x1="12" y1="3" x2="12" y2="15" />
              </svg>
              <span>上传文件</span>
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
              <svg
                width="15"
                height="15"
                viewBox="0 0 24 24"
                fill="none"
                stroke="currentColor"
                strokeWidth="1.8"
                strokeLinecap="round"
                strokeLinejoin="round"
                aria-hidden="true"
              >
                <path d="M16 4h2a2 2 0 0 1 2 2v14a2 2 0 0 1-2 2H6a2 2 0 0 1-2-2V6a2 2 0 0 1 2-2h2" />
                <rect x="8" y="2" width="8" height="4" rx="1" ry="1" />
              </svg>
              <span>粘贴英文</span>
            </button>
          </div>
        </div>
      </header>

      <GlossaryDrawer
        isOpen={isGlossaryOpen}
        entries={glossaryEntries}
        onAddEntry={handleAddGlossaryEntry}
        onToggleEntry={handleToggleGlossaryEntry}
        onRemoveEntry={handleRemoveGlossaryEntry}
        onLoadSampleTerms={handleLoadSampleGlossary}
        onClose={() => setIsGlossaryOpen(false)}
      />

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
                保留换行段落分组，自动处理 Dr.、e.g.、3.14 等缩写与小数分句（支持
                Ctrl/⌘ + Enter 快捷导入）
              </span>
            </div>
            <textarea
              id="paste-english-input"
              data-testid="paste-english-input"
              className="paste-textarea"
              placeholder="在此粘贴一段或多段英文内容，点击“开始对照翻译”立即进入双栏编辑…"
              value={pasteText}
              onChange={(e) => setPasteText(e.target.value)}
              onKeyDown={(e) => {
                if ((e.metaKey || e.ctrlKey) && e.key === "Enter") {
                  if (pasteText.trim()) {
                    e.preventDefault();
                    handleStartPasteTranslate();
                  }
                }
              }}
            />
            <div className="paste-drawer-footer">
              <div className="paste-drawer-meta">
                <button
                  type="button"
                  id="fill-demo-paste-btn"
                  data-testid="fill-demo-paste-btn"
                  className="btn btn-ghost btn-xs"
                  onClick={() => setPasteText(QUICK_DEMO_PASTE_TEXT)}
                >
                  填入示例短文
                </button>
                {pastePreviewStats && (
                  <span>
                    已识别 {pastePreviewStats.paragraphs} 段 · 约{" "}
                    {pastePreviewStats.words} 词
                  </span>
                )}
              </div>
              <div className="paste-drawer-btns">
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
          </div>
        </section>
      )}

      <div className="banners-stack">
        {showMissingKeyBanner && (
          <div
            className="notice-banner notice-banner-amber"
            role="status"
            data-testid="api-config-banner"
          >
            <div style={{ flex: 1 }}>
              <div>
                <strong>当前处于示例体验模式（尚未配置密钥）：</strong>
                {missingKeyAlert ? (
                  <span> {missingKeyAlert} </span>
                ) : (
                  <span>
                    你可直接体验双栏排版、句对高亮、结构调整与导出功能；若需开启实时
                    Gemini 双向翻译、改写与错字检查，点击右上角{" "}
                    <strong>「客定 API」</strong>{" "}
                    即可填入你自己的免费密钥（也支持服务端配置{" "}
                    <code>GEMINI_API_KEY</code>）。
                  </span>
                )}
              </div>

              {showSetupSteps && (
                <div className="setup-steps-box">
                  <div className="setup-step-card">
                    <strong>方式 A：访客自带密钥 (BYOK)</strong>
                    <div>
                      点击右上角「客定 API」，粘贴你在 Google AI Studio
                      免费申请的 Key（默认仅保存在当前页面内存，关闭即销毁）。
                    </div>
                  </div>
                  <div className="setup-step-card">
                    <strong>方式 B：Vercel 环境变量</strong>
                    <div>
                      若为私有部署，可在 Vercel 项目 Settings → Environment
                      Variables 添加 <code>GEMINI_API_KEY</code> 后 Redeploy。
                    </div>
                  </div>
                  <div className="setup-step-card">
                    <strong>方式 C：本地 .env.local</strong>
                    <div>
                      本地开发复制 <code>.env.example</code> 为{" "}
                      <code>.env.local</code> 并填入 <code>GEMINI_API_KEY</code>
                      。
                    </div>
                  </div>
                </div>
              )}
            </div>

            <div className="notice-actions">
              <button
                type="button"
                className="btn btn-xs"
                onClick={() => setIsSettingsModalOpen(true)}
              >
                填入我的 API
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setShowSetupSteps((prev) => !prev)}
              >
                {showSetupSteps ? "收起说明" : "说明"}
              </button>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                aria-label="收起密钥提示"
                onClick={() => setIsConfigBannerCollapsed(true)}
              >
                ✕
              </button>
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
            {state.document.isSample ? (
              <span className="sample-tag" data-testid="sample-doc-badge">
                双语示例文档
              </span>
            ) : (
              <button
                type="button"
                id="restore-sample-btn"
                data-testid="restore-sample-btn"
                className="btn btn-ghost btn-xs"
                onClick={handleRestoreSample}
              >
                恢复示例
              </button>
            )}

            <button
              type="button"
              className="api-status-pill api-status-pill-clickable"
              title={`当前模型：${effectiveModelName} · 文风：${DOMAIN_PRESET_LABELS[clientSettings.domainPreset]}（点击修改客定设置）`}
              onClick={() => setIsSettingsModalOpen(true)}
            >
              <span
                className={`status-dot ${
                  effectiveApiReady ? "status-dot-ready" : "status-dot-demo"
                }`}
                aria-hidden="true"
              />
              <span>
                {hasUserByokKey
                  ? `客定密钥 · ${DOMAIN_PRESET_LABELS[clientSettings.domainPreset]}`
                  : effectiveApiReady
                    ? `Gemini 就绪 · ${DOMAIN_PRESET_LABELS[clientSettings.domainPreset]}`
                    : "示例模式 · 点击配 API"}
              </span>
            </button>

            <span className="selection-indicator">
              共 {docStats.pairCount} 句对
            </span>

            {docStats.failedOrMissingCount > 0 && (
              <button
                type="button"
                id="retry-all-btn"
                data-testid="retry-all-btn"
                className="btn btn-xs"
                onClick={() => void handleRetryAllFailed()}
              >
                全部重试 ({docStats.failedOrMissingCount})
              </button>
            )}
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

            <div className="menu-anchor" ref={rewriteMenuRef}>
              <button
                type="button"
                id="rewrite-menu-btn"
                data-testid="rewrite-menu-btn"
                className="btn btn-sm"
                aria-haspopup="menu"
                aria-expanded={isRewriteMenuOpen}
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  setIsExportMenuOpen(false);
                  if (!selectedTarget) {
                    setToolbarHint(
                      "请先点击左侧英文或右侧中文中的任意一句，再选择“改写”。"
                    );
                    return;
                  }
                  setIsRewriteMenuOpen((prev) => !prev);
                }}
              >
                <span>改写 ▾</span>
              </button>

              {isRewriteMenuOpen && selectedTarget && (
                <div
                  className="dropdown-panel dropdown-panel-left"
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
                      className="dropdown-item-btn"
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
                      <span className="dropdown-item-desc">{desc}</span>
                    </button>
                  ))}
                </div>
              )}
            </div>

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

            <button
              type="button"
              id="toggle-search-btn"
              data-testid="toggle-search-btn"
              className="btn btn-sm"
              aria-expanded={isSearchOpen}
              onClick={() => {
                setIsSearchOpen((prev) => {
                  if (prev) {
                    setSearchQuery("");
                    setOnlyIssuesFilter(false);
                  }
                  return !prev;
                });
              }}
            >
              搜索
            </button>

            <span className="toolbar-divider" aria-hidden="true" />

            <div
              className="view-segmented"
              role="group"
              aria-label="排版视图切换"
            >
              <button
                type="button"
                className="view-seg-btn"
                data-active={layoutMode === "side-by-side" ? "true" : "false"}
                onClick={() => setLayoutMode("side-by-side")}
              >
                双栏
              </button>
              <button
                type="button"
                className="view-seg-btn"
                data-active={layoutMode === "stacked" ? "true" : "false"}
                onClick={() => setLayoutMode("stacked")}
              >
                上下
              </button>
            </div>

            <div className="menu-anchor" ref={exportMenuRef}>
              <button
                type="button"
                id="export-menu-btn"
                data-testid="export-menu-btn"
                className="btn btn-sm"
                aria-haspopup="menu"
                aria-expanded={isExportMenuOpen}
                onClick={() => {
                  setIsRewriteMenuOpen(false);
                  setIsExportMenuOpen((prev) => !prev);
                }}
              >
                <span>导出 ▾</span>
              </button>

              {isExportMenuOpen && (
                <div
                  className="dropdown-panel"
                  role="menu"
                  data-testid="export-dropdown"
                >
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-download-bilingual-docx"
                    className="dropdown-item-btn"
                    onClick={() => void handleDownloadDocxFile("bilingual")}
                  >
                    <span>下载双语 .docx</span>
                    <span className="dropdown-item-desc">Word 双栏表</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-download-zh-docx"
                    className="dropdown-item-btn"
                    onClick={() => void handleDownloadDocxFile("zh-only")}
                  >
                    <span>下载中文 .docx</span>
                    <span className="dropdown-item-desc">Word 纯译文</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-copy-zh"
                    className="dropdown-item-btn"
                    onClick={() =>
                      void copyTextToClipboard(
                        formatChineseOnly(state.document, false),
                        "已复制全部中文译文"
                      )
                    }
                  >
                    <span>复制中文译文</span>
                    <span className="dropdown-item-desc">剪贴板</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-copy-bilingual"
                    className="dropdown-item-btn"
                    onClick={() =>
                      void copyTextToClipboard(
                        formatBilingualText(state.document, false),
                        "已复制英中对照全文"
                      )
                    }
                  >
                    <span>复制英中对照</span>
                    <span className="dropdown-item-desc">剪贴板</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-download-md"
                    className="dropdown-item-btn"
                    onClick={() => handleDownloadTextFile("md")}
                  >
                    <span>下载双语 .md</span>
                    <span className="dropdown-item-desc">Markdown</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-download-txt"
                    className="dropdown-item-btn"
                    onClick={() => handleDownloadTextFile("txt")}
                  >
                    <span>下载双语 .txt</span>
                    <span className="dropdown-item-desc">UTF-8</span>
                  </button>
                </div>
              )}
            </div>
          </div>
        </nav>

        {isSearchOpen && (
          <div className="search-filter-strip" data-testid="search-filter-strip">
            <div className="search-input-wrap">
              <input
                id="search-pairs-input"
                data-testid="search-pairs-input"
                type="search"
                className="search-input-compact"
                placeholder="输入英文或中文关键词实时筛选句对…"
                value={searchQuery}
                onChange={(e) => setSearchQuery(e.target.value)}
              />
            </div>
            <div className="filter-pills-group">
              <label
                style={{
                  display: "inline-flex",
                  alignItems: "center",
                  gap: "5px",
                  cursor: "pointer",
                }}
              >
                <input
                  type="checkbox"
                  data-testid="only-issues-checkbox"
                  checked={onlyIssuesFilter}
                  onChange={(e) => setOnlyIssuesFilter(e.target.checked)}
                  style={{ accentColor: "var(--accent-primary)" }}
                />
                <span>仅看冲突 / 失败 / 错字句</span>
              </label>
              <span>
                显示 {blockWithIndices.visibleCount} / {docStats.pairCount} 句
              </span>
            </div>
          </div>
        )}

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
          data-layout={layoutMode}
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
            {blockWithIndices.blocks.map(({ block, items }) => (
              <section
                key={block.id}
                id={`block-${block.id}`}
                data-testid={`block-${block.id}`}
                data-block-type={block.type}
                className="paragraph-block"
              >
                {items.map(
                  ({ pair, index, hasNextInBlock, isSearchHidden }) => {
                    const isHovered = state.hoveredPairId === pair.id;
                    const isActive =
                      editingCell?.pairId === pair.id ||
                      state.rewriteProposal?.pairId === pair.id ||
                      (openTypoId !== null &&
                        state.typoIssues.some(
                          (i) => i.id === openTypoId && i.pairId === pair.id
                        ));

                    const focusedLang =
                      editingCell?.pairId === pair.id ? editingCell.lang : null;

                    const rowRewriteProposal =
                      state.rewriteProposal?.pairId === pair.id
                        ? state.rewriteProposal
                        : null;

                    return (
                      <SentencePairRow
                        key={pair.id}
                        pair={pair}
                        sentenceIndex={index}
                        hasNextInBlock={hasNextInBlock}
                        canDeletePair={docStats.pairCount > 1}
                        isSearchHidden={isSearchHidden}
                        isHovered={isHovered}
                        isActive={isActive}
                        focusedLang={focusedLang}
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
                        onCopySentence={handleCopySingleSentence}
                        onInsertPairAfter={handleInsertPairAfter}
                        onMergeWithNext={handleMergeWithNext}
                        onDeletePair={handleDeletePair}
                      />
                    );
                  }
                )}
              </section>
            ))}
          </div>

          <footer className="manuscript-footer" data-testid="manuscript-footer">
            <div className="footer-stats">
              <span>英文 {docStats.enWordCount} 词</span>
              <span>·</span>
              <span>中文 {docStats.zhCharCount} 字</span>
              <span>·</span>
              <span>对齐句对 {docStats.pairCount} 组</span>
              {activeGlossaryCount > 0 && (
                <>
                  <span>·</span>
                  <span>锁定术语 {activeGlossaryCount} 条</span>
                </>
              )}
            </div>
            <div className="footer-tips">
              <span>支持拖拽 .docx / .txt 到页面任意位置导入</span>
              <span>·</span>
              <span>
                按 <kbd className="kbd-tag">Tab</kbd> 顺序切换句对
              </span>
            </div>
          </footer>
        </article>
      </main>

      <ApiSettingsModal
        key={isSettingsModalOpen ? "open" : "closed"}
        isOpen={isSettingsModalOpen}
        initialSettings={clientSettings}
        serverHasDefaultKey={serverApiStatus === "configured"}
        onClose={() => setIsSettingsModalOpen(false)}
        onSave={handleSaveClientSettings}
        onClearKey={handleClearByokKey}
      />

      {toastMessage && (
        <div
          className="toast-pill"
          role="status"
          aria-live="polite"
          data-testid="toast-pill"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
