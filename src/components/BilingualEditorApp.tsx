"use client";

import React, { useCallback, useEffect, useMemo, useRef, useState } from "react";
import {
  createBlankDocument,
  DocParseError,
  MAX_UPLOAD_FILE_BYTES,
  parseBilingualInputText,
  parseUploadedFile,
} from "@/lib/docParser";
import {
  buildBilingualDocxBytes,
  buildChineseDocxBytes,
  buildEnglishDocxBytes,
} from "@/lib/docxBuilder";
import {
  clearDraftFromLocalStorage,
  loadDraftFromLocalStorage,
  saveDraftToLocalStorage,
  shouldPersistDraftDocument,
} from "@/lib/draftStorage";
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
  formatEnglishOnly,
} from "@/lib/exportFormatter";
import {
  detectPairGlossaryMismatches,
  formatGlossaryAsTsv,
  type GlossaryMismatch,
} from "@/lib/glossaryMatcher";
import { createSampleDocument } from "@/lib/sampleDocument";
import {
  computeSafeSentenceSplit,
  detectDominantLanguage,
} from "@/lib/sentenceSplitter";
import {
  LLM_VENDOR_PRESETS,
  REWRITE_STYLE_LABELS,
  type ActiveSelection,
  type ApiErrorPayload,
  type BilingualDocument,
  type CustomClientSettings,
  type GlossaryEntry,
  type GlossaryTermPair,
  type Language,
  type LlmVendorPreset,
  type RewriteStyle,
  type TranslationDirection,
  type TypoIssue,
} from "@/lib/types";
import { ApiSettingsModal } from "./ApiSettingsModal";
import { GlossaryDrawer } from "./GlossaryDrawer";
import type { CellSubmenuKind } from "./SentenceCell";
import { SentencePairRow } from "./SentencePairRow";

const DEBOUNCE_DELAY_MS = 700;
const BATCH_CONCURRENCY = 2;
const TYPO_BATCH_SIZE_GEMINI = 15;
const TYPO_BATCH_SIZE_OPENAI = 8;
const DRAFT_SAVE_DEBOUNCE_MS = 1000;
const DRAFT_SAVE_MAX_WAIT_MS = 5000;

const STORAGE_KEY_SETTINGS = "transide_byok_settings_v2";
const STORAGE_KEY_GLOSSARY = "transide_glossary_v2";

const DEFAULT_CLIENT_SETTINGS: CustomClientSettings = {
  provider: "gemini",
  vendorPreset: "gemini",
  apiKey: "",
  model: "gemini-2.5-flash",
  baseUrl: "",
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

const QUICK_DEMO_ZH_PASTE_TEXT = `# 低温传感标定纪要
林博士在点火后 3.14 秒核查了采集日志（例如热电偶与光学探针的温漂曲线）。各项通道均保持稳定收敛。

每一组数据都值得反复核验。双语逐句对齐能在定稿前消除细微歧义。`;

export interface BilingualEditorAppProps {
  initialApiConfigured?: boolean;
  modelName?: string;
}

interface PairContextInfo {
  contextBefore?: string;
  contextAfter?: string;
  isHeading: boolean;
}

interface ToastPayload {
  message: string;
  actionLabel?: string;
  onAction?: () => void;
  durationMs: number;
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

function countDocumentQueueProgress(doc: ExtendedBilingualDocument): {
  total: number;
  queued: number;
  completed: number;
} {
  let total = 0;
  let queued = 0;
  for (const block of doc.blocks) {
    for (const pair of block.pairs) {
      total += 1;
      if (pair.status === "queued") {
        queued += 1;
      }
    }
  }
  return {
    total,
    queued,
    completed: Math.max(0, total - queued),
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
  const serverApiStatusRef = useRef(serverApiStatus);
  useEffect(() => {
    serverApiStatusRef.current = serverApiStatus;
  }, [serverApiStatus]);

  const [, setServerModelName] = useState<string>(initialModelName);

  // Custom Multi-Provider BYOK & Domain Preferences
  const [clientSettings, setClientSettings] = useState<CustomClientSettings>(
    DEFAULT_CLIENT_SETTINGS
  );
  const clientSettingsRef = useRef<CustomClientSettings>(clientSettings);

  const [isSettingsModalOpen, setIsSettingsModalOpen] =
    useState<boolean>(false);

  // Terminology Glossary & Ignored Mismatches per pair
  const [glossaryEntries, setGlossaryEntries] = useState<GlossaryEntry[]>([]);
  const glossaryRef = useRef<GlossaryEntry[]>(glossaryEntries);
  const [isGlossaryOpen, setIsGlossaryOpen] = useState<boolean>(false);
  const [ignoredGlossaryByPair, setIgnoredGlossaryByPair] = useState<
    Record<string, string[]>
  >({});

  // Search & Filter
  const [isSearchOpen, setIsSearchOpen] = useState<boolean>(false);
  const [searchQuery, setSearchQuery] = useState<string>("");
  const [onlyIssuesFilter, setOnlyIssuesFilter] = useState<boolean>(false);

  // Inline Document Title Rename
  const [isEditingTitle, setIsEditingTitle] = useState<boolean>(false);
  const [titleDraft, setTitleDraft] = useState<string>("");
  const titleInputRef = useRef<HTMLInputElement | null>(null);

  // Draft Auto-Save Indicator
  const [hasAutoSavedDraft, setHasAutoSavedDraft] = useState<boolean>(false);
  const draftHydratedRef = useRef<boolean>(false);
  const draftDebounceTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const draftMaxWaitTimerRef = useRef<ReturnType<typeof setTimeout> | null>(
    null
  );
  const quotaWarnedRef = useRef<boolean>(false);

  const hasUserByokKey = clientSettings.apiKey.trim().length > 0;
  const effectiveApiReady =
    clientSettings.provider === "openai-compatible"
      ? hasUserByokKey
      : hasUserByokKey || serverApiStatus === "configured";

  const [isConfigBannerCollapsed, setIsConfigBannerCollapsed] =
    useState<boolean>(false);
  const [showSetupSteps, setShowSetupSteps] = useState<boolean>(false);

  const [missingKeyAlert, setMissingKeyAlert] = useState<string | null>(null);
  const [importError, setImportError] = useState<string | null>(null);
  const [toolbarHint, setToolbarHint] = useState<string | null>(null);
  const [toast, setToast] = useState<ToastPayload | null>(null);

  const [isPasteOpen, setIsPasteOpen] = useState<boolean>(false);
  const [pasteText, setPasteText] = useState<string>("");
  const [manualPasteLang, setManualPasteLang] = useState<Language | null>(null);
  const [isDraggingFile, setIsDraggingFile] = useState<boolean>(false);
  const [layoutMode, setLayoutMode] = useState<"side-by-side" | "stacked">(
    "side-by-side"
  );

  const [editingCell, setEditingCell] = useState<ActiveSelection | null>(null);
  const [selectedTarget, setSelectedTarget] = useState<ActiveSelection | null>(
    null
  );

  // Global dropdown mutex across toolbar menus & inline cell submenus
  const [isRewriteMenuOpen, setIsRewriteMenuOpen] = useState<boolean>(false);
  const [isExportMenuOpen, setIsExportMenuOpen] = useState<boolean>(false);
  const [activeCellSubmenuKey, setActiveCellSubmenuKey] = useState<
    string | null
  >(null);
  const [openTypoId, setOpenTypoId] = useState<string | null>(null);

  const [batchProgress, setBatchProgress] = useState<{
    running: boolean;
    paused: boolean;
    completed: number;
    total: number;
  }>({ running: false, paused: false, completed: 0, total: 0 });

  const fileInputRef = useRef<HTMLInputElement | null>(null);
  const rewriteMenuRef = useRef<HTMLDivElement | null>(null);
  const exportMenuRef = useRef<HTMLDivElement | null>(null);
  const dragDepthRef = useRef<number>(0);
  const toastTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const toastHoveredRef = useRef<boolean>(false);
  const requestCounterRef = useRef<number>(100);
  const pairUidCounterRef = useRef<number>(1);
  const batchGenerationRef = useRef<number>(0);
  const batchPausedRef = useRef<boolean>(false);
  const batchRunnerActiveRef = useRef<boolean>(false);
  const typoCheckGenRef = useRef<number>(0);
  const debounceTimersRef = useRef<Map<string, ReturnType<typeof setTimeout>>>(
    new Map()
  );

  const closeAllDropdowns = useCallback(() => {
    setIsRewriteMenuOpen(false);
    setIsExportMenuOpen(false);
    setActiveCellSubmenuKey(null);
  }, []);

  const handleToggleCellSubmenu = useCallback(
    (pairId: string, lang: Language, submenu: CellSubmenuKind | null) => {
      setIsRewriteMenuOpen(false);
      setIsExportMenuOpen(false);
      if (submenu === null) {
        setActiveCellSubmenuKey((prev) =>
          prev && prev.startsWith(`${pairId}:${lang}:`) ? null : prev
        );
      } else {
        setActiveCellSubmenuKey(`${pairId}:${lang}:${submenu}`);
      }
    },
    []
  );

  const dismissToast = useCallback(() => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
      toastTimerRef.current = null;
    }
    toastHoveredRef.current = false;
    setToast(null);
  }, []);

  const scheduleToastDismiss = useCallback((ms: number) => {
    if (toastTimerRef.current) {
      clearTimeout(toastTimerRef.current);
    }
    toastTimerRef.current = setTimeout(() => {
      if (!toastHoveredRef.current) {
        setToast(null);
        toastTimerRef.current = null;
      }
    }, ms);
  }, []);

  const showToast = useCallback(
    (
      message: string,
      action?: { label: string; onAction: () => void; durationMs?: number }
    ) => {
      const durationMs = action?.durationMs ?? (action ? 5500 : 2400);
      toastHoveredRef.current = false;
      setToast({
        message,
        actionLabel: action?.label,
        onAction: action?.onAction,
        durationMs,
      });
      scheduleToastDismiss(durationMs);
    },
    [scheduleToastDismiss]
  );

  const cancelPendingDraftSaveTimers = useCallback(() => {
    if (draftDebounceTimerRef.current) {
      clearTimeout(draftDebounceTimerRef.current);
      draftDebounceTimerRef.current = null;
    }
    if (draftMaxWaitTimerRef.current) {
      clearTimeout(draftMaxWaitTimerRef.current);
      draftMaxWaitTimerRef.current = null;
    }
  }, []);

  const flushDraftSaveNow = useCallback(() => {
    cancelPendingDraftSaveTimers();
    if (!draftHydratedRef.current) return;

    const currentDoc = stateRef.current.document;
    if (!shouldPersistDraftDocument(currentDoc)) {
      clearDraftFromLocalStorage();
      setHasAutoSavedDraft(false);
      return;
    }

    const res = saveDraftToLocalStorage(currentDoc);
    if (res.saved) {
      setHasAutoSavedDraft(true);
    } else if (res.quotaExceeded && !quotaWarnedRef.current) {
      quotaWarnedRef.current = true;
      showToast("浏览器本地存储空间已满，请及时通过「导出」备份文稿");
    }
  }, [cancelPendingDraftSaveTimers, showToast]);

  // Hydrate opt-in localStorage settings, glossary, and workspace draft asynchronously after mount
  useEffect(() => {
    queueMicrotask(() => {
      try {
        const rawSettings = window.localStorage.getItem(STORAGE_KEY_SETTINGS);
        if (rawSettings) {
          const parsed = JSON.parse(
            rawSettings
          ) as Partial<CustomClientSettings>;
          if (parsed && parsed.rememberInBrowser) {
            const rawVendor = parsed.vendorPreset;
            const validVendor: LlmVendorPreset =
              rawVendor && rawVendor in LLM_VENDOR_PRESETS
                ? rawVendor
                : "gemini";
            const presetMeta = LLM_VENDOR_PRESETS[validVendor];
            const hydrated: CustomClientSettings = {
              provider:
                parsed.provider === "openai-compatible"
                  ? "openai-compatible"
                  : presetMeta.provider,
              vendorPreset: validVendor,
              apiKey: typeof parsed.apiKey === "string" ? parsed.apiKey : "",
              model:
                typeof parsed.model === "string" && parsed.model.trim()
                  ? parsed.model.trim()
                  : presetMeta.models[0].id,
              baseUrl:
                typeof parsed.baseUrl === "string"
                  ? parsed.baseUrl
                  : presetMeta.defaultBaseUrl,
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

        const savedDraft = loadDraftFromLocalStorage();
        draftHydratedRef.current = true;
        if (savedDraft) {
          const next = dispatch({
            type: "HYDRATE_DRAFT_DOCUMENT",
            document: savedDraft,
          });
          setHasAutoSavedDraft(true);
          const snap = countDocumentQueueProgress(next.document);
          if (snap.queued > 0) {
            // Always enter paused queue state on reload so draft hydration never auto-fires requests
            batchPausedRef.current = true;
            setBatchProgress({
              running: false,
              paused: true,
              completed: snap.completed,
              total: snap.total,
            });
          }
          showToast("已自动恢复上次未完成的文稿");
        }
      } catch {
        draftHydratedRef.current = true;
      }
    });
  }, [dispatch, showToast]);

  // Debounce (1000ms) + maxWait (5000ms) + pagehide workspace draft auto-save
  useEffect(() => {
    if (!draftHydratedRef.current) return;

    if (!shouldPersistDraftDocument(state.document)) {
      cancelPendingDraftSaveTimers();
      clearDraftFromLocalStorage();
      queueMicrotask(() => setHasAutoSavedDraft(false));
      return;
    }

    if (draftDebounceTimerRef.current) {
      clearTimeout(draftDebounceTimerRef.current);
    }
    draftDebounceTimerRef.current = setTimeout(() => {
      flushDraftSaveNow();
    }, DRAFT_SAVE_DEBOUNCE_MS);

    if (draftMaxWaitTimerRef.current === null) {
      draftMaxWaitTimerRef.current = setTimeout(() => {
        flushDraftSaveNow();
      }, DRAFT_SAVE_MAX_WAIT_MS);
    }
  }, [cancelPendingDraftSaveTimers, flushDraftSaveNow, state.document]);

  useEffect(() => {
    const handlePageHide = () => {
      flushDraftSaveNow();
    };
    window.addEventListener("pagehide", handlePageHide);
    return () => {
      window.removeEventListener("pagehide", handlePageHide);
    };
  }, [flushDraftSaveNow]);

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

  const buildRequestAuthHeaders = useCallback((): Record<string, string> => {
    const cfg = clientSettingsRef.current;
    const cleanAscii = (val: string) =>
      val.replace(/[\u200B-\u200D\uFEFF\u3000]/g, "").trim();
    const headers: Record<string, string> = {
      "Content-Type": "application/json",
      "x-user-llm-provider": cfg.provider,
    };
    const trimmedKey = cleanAscii(cfg.apiKey);
    const trimmedModel = cleanAscii(cfg.model);
    const trimmedUrl = cleanAscii(cfg.baseUrl);
    if (trimmedKey && /^[\x20-\x7E]*$/.test(trimmedKey)) {
      headers["x-user-api-key"] = trimmedKey;
      if (cfg.provider === "gemini") {
        headers["x-user-gemini-key"] = trimmedKey;
      }
    }
    if (trimmedModel && /^[\x20-\x7E]*$/.test(trimmedModel)) {
      headers["x-user-model"] = trimmedModel;
      if (cfg.provider === "gemini") {
        headers["x-user-gemini-model"] = trimmedModel;
      }
    }
    if (
      cfg.provider === "openai-compatible" &&
      trimmedUrl &&
      /^[\x20-\x7E]*$/.test(trimmedUrl)
    ) {
      headers["x-user-base-url"] = trimmedUrl;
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
      cancelPendingDraftSaveTimers();
      if (toastTimerRef.current) clearTimeout(toastTimerRef.current);
    };
  }, [cancelPendingDraftSaveTimers, clearAllDebounceTimers]);

  // Close dropdowns on outside click
  useEffect(() => {
    if (!isRewriteMenuOpen && !isExportMenuOpen && !activeCellSubmenuKey) {
      return;
    }
    const handleOutside = (e: MouseEvent) => {
      const target = e.target as HTMLElement | null;
      if (
        isRewriteMenuOpen &&
        rewriteMenuRef.current &&
        !rewriteMenuRef.current.contains(target)
      ) {
        setIsRewriteMenuOpen(false);
      }
      if (
        isExportMenuOpen &&
        exportMenuRef.current &&
        !exportMenuRef.current.contains(target)
      ) {
        setIsExportMenuOpen(false);
      }
      if (
        activeCellSubmenuKey &&
        target &&
        !target.closest(".cell-quick-bar")
      ) {
        setActiveCellSubmenuKey(null);
      }
    };
    document.addEventListener("mousedown", handleOutside);
    return () => document.removeEventListener("mousedown", handleOutside);
  }, [activeCellSubmenuKey, isExportMenuOpen, isRewriteMenuOpen]);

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
            if (
              clientSettingsRef.current.provider === "gemini" &&
              !clientSettingsRef.current.apiKey.trim()
            ) {
              setServerApiStatus("missing");
            }
            setIsConfigBannerCollapsed(false);
            setMissingKeyAlert(
              payload.error ||
                "未检测到可用密钥。可点击右上角「客定 API」填入你自己的 API Key。"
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
        if (
          clientSettingsRef.current.provider === "gemini" &&
          !clientSettingsRef.current.apiKey.trim()
        ) {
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

  /**
   * Deadlock-free outer-while batch queue runner:
   * Supports bidirectional `pair.activeDirection` (`en-to-zh` or `zh-to-en`),
   * mid-flight Pause -> Fast-Resume without swallowed signals, and gentle pause on missing key.
   */
  const runOrResumeBatchQueue = useCallback(
    async (expectedGeneration?: number) => {
      const generation = expectedGeneration ?? batchGenerationRef.current;
      if (batchRunnerActiveRef.current) {
        return;
      }
      batchRunnerActiveRef.current = true;

      try {
        while (
          !batchPausedRef.current &&
          batchGenerationRef.current === generation
        ) {
          const queuedItems: Array<{
            id: string;
            dir: TranslationDirection;
          }> = [];
          let totalCount = 0;

          for (const block of stateRef.current.document.blocks) {
            for (const pair of block.pairs) {
              totalCount += 1;
              if (pair.status === "queued") {
                queuedItems.push({
                  id: pair.id,
                  dir:
                    pair.activeDirection ??
                    (pair.zh.trim() && !pair.en.trim()
                      ? "zh-to-en"
                      : "en-to-zh"),
                });
              }
            }
          }

          if (queuedItems.length === 0) {
            setBatchProgress({
              running: false,
              paused: false,
              completed: totalCount,
              total: totalCount,
            });
            break;
          }

          setBatchProgress({
            running: true,
            paused: false,
            completed: totalCount - queuedItems.length,
            total: totalCount,
          });

          let nextIdx = 0;
          let hitMissingKey = false;

          const worker = async () => {
            while (
              !batchPausedRef.current &&
              !hitMissingKey &&
              batchGenerationRef.current === generation
            ) {
              const currentIdx = nextIdx++;
              if (currentIdx >= queuedItems.length) break;
              const item = queuedItems[currentIdx];

              const livePair = findPairInDocument(
                stateRef.current.document,
                item.id
              );
              if (!livePair || livePair.status !== "queued") {
                continue;
              }

              const outcome = await triggerPairTranslation(
                item.id,
                livePair.activeDirection ?? item.dir,
                false
              );

              if (batchGenerationRef.current !== generation) return;

              if (outcome.missingKey) {
                hitMissingKey = true;
                batchPausedRef.current = true;
                return;
              }

              const snap = countDocumentQueueProgress(
                stateRef.current.document
              );
              if (batchGenerationRef.current === generation) {
                setBatchProgress({
                  running: !batchPausedRef.current && snap.queued > 0,
                  paused: batchPausedRef.current && snap.queued > 0,
                  completed: snap.completed,
                  total: snap.total,
                });
              }
            }
          };

          const workerCount = Math.min(BATCH_CONCURRENCY, queuedItems.length);
          await Promise.all(
            Array.from({ length: workerCount }, () => worker())
          );

          if (hitMissingKey) {
            const snap = countDocumentQueueProgress(stateRef.current.document);
            setBatchProgress({
              running: false,
              paused: snap.queued > 0,
              completed: snap.completed,
              total: snap.total,
            });
            break;
          }
        }
      } finally {
        batchRunnerActiveRef.current = false;
        if (batchGenerationRef.current === generation) {
          const snap = countDocumentQueueProgress(stateRef.current.document);
          setBatchProgress({
            running: false,
            paused: batchPausedRef.current && snap.queued > 0,
            completed: snap.completed,
            total: snap.total,
          });
        }
      }
    },
    [triggerPairTranslation]
  );

  const handlePauseBatchQueue = useCallback(() => {
    batchPausedRef.current = true;
    const snap = countDocumentQueueProgress(stateRef.current.document);
    setBatchProgress({
      running: false,
      paused: snap.queued > 0,
      completed: snap.completed,
      total: snap.total,
    });
  }, []);

  const handleResumeBatchQueue = useCallback(() => {
    const cfg = clientSettingsRef.current;
    const knownNoKey =
      cfg.provider === "openai-compatible"
        ? !cfg.apiKey.trim()
        : !cfg.apiKey.trim() && serverApiStatusRef.current === "missing";

    if (knownNoKey) {
      setIsSettingsModalOpen(true);
      showToast("请先填入可用的 API Key，保存后会自动继续分批翻译");
      return;
    }

    batchPausedRef.current = false;
    const snap = countDocumentQueueProgress(stateRef.current.document);
    if (snap.queued === 0) {
      setBatchProgress({
        running: false,
        paused: false,
        completed: snap.total,
        total: snap.total,
      });
      return;
    }
    setBatchProgress({
      running: true,
      paused: false,
      completed: snap.completed,
      total: snap.total,
    });
    void runOrResumeBatchQueue(batchGenerationRef.current);
  }, [runOrResumeBatchQueue, showToast]);

  const loadImportedDocument = useCallback(
    (doc: BilingualDocument) => {
      clearAllDebounceTimers();
      typoCheckGenRef.current += 1;
      const gen = ++batchGenerationRef.current;
      setImportError(null);
      setToolbarHint(null);
      setOpenTypoId(null);
      closeAllDropdowns();
      setIsEditingTitle(false);
      setEditingCell(null);
      setSelectedTarget(null);
      setIgnoredGlossaryByPair({});

      const nextState = dispatch({ type: "LOAD_DOCUMENT", document: doc });
      const snap = countDocumentQueueProgress(nextState.document);

      // When known to have no API key, enter paused queue state instead of firing failing 503 requests
      const cfg = clientSettingsRef.current;
      const knownNoKey =
        cfg.provider === "openai-compatible"
          ? !cfg.apiKey.trim()
          : !cfg.apiKey.trim() && serverApiStatusRef.current === "missing";

      if (knownNoKey && snap.queued > 0) {
        batchPausedRef.current = true;
        setBatchProgress({
          running: false,
          paused: true,
          completed: snap.completed,
          total: snap.total,
        });
        return;
      }

      batchPausedRef.current = false;
      void runOrResumeBatchQueue(gen);
    },
    [clearAllDebounceTimers, closeAllDropdowns, dispatch, runOrResumeBatchQueue]
  );

  // --- Undo / Redo ---

  const handleUndo = useCallback(() => {
    if (stateRef.current.past.length === 0) return;
    clearAllDebounceTimers();
    closeAllDropdowns();
    setOpenTypoId(null);
    dispatch({ type: "UNDO" });
  }, [clearAllDebounceTimers, closeAllDropdowns, dispatch]);

  const handleRedo = useCallback(() => {
    if (stateRef.current.future.length === 0) return;
    clearAllDebounceTimers();
    closeAllDropdowns();
    setOpenTypoId(null);
    dispatch({ type: "REDO" });
  }, [clearAllDebounceTimers, closeAllDropdowns, dispatch]);

  const handleRestoreSample = useCallback(() => {
    clearAllDebounceTimers();
    cancelPendingDraftSaveTimers();
    clearDraftFromLocalStorage();
    setHasAutoSavedDraft(false);
    typoCheckGenRef.current += 1;
    batchGenerationRef.current += 1;
    batchPausedRef.current = false;
    setBatchProgress({ running: false, paused: false, completed: 0, total: 0 });
    setImportError(null);
    setToolbarHint(null);
    setOpenTypoId(null);
    closeAllDropdowns();
    setIsEditingTitle(false);
    setEditingCell(null);
    setSelectedTarget(null);
    setIgnoredGlossaryByPair({});
    dispatch({ type: "LOAD_DOCUMENT", document: createSampleDocument() });
    showToast("已恢复内置双语示例文稿");
  }, [
    cancelPendingDraftSaveTimers,
    clearAllDebounceTimers,
    closeAllDropdowns,
    dispatch,
    showToast,
  ]);

  const handleNewBlankDocument = useCallback(() => {
    clearAllDebounceTimers();
    cancelPendingDraftSaveTimers();
    clearDraftFromLocalStorage();
    setHasAutoSavedDraft(false);
    typoCheckGenRef.current += 1;
    batchGenerationRef.current += 1;
    batchPausedRef.current = false;
    setBatchProgress({ running: false, paused: false, completed: 0, total: 0 });
    setImportError(null);
    setToolbarHint(null);
    setOpenTypoId(null);
    closeAllDropdowns();
    setIsEditingTitle(false);
    setIgnoredGlossaryByPair({});

    const blankDoc = createBlankDocument();
    const firstPairId = blankDoc.blocks[0].pairs[0].id;
    dispatch({ type: "REPLACE_DOCUMENT_WITH_HISTORY", document: blankDoc });

    requestAnimationFrame(() => {
      const el = document.getElementById(
        `input-${firstPairId}-en`
      ) as HTMLTextAreaElement | null;
      el?.focus();
    });

    showToast("已新建空白双语文稿（可在左侧写英文或右侧写中文）", {
      label: "撤销",
      onAction: () => {
        handleUndo();
        dismissToast();
      },
    });
  }, [
    cancelPendingDraftSaveTimers,
    clearAllDebounceTimers,
    closeAllDropdowns,
    dismissToast,
    dispatch,
    handleUndo,
    showToast,
  ]);

  // --- Inline Document Title Rename ---

  const startEditingTitle = useCallback(() => {
    setTitleDraft(stateRef.current.document.title);
    setIsEditingTitle(true);
    requestAnimationFrame(() => {
      titleInputRef.current?.focus();
      titleInputRef.current?.select();
    });
  }, []);

  const commitTitleRename = useCallback(() => {
    setIsEditingTitle(false);
    const trimmed = titleDraft.replace(/\s+/g, " ").trim();
    if (!trimmed || trimmed === stateRef.current.document.title) {
      return;
    }
    dispatch({ type: "RENAME_DOCUMENT_TITLE", title: trimmed });
    showToast(`文稿已重命名为《${trimmed}》`);
  }, [dispatch, showToast, titleDraft]);

  // --- Multi-Provider BYOK Settings & Glossary Handlers ---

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
        const vendorLabel =
          LLM_VENDOR_PRESETS[next.vendorPreset]?.shortLabel ?? "客定";
        showToast(`已启用你的 ${vendorLabel} API 设置`);

        const hasPendingMissing = stateRef.current.document.blocks.some((b) =>
          b.pairs.some((p) => p.status === "missing_key")
        );
        if (hasPendingMissing) {
          void handleRetryAllFailed();
        }

        const snap = countDocumentQueueProgress(stateRef.current.document);
        if (snap.queued > 0 && batchPausedRef.current) {
          batchPausedRef.current = false;
          setBatchProgress({
            running: true,
            paused: false,
            completed: snap.completed,
            total: snap.total,
          });
          void runOrResumeBatchQueue(batchGenerationRef.current);
        }
      } else {
        showToast("已更新翻译偏好设置");
      }
    },
    [handleRetryAllFailed, runOrResumeBatchQueue, showToast]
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

  const handleBulkImportGlossary = useCallback(
    (pairs: GlossaryTermPair[]) => {
      if (pairs.length === 0) return;
      const byLower = new Map<string, GlossaryEntry>();
      for (const existing of glossaryRef.current) {
        byLower.set(existing.en.toLowerCase(), existing);
      }
      let seq = glossaryRef.current.length + 1;
      for (const p of pairs) {
        const key = p.en.toLowerCase();
        const prev = byLower.get(key);
        if (prev) {
          byLower.set(key, { ...prev, en: p.en, zh: p.zh, enabled: true });
        } else {
          byLower.set(key, {
            id: `gl-bulk-${Date.now().toString(36)}-${seq++}`,
            en: p.en,
            zh: p.zh,
            enabled: true,
          });
        }
      }
      const merged = Array.from(byLower.values()).slice(0, 500);
      persistGlossary(merged);
      showToast(`已批量导入并启用 ${pairs.length} 条专业术语`);
    },
    [persistGlossary, showToast]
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

  const handleExportGlossaryTsv = useCallback(() => {
    const tsv = formatGlossaryAsTsv(glossaryRef.current);
    const blob = new Blob([tsv], {
      type: "text/tab-separated-values;charset=utf-8",
    });
    triggerBlobDownload(blob, "transide-glossary.tsv");
    showToast("已导出术语表 transide-glossary.tsv");
  }, [showToast, triggerBlobDownload]);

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

  const handleIgnoreGlossaryMismatches = useCallback(
    (pairId: string, entryIds: string[]) => {
      setIgnoredGlossaryByPair((prev) => {
        const existing = new Set(prev[pairId] ?? []);
        for (const id of entryIds) existing.add(id);
        return { ...prev, [pairId]: Array.from(existing) };
      });
    },
    []
  );

  const handleRetranslatePairForGlossary = useCallback(
    (pairId: string) => {
      clearPairDebounce(pairId);
      dispatch({
        type: "RECORD_BATCH_RETRANSLATE_PATCH",
        pairIds: [pairId],
        direction: "en-to-zh",
      });
      void triggerPairTranslation(pairId, "en-to-zh", false);
    },
    [clearPairDebounce, dispatch, triggerPairTranslation]
  );

  // --- Structural Sentence-Pair Editing (Insert, Split, Merge, Delete) ---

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

  const handleSplitPair = useCallback(
    (pairId: string, lang: Language, cursorOffset: number | null) => {
      clearPairDebounce(pairId);
      const pair = findPairInDocument(stateRef.current.document, pairId);
      if (!pair) return;

      const sourceText = lang === "en" ? pair.en : pair.zh;
      const oppositeText = lang === "en" ? pair.zh : pair.en;

      const splitResult = computeSafeSentenceSplit({
        sourceText,
        lang,
        cursorOffset,
        oppositeText,
      });

      if (!splitResult) {
        showToast("当前句子过短，无法继续拆分");
        return;
      }

      const newPairId = `split-pair-${Date.now().toString(36)}-${pairUidCounterRef.current++}`;
      const cfg = clientSettingsRef.current;
      const canAutoTranslate =
        cfg.provider === "openai-compatible"
          ? cfg.apiKey.trim().length > 0
          : cfg.apiKey.trim().length > 0 ||
            serverApiStatusRef.current === "configured";

      const req1 = canAutoTranslate ? ++requestCounterRef.current : undefined;
      const req2 = canAutoTranslate ? ++requestCounterRef.current : undefined;

      const nextState = dispatch({
        type: "SPLIT_PAIR",
        pairId,
        lang,
        newPairId,
        firstSource: splitResult.firstSource,
        secondSource: splitResult.secondSource,
        firstOpposite: splitResult.firstOpposite,
        secondOpposite: splitResult.secondOpposite,
        firstTranslationRequestId: req1,
        secondTranslationRequestId: req2,
      });

      showToast("已拆分为两句", {
        label: "撤销",
        onAction: () => {
          handleUndo();
          dismissToast();
        },
      });

      if (canAutoTranslate && req1 !== undefined && req2 !== undefined) {
        const dir = directionForEditedLanguage(lang);
        const p1 = findPairInDocument(nextState.document, pairId);
        const p2 = findPairInDocument(nextState.document, newPairId);
        if (p1) {
          void sendTranslationHttpRequest({
            pairId: p1.id,
            direction: dir,
            requestId: req1,
            sourceRevision: lang === "en" ? p1.enRevision : p1.zhRevision,
            sourceText: lang === "en" ? p1.en : p1.zh,
          });
        }
        if (p2) {
          void sendTranslationHttpRequest({
            pairId: p2.id,
            direction: dir,
            requestId: req2,
            sourceRevision: lang === "en" ? p2.enRevision : p2.zhRevision,
            sourceText: lang === "en" ? p2.en : p2.zh,
          });
        }
      }
    },
    [
      clearPairDebounce,
      dismissToast,
      dispatch,
      handleUndo,
      sendTranslationHttpRequest,
      showToast,
    ]
  );

  const handleMergeWithNext = useCallback(
    (pairId: string) => {
      clearPairDebounce(pairId);
      dispatch({ type: "MERGE_PAIR_WITH_NEXT", pairId });
      showToast("已合并相邻两句对", {
        label: "撤销",
        onAction: () => {
          handleUndo();
          dismissToast();
        },
      });
    },
    [clearPairDebounce, dismissToast, dispatch, handleUndo, showToast]
  );

  const handleDeletePair = useCallback(
    (pairId: string) => {
      clearPairDebounce(pairId);
      const existing = findPairInDocument(stateRef.current.document, pairId);
      if (!existing) return;
      const hadContent =
        existing.en.trim().length > 0 || existing.zh.trim().length > 0;

      dispatch({ type: "DELETE_PAIR", pairId });
      showToast(hadContent ? "已删除该句对" : "已删除空句对", {
        label: "撤销",
        onAction: () => {
          handleUndo();
          dismissToast();
        },
      });
    },
    [clearPairDebounce, dismissToast, dispatch, handleUndo, showToast]
  );

  // --- File Upload, Drag-and-Drop & Bidirectional Paste ---

  const processFileObject = useCallback(
    async (file: File) => {
      setImportError(null);
      if (file.size > MAX_UPLOAD_FILE_BYTES) {
        setImportError(
          "上传的文件体积超过 15 MB 上限，请压缩图片或按章节拆分文稿后再导入。"
        );
        return;
      }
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
            "读取文件失败，请确认文件格式为中/英文 .docx 或 UTF-8 .txt。"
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

  const detectedPasteLang: Language = useMemo(() => {
    if (manualPasteLang) return manualPasteLang;
    if (!pasteText.trim()) return "en";
    return detectDominantLanguage(pasteText);
  }, [manualPasteLang, pasteText]);

  const handleStartPasteTranslate = () => {
    setImportError(null);
    try {
      const doc = parseBilingualInputText(pasteText, {
        sourceLang: detectedPasteLang,
      });
      setIsPasteOpen(false);
      setPasteText("");
      setManualPasteLang(null);
      loadImportedDocument(doc);
    } catch (err) {
      if (err instanceof DocParseError) {
        setImportError(err.message);
      } else {
        setImportError("解析粘贴的文本失败，请检查内容后重试。");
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
      setIsRewriteMenuOpen(false);
      setIsExportMenuOpen(false);
      setActiveCellSubmenuKey((prev) =>
        prev && !prev.startsWith(`${pairId}:${lang}:`) ? null : prev
      );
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
        timestamp: Date.now(),
        isComposing,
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
          timestamp: Date.now(),
          isComposing: false,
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
      closeAllDropdowns();
      setToolbarHint(null);
      const pair = findPairInDocument(stateRef.current.document, pairId);
      if (!pair) return;

      const sourceText = (lang === "en" ? pair.en : pair.zh).trim();
      if (!sourceText) {
        showToast("当前选中的句子为空，请先输入内容后再点击“改写”");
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
            if (
              clientSettingsRef.current.provider === "gemini" &&
              !clientSettingsRef.current.apiKey.trim()
            ) {
              setServerApiStatus("missing");
            }
            setIsConfigBannerCollapsed(false);
            setMissingKeyAlert(
              payload.error ||
                "未检测到可用密钥，可点击右上角「客定 API」填入你的 API Key。"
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
        if (
          clientSettingsRef.current.provider === "gemini" &&
          !clientSettingsRef.current.apiKey.trim()
        ) {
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
    [
      buildRequestAuthHeaders,
      closeAllDropdowns,
      dispatch,
      getActiveGlossaryPairs,
      showToast,
    ]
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
    closeAllDropdowns();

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

    const checkGen = ++typoCheckGenRef.current;
    const batchSize =
      clientSettingsRef.current.provider === "openai-compatible"
        ? TYPO_BATCH_SIZE_OPENAI
        : TYPO_BATCH_SIZE_GEMINI;

    dispatch({ type: "START_TYPO_CHECK" });

    const collectedIssues: TypoIssue[] = [];

    try {
      for (let i = 0; i < allPairs.length; i += batchSize) {
        if (typoCheckGenRef.current !== checkGen) return;

        const chunk = allPairs.slice(i, i + batchSize);
        const res = await fetch("/api/check-typos", {
          method: "POST",
          headers: buildRequestAuthHeaders(),
          body: JSON.stringify({ items: chunk }),
        });

        if (typoCheckGenRef.current !== checkGen) return;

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
            if (
              clientSettingsRef.current.provider === "gemini" &&
              !clientSettingsRef.current.apiKey.trim()
            ) {
              setServerApiStatus("missing");
            }
            setIsConfigBannerCollapsed(false);
            const msg =
              payload.error ||
              "未检测到可用密钥，可点击右上角「客定 API」填入你的 API Key。";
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

      if (typoCheckGenRef.current !== checkGen) return;

      if (
        clientSettingsRef.current.provider === "gemini" &&
        !clientSettingsRef.current.apiKey.trim()
      ) {
        setServerApiStatus("configured");
      }
      setMissingKeyAlert(null);
      dispatch({
        type: "COMPLETE_TYPO_CHECK",
        issues: collectedIssues,
      });
    } catch {
      if (typoCheckGenRef.current !== checkGen) return;
      dispatch({
        type: "FAIL_TYPO_CHECK",
        status: "error",
        message: "网络连接异常，错字检查未能完成。",
      });
    }
  }, [buildRequestAuthHeaders, closeAllDropdowns, dispatch]);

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

  // --- Copy & Export Handlers (.docx Bilingual / Chinese / English, .md, .txt, Clipboard) ---

  const copyTextToClipboard = useCallback(
    async (content: string, successLabel: string) => {
      closeAllDropdowns();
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
    [closeAllDropdowns, showToast]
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

  const handleDownloadTextFile = useCallback(
    (format: "md" | "txt") => {
      closeAllDropdowns();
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
    [closeAllDropdowns, showToast, triggerBlobDownload]
  );

  const handleDownloadDocxFile = useCallback(
    async (mode: "bilingual" | "zh-only" | "en-only") => {
      closeAllDropdowns();
      const safeTitle =
        stateRef.current.document.title
          .replace(/[\\/:*?"<>|]+/g, "-")
          .trim() || "transide";
      try {
        const bytes =
          mode === "bilingual"
            ? await buildBilingualDocxBytes(stateRef.current.document)
            : mode === "zh-only"
              ? await buildChineseDocxBytes(stateRef.current.document)
              : await buildEnglishDocxBytes(stateRef.current.document);
        const blob = new Blob([bytes as unknown as BlobPart], {
          type: "application/vnd.openxmlformats-officedocument.wordprocessingml.document",
        });
        const suffix =
          mode === "bilingual"
            ? "双语对照"
            : mode === "zh-only"
              ? "纯中文译文"
              : "纯英文文稿";
        const filename = `${safeTitle}-${suffix}.docx`;
        triggerBlobDownload(blob, filename);
        showToast(`已导出 Word 文档：${filename}`);
      } catch {
        showToast("生成 .docx 文件失败，请稍后重试");
      }
    },
    [closeAllDropdowns, showToast, triggerBlobDownload]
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

  // Precompute live glossary mismatches per pair (O(1) WeakMap cached on untouched rows)
  const glossaryMismatchesByPair = useMemo(() => {
    const map = new Map<string, GlossaryMismatch[]>();
    if (glossaryEntries.length === 0) return map;

    for (const block of state.document.blocks) {
      for (const pair of block.pairs) {
        const ignoredArr = ignoredGlossaryByPair[pair.id];
        const ignoredSet =
          ignoredArr && ignoredArr.length > 0 ? new Set(ignoredArr) : undefined;
        const mismatches = detectPairGlossaryMismatches(
          pair,
          glossaryEntries,
          ignoredSet
        );
        if (mismatches.length > 0) {
          map.set(pair.id, mismatches);
        }
      }
    }
    return map;
  }, [glossaryEntries, ignoredGlossaryByPair, state.document.blocks]);

  const handleBatchRetranslateGlossaryMismatches = useCallback(async () => {
    const cfg = clientSettingsRef.current;
    const knownNoKey =
      cfg.provider === "openai-compatible"
        ? !cfg.apiKey.trim()
        : !cfg.apiKey.trim() && serverApiStatusRef.current === "missing";

    if (knownNoKey) {
      setIsSettingsModalOpen(true);
      showToast("请先配置可用的 API Key 后再执行批量术语对齐重译");
      return;
    }

    const targetPairIds = Array.from(glossaryMismatchesByPair.keys());
    if (targetPairIds.length === 0) return;

    for (const pid of targetPairIds) {
      clearPairDebounce(pid);
    }

    dispatch({
      type: "RECORD_BATCH_RETRANSLATE_PATCH",
      pairIds: targetPairIds,
      direction: "en-to-zh",
    });

    showToast(`正在按锁定术语重译 ${targetPairIds.length} 句未对齐译文`, {
      label: "撤销",
      onAction: () => {
        handleUndo();
        dismissToast();
      },
    });

    let idx = 0;
    const worker = async () => {
      while (idx < targetPairIds.length) {
        const current = targetPairIds[idx++];
        const outcome = await triggerPairTranslation(current, "en-to-zh", false);
        if (outcome.missingKey) break;
      }
    };
    const count = Math.min(BATCH_CONCURRENCY, targetPairIds.length);
    await Promise.all(Array.from({ length: count }, () => worker()));
  }, [
    clearPairDebounce,
    dismissToast,
    dispatch,
    glossaryMismatchesByPair,
    handleUndo,
    showToast,
    triggerPairTranslation,
  ]);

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
    if (detectedPasteLang === "zh") {
      const chars = trimmed.replace(/\s+/g, "").length;
      return { paragraphs, countLabel: `约 ${chars} 字` };
    }
    const words = trimmed.split(/\s+/).length;
    return { paragraphs, countLabel: `约 ${words} 词` };
  }, [detectedPasteLang, pasteText]);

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
    const visiblePairIds: string[] = [];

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
        const hasGlossaryMismatch = glossaryMismatchesByPair.has(pair.id);
        const hasIssueStatus =
          pair.status === "conflict" ||
          pair.status === "error" ||
          pair.status === "missing_key" ||
          hasOpenTypo ||
          hasGlossaryMismatch;

        const matchesFilter = !onlyIssuesFilter || hasIssueStatus;
        const hidden = !(matchesSearch && matchesFilter);
        if (!hidden) {
          visibleCount += 1;
          visiblePairIds.push(pair.id);
        }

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
    return { blocks: result, visibleCount, visiblePairIds };
  }, [
    glossaryMismatchesByPair,
    onlyIssuesFilter,
    searchQuery,
    state.document.blocks,
    typoIssuesByCell,
  ]);

  const visiblePairIdsRef = useRef<string[]>(blockWithIndices.visiblePairIds);
  useEffect(() => {
    visiblePairIdsRef.current = blockWithIndices.visiblePairIds;
  }, [blockWithIndices.visiblePairIds]);

  const activeNavRef = useRef<ActiveSelection | null>(null);
  useEffect(() => {
    activeNavRef.current = editingCell ?? selectedTarget;
  }, [editingCell, selectedTarget]);

  // Global keyboard shortcuts: Ctrl/⌘+Z, Ctrl/⌘+Shift+Z / Ctrl+Y, Alt+↑/↓, Ctrl/⌘+Shift+F
  // Strictly isolated from IME composition, open modal dialogs, and non-sentence inputs!
  useEffect(() => {
    const handleGlobalKeyDown = (e: KeyboardEvent) => {
      if (e.isComposing || e.keyCode === 229) return;
      if (isSettingsModalOpen) return;

      const activeEl = document.activeElement as HTMLElement | null;
      const tagName = activeEl?.tagName ?? "";
      const isSentenceSurface =
        Boolean(activeEl?.classList.contains("sentence-textarea")) ||
        Boolean(activeEl?.classList.contains("sentence-rich-display"));
      const isNonSentenceTextInput =
        !isSentenceSurface &&
        (tagName === "INPUT" ||
          tagName === "TEXTAREA" ||
          tagName === "SELECT" ||
          activeEl?.isContentEditable === true);

      const mod = e.metaKey || e.ctrlKey;
      const keyLower = e.key.toLowerCase();

      // Ctrl/⌘ + Shift + F -> Open & focus bilingual search bar
      if (mod && e.shiftKey && keyLower === "f") {
        e.preventDefault();
        setIsSearchOpen(true);
        requestAnimationFrame(() => {
          const searchEl = document.getElementById(
            "search-pairs-input"
          ) as HTMLInputElement | null;
          searchEl?.focus();
          searchEl?.select();
        });
        return;
      }

      // Do not hijack undo/redo or row navigation while user is typing in search/paste/glossary/title inputs
      if (isNonSentenceTextInput) {
        return;
      }

      // Undo: Ctrl/⌘ + Z (without Shift)
      if (mod && !e.shiftKey && !e.altKey && keyLower === "z") {
        e.preventDefault();
        handleUndo();
        return;
      }

      // Redo: Ctrl/⌘ + Shift + Z or Ctrl + Y
      if (
        (mod && e.shiftKey && !e.altKey && keyLower === "z") ||
        (e.ctrlKey && !e.metaKey && !e.shiftKey && !e.altKey && keyLower === "y")
      ) {
        e.preventDefault();
        handleRedo();
        return;
      }

      // Alt + Enter -> Keyboard-accessible insert new sentence pair below focused row
      if (e.altKey && !mod && !e.shiftKey && e.key === "Enter") {
        const cur = activeNavRef.current;
        if (cur) {
          e.preventDefault();
          handleInsertPairAfter(cur.pairId);
        }
        return;
      }

      // Ctrl/⌘ + Shift + S -> Keyboard-accessible smart split of focused sentence
      if (mod && e.shiftKey && !e.altKey && keyLower === "s") {
        const cur = activeNavRef.current;
        if (cur) {
          e.preventDefault();
          const ta =
            activeEl instanceof HTMLTextAreaElement &&
            activeEl.id === `input-${cur.pairId}-${cur.lang}`
              ? activeEl
              : null;
          handleSplitPair(
            cur.pairId,
            cur.lang,
            ta ? ta.selectionStart : null
          );
        }
        return;
      }

      // Alt + ArrowUp / ArrowDown -> Cross-row same-column navigation skipping search-hidden rows
      if (
        e.altKey &&
        !mod &&
        !e.shiftKey &&
        (e.key === "ArrowDown" || e.key === "ArrowUp")
      ) {
        const visibleIds = visiblePairIdsRef.current;
        if (visibleIds.length === 0) return;

        e.preventDefault();
        const cur = activeNavRef.current;
        const targetLang: Language = cur?.lang ?? "en";
        const curIdx = cur ? visibleIds.indexOf(cur.pairId) : -1;

        let nextIdx: number;
        if (curIdx === -1) {
          nextIdx = e.key === "ArrowDown" ? 0 : visibleIds.length - 1;
        } else if (e.key === "ArrowDown") {
          nextIdx = Math.min(visibleIds.length - 1, curIdx + 1);
        } else {
          nextIdx = Math.max(0, curIdx - 1);
        }

        const nextPairId = visibleIds[nextIdx];
        const textareaEl = document.getElementById(
          `input-${nextPairId}-${targetLang}`
        ) as HTMLTextAreaElement | null;

        if (textareaEl) {
          textareaEl.focus();
        } else {
          // Row currently renders proofread overlay -> click cell to enter direct edit cleanly
          document.getElementById(`cell-${nextPairId}-${targetLang}`)?.click();
        }
      }
    };

    window.addEventListener("keydown", handleGlobalKeyDown);
    return () => window.removeEventListener("keydown", handleGlobalKeyDown);
  }, [
    handleInsertPairAfter,
    handleRedo,
    handleSplitPair,
    handleUndo,
    isSettingsModalOpen,
  ]);

  const showMissingKeyBanner =
    !effectiveApiReady &&
    (clientSettings.provider === "openai-compatible" ||
      serverApiStatus === "missing") &&
    !isConfigBannerCollapsed;

  const activeVendorShortLabel =
    LLM_VENDOR_PRESETS[clientSettings.vendorPreset]?.shortLabel ?? "Gemini";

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
              支持中文或英文 .docx（保留标题与段落层级）及 UTF-8 .txt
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
              双向互译 · 自动草稿 · 多模型 BYOK 与术语巡检
            </span>
          </div>

          <div className="entry-actions">
            <button
              type="button"
              id="api-settings-btn"
              data-testid="api-settings-btn"
              className="btn"
              title="配置 Gemini / DeepSeek / OpenAI / Qwen / OpenRouter 密钥与领域文风（BYOK）"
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
                {hasUserByokKey && (
                  <span className="api-btn-sub"> · {activeVendorShortLabel}</span>
                )}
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
              title="支持中/英文 .docx 与 UTF-8 .txt，也可直接拖拽文件到页面"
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
              <span>粘贴中 / 英</span>
            </button>
          </div>
        </div>
      </header>

      <GlossaryDrawer
        isOpen={isGlossaryOpen}
        entries={glossaryEntries}
        mismatchPairCount={glossaryMismatchesByPair.size}
        onAddEntry={handleAddGlossaryEntry}
        onBulkImportEntries={handleBulkImportGlossary}
        onExportTsv={handleExportGlossaryTsv}
        onBatchRetranslateMismatches={() => {
          void handleBatchRetranslateGlossaryMismatches();
        }}
        onToggleEntry={handleToggleGlossaryEntry}
        onRemoveEntry={handleRemoveGlossaryEntry}
        onLoadSampleTerms={handleLoadSampleGlossary}
        onClose={() => setIsGlossaryOpen(false)}
      />

      {isPasteOpen && (
        <section
          className="paste-drawer"
          aria-label="粘贴中英文导入面板"
          data-testid="paste-drawer"
        >
          <div className="paste-drawer-inner">
            <div className="paste-drawer-header">
              <div
                style={{
                  display: "flex",
                  alignItems: "center",
                  gap: "10px",
                  flexWrap: "wrap",
                }}
              >
                <label
                  htmlFor="paste-english-input"
                  className="paste-drawer-label"
                >
                  粘贴中文或英文正文
                </label>
                <button
                  type="button"
                  data-testid="paste-direction-toggle"
                  className="paste-direction-pill"
                  title="点击可手动切换源语种与翻译方向"
                  onClick={() =>
                    setManualPasteLang(
                      detectedPasteLang === "en" ? "zh" : "en"
                    )
                  }
                >
                  {detectedPasteLang === "zh"
                    ? "识别方向：中文 → 英文 ⇄"
                    : "识别方向：英文 → 中文 ⇄"}
                </button>
              </div>
              <span className="paste-drawer-hint">
                自动识别语种并保留段落分组，精准处理 Dr.、e.g.、3.14 及中文括号分句（Ctrl/⌘ + Enter 导入）
              </span>
            </div>
            <textarea
              id="paste-english-input"
              data-testid="paste-english-input"
              className="paste-textarea"
              placeholder="在此粘贴一段或多段中文或英文内容，点击“开始对照翻译”立即进入双栏编辑…"
              value={pasteText}
              onChange={(e) => {
                const val = e.target.value;
                setPasteText(val);
                if (!val.trim()) {
                  setManualPasteLang(null);
                }
              }}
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
                  onClick={() => {
                    setManualPasteLang(null);
                    setPasteText(QUICK_DEMO_PASTE_TEXT);
                  }}
                >
                  填入英文示例
                </button>
                <button
                  type="button"
                  id="fill-demo-zh-paste-btn"
                  data-testid="fill-demo-zh-paste-btn"
                  className="btn btn-ghost btn-xs"
                  onClick={() => {
                    setManualPasteLang(null);
                    setPasteText(QUICK_DEMO_ZH_PASTE_TEXT);
                  }}
                >
                  填入中文示例
                </button>
                {pastePreviewStats && (
                  <span>
                    已识别 {pastePreviewStats.paragraphs} 段 ·{" "}
                    {pastePreviewStats.countLabel}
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
                    你可直接体验双栏排版、中英分句、拆分/撤销与导出功能；若需开启实时双向翻译、改写与错字检查，点击右上角{" "}
                    <strong>「客定 API」</strong>{" "}
                    可填入 Gemini / DeepSeek / OpenAI / Qwen / OpenRouter 密钥（或服务端配置{" "}
                    <code>GEMINI_API_KEY</code>）。
                  </span>
                )}
              </div>

              {showSetupSteps && (
                <div className="setup-steps-box">
                  <div className="setup-step-card">
                    <strong>方式 A：访客自带密钥 (多模型 BYOK)</strong>
                    <div>
                      点击右上角「客定 API」，一键选择 Gemini（免费层免绑卡）、DeepSeek、OpenAI、百炼 Qwen 或 OpenRouter。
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
            {isEditingTitle ? (
              <input
                ref={titleInputRef}
                type="text"
                data-testid="doc-title-input"
                className="doc-title-input"
                maxLength={80}
                aria-label="编辑文稿标题"
                value={titleDraft}
                onChange={(e) => setTitleDraft(e.target.value)}
                onBlur={commitTitleRename}
                onKeyDown={(e) => {
                  if (e.nativeEvent.isComposing) return;
                  if (e.key === "Enter") {
                    e.preventDefault();
                    commitTitleRename();
                  } else if (e.key === "Escape") {
                    e.preventDefault();
                    setIsEditingTitle(false);
                  }
                }}
              />
            ) : (
              <button
                type="button"
                data-testid="doc-title-badge"
                className="doc-title-badge doc-title-editable"
                title="点击原地重命名文稿标题（导出文件时同步使用）"
                onClick={startEditingTitle}
              >
                <span className="doc-title-text">{state.document.title}</span>
                <span className="doc-title-edit-icon" aria-hidden="true">
                  ✎
                </span>
              </button>
            )}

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
              id="new-blank-doc-btn"
              data-testid="new-blank-doc-btn"
              className="btn btn-ghost btn-xs"
              onClick={handleNewBlankDocument}
            >
              清空新建
            </button>

            <span
              className="selection-indicator"
              data-testid="doc-meta-summary"
            >
              共 {docStats.pairCount} 句
              {hasAutoSavedDraft ? " · 已自动保存" : ""}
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
            <div className="history-btn-group" role="group" aria-label="撤销与重做">
              <button
                type="button"
                id="undo-btn"
                data-testid="undo-btn"
                className="btn btn-sm btn-icon-compact"
                disabled={state.past.length === 0}
                title="撤销上一步修改 (Ctrl/⌘ + Z)"
                aria-label="撤销"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleUndo}
              >
                ↶
              </button>
              <button
                type="button"
                id="redo-btn"
                data-testid="redo-btn"
                className="btn btn-sm btn-icon-compact"
                disabled={state.future.length === 0}
                title="重做 (Ctrl/⌘ + Shift + Z)"
                aria-label="重做"
                onMouseDown={(e) => e.preventDefault()}
                onClick={handleRedo}
              >
                ↷
              </button>
            </div>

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
                  setActiveCellSubmenuKey(null);
                  if (!selectedTarget) {
                    showToast("请先点击左侧英文或右侧中文中的任意一句，再选择“改写”");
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
              title="搜索与问题句筛选 (Ctrl/⌘ + Shift + F)"
              onClick={() => {
                closeAllDropdowns();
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
                  setActiveCellSubmenuKey(null);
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
                    <span className="dropdown-item-desc">Word 纯中文</span>
                  </button>
                  <button
                    type="button"
                    role="menuitem"
                    data-testid="export-download-en-docx"
                    className="dropdown-item-btn"
                    onClick={() => void handleDownloadDocxFile("en-only")}
                  >
                    <span>下载英文 .docx</span>
                    <span className="dropdown-item-desc">Word 纯英文</span>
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
                    data-testid="export-copy-en"
                    className="dropdown-item-btn"
                    onClick={() =>
                      void copyTextToClipboard(
                        formatEnglishOnly(state.document, false),
                        "已复制全部英文全文"
                      )
                    }
                  >
                    <span>复制英文全文</span>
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
                onKeyDown={(e) => {
                  if (e.key === "Escape" && !e.nativeEvent.isComposing) {
                    setSearchQuery("");
                    setOnlyIssuesFilter(false);
                    setIsSearchOpen(false);
                  }
                }}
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
                <span>仅看冲突 / 失败 / 错字 / 术语待对齐句</span>
              </label>
              <span>
                显示 {blockWithIndices.visibleCount} / {docStats.pairCount} 句
              </span>
            </div>
          </div>
        )}

        {(batchProgress.running || batchProgress.paused) &&
          batchProgress.total > 0 && (
            <div
              className="batch-progress-strip"
              role="status"
              data-testid="batch-progress-strip"
            >
              <span>
                {batchProgress.paused
                  ? !effectiveApiReady
                    ? `已按句对齐分段（共 ${batchProgress.total} 句）：配置 API 密钥后点击“继续翻译”即可自动补齐译文`
                    : `分批翻译已暂停：已完成 ${batchProgress.completed} / ${batchProgress.total} 句`
                  : `正在分批翻译导入文稿：已完成 ${batchProgress.completed} / ${batchProgress.total} 句`}
              </span>
              <div className="batch-progress-controls">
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
                {batchProgress.paused ? (
                  <>
                    {!effectiveApiReady && (
                      <button
                        type="button"
                        className="btn btn-xs"
                        onClick={() => setIsSettingsModalOpen(true)}
                      >
                        配置 API
                      </button>
                    )}
                    <button
                      type="button"
                      data-testid="resume-batch-btn"
                      className="btn btn-primary btn-xs"
                      onClick={handleResumeBatchQueue}
                    >
                      继续翻译
                    </button>
                  </>
                ) : (
                  <button
                    type="button"
                    data-testid="pause-batch-btn"
                    className="btn btn-xs"
                    onClick={handlePauseBatchQueue}
                  >
                    暂停
                  </button>
                )}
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
                        activeCellSubmenuKey={activeCellSubmenuKey}
                        onToggleCellSubmenu={handleToggleCellSubmenu}
                        batchCompletedCount={batchProgress.completed}
                        batchTotalCount={batchProgress.total}
                        batchPaused={batchProgress.paused}
                        enTypoIssues={
                          typoIssuesByCell.get(`${pair.id}:en`) ?? []
                        }
                        zhTypoIssues={
                          typoIssuesByCell.get(`${pair.id}:zh`) ?? []
                        }
                        glossaryMismatches={
                          glossaryMismatchesByPair.get(pair.id) ?? []
                        }
                        openTypoId={openTypoId}
                        rewriteProposal={rowRewriteProposal}
                        onOpenTypo={setOpenTypoId}
                        onApplyTypo={handleApplyTypo}
                        onIgnoreTypo={handleIgnoreTypo}
                        onRetranslateForGlossary={
                          handleRetranslatePairForGlossary
                        }
                        onIgnoreGlossaryMismatches={
                          handleIgnoreGlossaryMismatches
                        }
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
                        onSplitPair={handleSplitPair}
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
              {glossaryMismatchesByPair.size > 0 && (
                <>
                  <span>·</span>
                  <span style={{ color: "var(--amber-ink)" }}>
                    术语待对齐 {glossaryMismatchesByPair.size} 句
                  </span>
                </>
              )}
            </div>
            <div className="footer-tips">
              <span>
                <kbd className="kbd-tag">Tab</kbd> 切换译格
              </span>
              <span>·</span>
              <span>
                <kbd className="kbd-tag">Alt + ↑/↓</kbd> 跨句
              </span>
              <span>·</span>
              <span>
                <kbd className="kbd-tag">Alt + Enter</kbd> 插句
              </span>
              <span>·</span>
              <span>
                <kbd className="kbd-tag">Ctrl/⌘ + Shift + S</kbd> 拆句
              </span>
              <span>·</span>
              <span>
                <kbd className="kbd-tag">Ctrl/⌘ + Z</kbd> 撤销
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

      {toast && (
        <div
          className="toast-pill"
          role="status"
          aria-live="polite"
          data-testid="toast-pill"
          onMouseEnter={() => {
            toastHoveredRef.current = true;
            if (toastTimerRef.current) {
              clearTimeout(toastTimerRef.current);
              toastTimerRef.current = null;
            }
          }}
          onMouseLeave={() => {
            toastHoveredRef.current = false;
            scheduleToastDismiss(2200);
          }}
        >
          <span>{toast.message}</span>
          {toast.actionLabel && toast.onAction && (
            <button
              type="button"
              data-testid="toast-undo-btn"
              className="toast-action-btn"
              onClick={toast.onAction}
            >
              {toast.actionLabel}
            </button>
          )}
        </div>
      )}
    </div>
  );
}
