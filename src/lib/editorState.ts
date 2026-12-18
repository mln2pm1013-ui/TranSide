import type {
  ActiveSelection,
  BilingualDocument,
  BlockType,
  Language,
  PairTranslationStatus,
  RewriteProposal,
  RewriteStyle,
  SentencePair,
  TranslationDirection,
  TypoIssue,
} from "./types";

export const MAX_HISTORY_STEPS = 50;
const EDIT_COALESCE_WINDOW_MS = 1200;

export interface ExtendedSentencePair extends SentencePair {
  /** Set while user is actively typing / debouncing / IME-composing before request fires */
  pendingDirection?: TranslationDirection;
}

export interface ExtendedDocumentBlock {
  id: string;
  type: BlockType;
  pairs: ExtendedSentencePair[];
}

export interface ExtendedBilingualDocument
  extends Omit<BilingualDocument, "blocks"> {
  blocks: ExtendedDocumentBlock[];
}

export interface PairTextSnapshot {
  en: string;
  zh: string;
}

export interface PendingSyncTag {
  direction: TranslationDirection;
  sourceRevision: number;
}

export type HistoryPatch =
  | {
      kind: "pair_text";
      pairId: string;
      editedLang: Language;
      before: PairTextSnapshot;
      after: PairTextSnapshot;
      timestamp?: number;
      isComposing?: boolean;
      pendingSync?: PendingSyncTag;
    }
  | {
      kind: "batch_pairs_text";
      entries: Array<{
        pairId: string;
        before: PairTextSnapshot;
        after: PairTextSnapshot;
        pendingSync?: PendingSyncTag;
      }>;
    }
  | {
      kind: "block_pairs_splice";
      blockId: string;
      blockIndex: number;
      blockType: BlockType;
      removedEntireBlock: boolean;
      startIndex: number;
      beforePairs: ExtendedSentencePair[];
      afterPairs: ExtendedSentencePair[];
      pendingSyncByPairId?: Record<string, PendingSyncTag>;
    }
  | {
      kind: "title_rename";
      beforeTitle: string;
      afterTitle: string;
    }
  | {
      kind: "document_replace";
      beforeDoc: ExtendedBilingualDocument;
      afterDoc: ExtendedBilingualDocument;
    };

export interface EditorState {
  document: ExtendedBilingualDocument;
  hoveredPairId: string | null;
  activeSelection: ActiveSelection | null;
  rewriteProposal: RewriteProposal | null;
  typoIssues: TypoIssue[];
  typoCheckStatus: "idle" | "checking" | "error" | "missing_key";
  typoCheckMessage: string | null;
  past: HistoryPatch[];
  future: HistoryPatch[];
}

export type EditorAction =
  | { type: "LOAD_DOCUMENT"; document: BilingualDocument }
  | { type: "HYDRATE_DRAFT_DOCUMENT"; document: BilingualDocument }
  | { type: "REPLACE_DOCUMENT_WITH_HISTORY"; document: BilingualDocument }
  | { type: "RENAME_DOCUMENT_TITLE"; title: string }
  | { type: "SET_HOVERED_PAIR"; pairId: string | null }
  | { type: "SET_ACTIVE_SELECTION"; selection: ActiveSelection | null }
  | {
      type: "USER_EDIT_SENTENCE";
      pairId: string;
      lang: Language;
      text: string;
      timestamp?: number;
      isComposing?: boolean;
    }
  | {
      type: "RECORD_BATCH_RETRANSLATE_PATCH";
      pairIds: string[];
      direction?: TranslationDirection;
    }
  | {
      type: "START_TRANSLATION";
      pairId: string;
      direction: TranslationDirection;
      requestId: number;
      sourceRevision: number;
      forceResolveConflict?: boolean;
    }
  | {
      type: "COMPLETE_TRANSLATION";
      pairId: string;
      direction: TranslationDirection;
      requestId: number;
      sourceRevision: number;
      translatedText: string;
    }
  | {
      type: "FAIL_TRANSLATION";
      pairId: string;
      requestId: number;
      status: Extract<PairTranslationStatus, "error" | "missing_key">;
      errorMessage: string;
    }
  | {
      type: "START_REWRITE";
      pairId: string;
      lang: Language;
      style: RewriteStyle;
      requestId: number;
    }
  | {
      type: "COMPLETE_REWRITE";
      requestId: number;
      rewrittenText: string;
    }
  | {
      type: "FAIL_REWRITE";
      requestId: number;
      status: "error" | "missing_key";
      errorMessage: string;
    }
  | { type: "CANCEL_REWRITE" }
  | {
      type: "ADOPT_REWRITE";
      nextTranslationRequestId: number;
    }
  | { type: "START_TYPO_CHECK" }
  | {
      type: "COMPLETE_TYPO_CHECK";
      issues: TypoIssue[];
    }
  | {
      type: "FAIL_TYPO_CHECK";
      status: "error" | "missing_key";
      message: string;
    }
  | {
      type: "IGNORE_TYPO_ISSUE";
      issueId: string;
    }
  | {
      type: "APPLY_TYPO_FIX";
      issueId: string;
      nextTranslationRequestId: number;
    }
  | {
      type: "MARK_QUEUED_MISSING_KEY";
      errorMessage: string;
    }
  | {
      type: "INSERT_PAIR_AFTER";
      pairId: string;
      newPairId: string;
    }
  | {
      type: "SPLIT_PAIR";
      pairId: string;
      lang: Language;
      newPairId: string;
      firstSource: string;
      secondSource: string;
      firstOpposite: string;
      secondOpposite: string;
      firstTranslationRequestId?: number;
      secondTranslationRequestId?: number;
    }
  | {
      type: "MERGE_PAIR_WITH_NEXT";
      pairId: string;
    }
  | {
      type: "DELETE_PAIR";
      pairId: string;
    }
  | { type: "UNDO" }
  | { type: "REDO" };

export function createInitialEditorState(
  doc: BilingualDocument
): EditorState {
  return {
    document: structuredClone(doc) as ExtendedBilingualDocument,
    hoveredPairId: null,
    activeSelection: null,
    rewriteProposal: null,
    typoIssues: [],
    typoCheckStatus: "idle",
    typoCheckMessage: null,
    past: [],
    future: [],
  };
}

export function findPairInDocument(
  doc: ExtendedBilingualDocument,
  pairId: string
): ExtendedSentencePair | undefined {
  for (const block of doc.blocks) {
    for (const pair of block.pairs) {
      if (pair.id === pairId) return pair;
    }
  }
  return undefined;
}

function mapPairInDocument(
  doc: ExtendedBilingualDocument,
  pairId: string,
  updater: (pair: ExtendedSentencePair) => ExtendedSentencePair
): ExtendedBilingualDocument {
  let changed = false;
  const nextBlocks = doc.blocks.map((block) => {
    let blockChanged = false;
    const nextPairs = block.pairs.map((pair) => {
      if (pair.id !== pairId) return pair;
      const updated = updater(pair);
      if (updated !== pair) {
        blockChanged = true;
        changed = true;
      }
      return updated;
    });
    return blockChanged ? { ...block, pairs: nextPairs } : block;
  });
  return changed ? { ...doc, blocks: nextBlocks } : doc;
}

export function directionForEditedLanguage(
  lang: Language
): TranslationDirection {
  return lang === "en" ? "en-to-zh" : "zh-to-en";
}

export function oppositeDirection(
  dir: TranslationDirection
): TranslationDirection {
  return dir === "en-to-zh" ? "zh-to-en" : "en-to-zh";
}

function pushHistoryPatch(
  past: HistoryPatch[],
  patch: HistoryPatch
): HistoryPatch[] {
  const next = [...past, patch];
  return next.length > MAX_HISTORY_STEPS
    ? next.slice(next.length - MAX_HISTORY_STEPS)
    : next;
}

function sanitizePairForHistorySnapshot(
  pair: ExtendedSentencePair
): ExtendedSentencePair {
  const inferredDir: TranslationDirection =
    pair.pendingDirection ??
    pair.activeDirection ??
    (pair.zh.trim() && !pair.en.trim() ? "zh-to-en" : "en-to-zh");

  if (pair.status === "translating" || pair.pendingDirection !== undefined) {
    const hasSource =
      inferredDir === "en-to-zh"
        ? pair.en.trim().length > 0
        : pair.zh.trim().length > 0;
    return {
      id: pair.id,
      en: pair.en,
      zh: pair.zh,
      enRevision: pair.enRevision,
      zhRevision: pair.zhRevision,
      status: hasSource ? "queued" : "idle",
      activeDirection: hasSource ? inferredDir : undefined,
      activeRequestId: undefined,
      pendingDirection: undefined,
      errorMessage: undefined,
    };
  }

  return {
    id: pair.id,
    en: pair.en,
    zh: pair.zh,
    enRevision: pair.enRevision,
    zhRevision: pair.zhRevision,
    status: pair.status === "missing_key" ? "queued" : pair.status,
    activeDirection:
      pair.status === "queued" || pair.status === "missing_key"
        ? inferredDir
        : pair.activeDirection,
    activeRequestId: undefined,
    pendingDirection: undefined,
    errorMessage: pair.status === "error" ? pair.errorMessage : undefined,
  };
}

function sanitizeDocForHistorySnapshot(
  doc: ExtendedBilingualDocument
): ExtendedBilingualDocument {
  return {
    ...doc,
    blocks: doc.blocks.map((block) => ({
      ...block,
      pairs: block.pairs.map((p) => ({
        ...sanitizePairForHistorySnapshot(p),
        enRevision: p.enRevision + 1,
        zhRevision: p.zhRevision + 1,
      })),
    })),
  };
}

function settlePairAfterHistoryRestore(
  template: ExtendedSentencePair,
  existing?: ExtendedSentencePair
): ExtendedSentencePair {
  const nextEnRev = Math.max(template.enRevision, existing?.enRevision ?? 0) + 1;
  const nextZhRev = Math.max(template.zhRevision, existing?.zhRevision ?? 0) + 1;
  return {
    id: template.id,
    en: template.en,
    zh: template.zh,
    enRevision: nextEnRev,
    zhRevision: nextZhRev,
    status: "idle",
    activeDirection: undefined,
    activeRequestId: undefined,
    pendingDirection: undefined,
    errorMessage: undefined,
  };
}

function filterValidTyposForDoc(
  typoIssues: TypoIssue[],
  doc: ExtendedBilingualDocument
): TypoIssue[] {
  if (typoIssues.length === 0) return typoIssues;
  return typoIssues.filter((issue) => {
    const pair = findPairInDocument(doc, issue.pairId);
    if (!pair) return false;
    const text = issue.lang === "en" ? pair.en : pair.zh;
    return (
      text === issue.sourceSnapshot &&
      text.slice(issue.startOffset, issue.endOffset) === issue.original
    );
  });
}

function applyHistoryPatch(
  doc: ExtendedBilingualDocument,
  patch: HistoryPatch,
  direction: "undo" | "redo"
): ExtendedBilingualDocument {
  switch (patch.kind) {
    case "title_rename": {
      const targetTitle =
        direction === "undo" ? patch.beforeTitle : patch.afterTitle;
      if (doc.title === targetTitle) return doc;
      return { ...doc, title: targetTitle };
    }

    case "document_replace": {
      const targetDoc =
        direction === "undo" ? patch.beforeDoc : patch.afterDoc;
      return sanitizeDocForHistorySnapshot(structuredClone(targetDoc));
    }

    case "pair_text": {
      const snap = direction === "undo" ? patch.before : patch.after;
      return mapPairInDocument(doc, patch.pairId, (pair) => ({
        ...pair,
        en: snap.en,
        zh: snap.zh,
        enRevision: pair.enRevision + 1,
        zhRevision: pair.zhRevision + 1,
        status: "idle",
        activeDirection: undefined,
        activeRequestId: undefined,
        pendingDirection: undefined,
        errorMessage: undefined,
      }));
    }

    case "batch_pairs_text": {
      const lookup = new Map<string, PairTextSnapshot>();
      for (const entry of patch.entries) {
        lookup.set(
          entry.pairId,
          direction === "undo" ? entry.before : entry.after
        );
      }
      let changed = false;
      const nextBlocks = doc.blocks.map((block) => {
        let blockChanged = false;
        const nextPairs = block.pairs.map((pair) => {
          const snap = lookup.get(pair.id);
          if (!snap) return pair;
          blockChanged = true;
          changed = true;
          return {
            ...pair,
            en: snap.en,
            zh: snap.zh,
            enRevision: pair.enRevision + 1,
            zhRevision: pair.zhRevision + 1,
            status: "idle" as const,
            activeDirection: undefined,
            activeRequestId: undefined,
            pendingDirection: undefined,
            errorMessage: undefined,
          };
        });
        return blockChanged ? { ...block, pairs: nextPairs } : block;
      });
      return changed ? { ...doc, blocks: nextBlocks } : doc;
    }

    case "block_pairs_splice": {
      const sourcePairs =
        direction === "undo" ? patch.afterPairs : patch.beforePairs;
      const targetPairs =
        direction === "undo" ? patch.beforePairs : patch.afterPairs;

      // Special case 1: Restoring a block that was completely removed when its last pair was deleted
      if (patch.removedEntireBlock && direction === "undo") {
        const alreadyExists = doc.blocks.some((b) => b.id === patch.blockId);
        if (!alreadyExists) {
          const restoredBlock: ExtendedDocumentBlock = {
            id: patch.blockId,
            type: patch.blockType,
            pairs: targetPairs.map((tp) => settlePairAfterHistoryRestore(tp)),
          };
          const insertAt = Math.max(
            0,
            Math.min(patch.blockIndex, doc.blocks.length)
          );
          const nextBlocks = [
            ...doc.blocks.slice(0, insertAt),
            restoredBlock,
            ...doc.blocks.slice(insertAt),
          ];
          return { ...doc, blocks: nextBlocks };
        }
      }

      // Special case 2: Redoing a whole-block deletion
      if (
        patch.removedEntireBlock &&
        direction === "redo" &&
        targetPairs.length === 0
      ) {
        const filtered = doc.blocks.filter((b) => b.id !== patch.blockId);
        if (filtered.length === 0 || filtered.length === doc.blocks.length) {
          return doc;
        }
        return { ...doc, blocks: filtered };
      }

      let changed = false;
      const nextBlocks = doc.blocks
        .map((block) => {
          if (block.id !== patch.blockId) return block;

          let anchorIdx = patch.startIndex;
          if (sourcePairs.length > 0) {
            const foundIdx = block.pairs.findIndex(
              (p) => p.id === sourcePairs[0].id
            );
            if (foundIdx !== -1) {
              anchorIdx = foundIdx;
            }
          }
          anchorIdx = Math.max(0, Math.min(anchorIdx, block.pairs.length));

          const existingById = new Map<string, ExtendedSentencePair>();
          for (const ep of block.pairs) {
            existingById.set(ep.id, ep);
          }

          const settledTargets = targetPairs.map((tp) =>
            settlePairAfterHistoryRestore(tp, existingById.get(tp.id))
          );

          const nextPairs = [
            ...block.pairs.slice(0, anchorIdx),
            ...settledTargets,
            ...block.pairs.slice(anchorIdx + sourcePairs.length),
          ];
          changed = true;
          return { ...block, pairs: nextPairs };
        })
        .filter((b) => b.pairs.length > 0);

      if (!changed || nextBlocks.length === 0) return doc;
      return { ...doc, blocks: nextBlocks };
    }
  }
}

/**
 * Scans `past` backwards from newest to oldest to backfill an async synced translation
 * into the SINGLE most recent history patch associated with `pairId`, unconditionally
 * breaking once the newest patch touching `pairId` (or a `document_replace` barrier) is encountered.
 */
function backfillTranslationIntoHistory(
  past: HistoryPatch[],
  params: {
    pairId: string;
    direction: TranslationDirection;
    sourceRevision: number;
    translatedText: string;
  }
): HistoryPatch[] {
  if (past.length === 0) return past;

  for (let i = past.length - 1; i >= 0; i--) {
    const patch = past[i];

    if (patch.kind === "document_replace") {
      break;
    }

    if (patch.kind === "pair_text" && patch.pairId === params.pairId) {
      if (
        patch.pendingSync &&
        patch.pendingSync.direction === params.direction &&
        patch.pendingSync.sourceRevision === params.sourceRevision
      ) {
        const updatedAfter: PairTextSnapshot =
          params.direction === "en-to-zh"
            ? { ...patch.after, zh: params.translatedText }
            : { ...patch.after, en: params.translatedText };
        const nextPast = [...past];
        nextPast[i] = {
          ...patch,
          after: updatedAfter,
          pendingSync: undefined,
        };
        return nextPast;
      }
      // Unconditionally break so older patches for this pair are never mutated
      break;
    }

    if (patch.kind === "batch_pairs_text") {
      const entryIdx = patch.entries.findIndex(
        (e) => e.pairId === params.pairId
      );
      if (entryIdx !== -1) {
        const entry = patch.entries[entryIdx];
        if (
          entry.pendingSync &&
          entry.pendingSync.direction === params.direction &&
          entry.pendingSync.sourceRevision === params.sourceRevision
        ) {
          const nextEntries = [...patch.entries];
          nextEntries[entryIdx] = {
            ...entry,
            after:
              params.direction === "en-to-zh"
                ? { ...entry.after, zh: params.translatedText }
                : { ...entry.after, en: params.translatedText },
            pendingSync: undefined,
          };
          const nextPast = [...past];
          nextPast[i] = { ...patch, entries: nextEntries };
          return nextPast;
        }
        break;
      }
    }

    if (patch.kind === "block_pairs_splice") {
      const afterIdx = patch.afterPairs.findIndex(
        (p) => p.id === params.pairId
      );
      const touchedBefore = patch.beforePairs.some(
        (p) => p.id === params.pairId
      );
      if (afterIdx !== -1 || touchedBefore) {
        const syncTag = patch.pendingSyncByPairId?.[params.pairId];
        if (
          afterIdx !== -1 &&
          syncTag &&
          syncTag.direction === params.direction &&
          syncTag.sourceRevision === params.sourceRevision
        ) {
          const nextAfterPairs = [...patch.afterPairs];
          const targetPair = nextAfterPairs[afterIdx];
          nextAfterPairs[afterIdx] =
            params.direction === "en-to-zh"
              ? {
                  ...targetPair,
                  zh: params.translatedText,
                  status: "idle",
                  activeRequestId: undefined,
                  activeDirection: undefined,
                }
              : {
                  ...targetPair,
                  en: params.translatedText,
                  status: "idle",
                  activeRequestId: undefined,
                  activeDirection: undefined,
                };
          const nextSyncMap = { ...patch.pendingSyncByPairId };
          delete nextSyncMap[params.pairId];

          const nextPast = [...past];
          nextPast[i] = {
            ...patch,
            afterPairs: nextAfterPairs,
            pendingSyncByPairId: nextSyncMap,
          };
          return nextPast;
        }
        break;
      }
    }
  }

  return past;
}

export function editorReducer(
  state: EditorState,
  action: EditorAction
): EditorState {
  switch (action.type) {
    case "LOAD_DOCUMENT":
    case "HYDRATE_DRAFT_DOCUMENT": {
      return {
        document: structuredClone(action.document) as ExtendedBilingualDocument,
        hoveredPairId: null,
        activeSelection: null,
        rewriteProposal: null,
        typoIssues: [],
        typoCheckStatus: "idle",
        typoCheckMessage: null,
        past: [],
        future: [],
      };
    }

    case "REPLACE_DOCUMENT_WITH_HISTORY": {
      const beforeSnapshot = sanitizeDocForHistorySnapshot(
        structuredClone(state.document)
      );
      const nextDoc = structuredClone(
        action.document
      ) as ExtendedBilingualDocument;
      const afterSnapshot = sanitizeDocForHistorySnapshot(
        structuredClone(nextDoc)
      );

      return {
        document: nextDoc,
        hoveredPairId: null,
        activeSelection: null,
        rewriteProposal: null,
        typoIssues: [],
        typoCheckStatus: "idle",
        typoCheckMessage: null,
        past: pushHistoryPatch(state.past, {
          kind: "document_replace",
          beforeDoc: beforeSnapshot,
          afterDoc: afterSnapshot,
        }),
        future: [],
      };
    }

    case "RENAME_DOCUMENT_TITLE": {
      const nextTitle = action.title.replace(/\s+/g, " ").trim();
      if (!nextTitle || nextTitle === state.document.title) {
        return state;
      }
      return {
        ...state,
        document: {
          ...state.document,
          title: nextTitle,
        },
        past: pushHistoryPatch(state.past, {
          kind: "title_rename",
          beforeTitle: state.document.title,
          afterTitle: nextTitle,
        }),
        future: [],
      };
    }

    case "SET_HOVERED_PAIR": {
      if (state.hoveredPairId === action.pairId) return state;
      return { ...state, hoveredPairId: action.pairId };
    }

    case "SET_ACTIVE_SELECTION": {
      const prev = state.activeSelection;
      const next = action.selection;
      if (prev?.pairId === next?.pairId && prev?.lang === next?.lang) {
        return state;
      }
      return { ...state, activeSelection: next };
    }

    case "USER_EDIT_SENTENCE": {
      const existing = findPairInDocument(state.document, action.pairId);
      if (!existing) return state;
      const currentText = action.lang === "en" ? existing.en : existing.zh;
      if (currentText === action.text) return state;

      const editDir = directionForEditedLanguage(action.lang);
      const oppDir = oppositeDirection(editDir);

      // Detect conflict: user started editing the OTHER side before the first side's translation finished!
      const isOppositeInFlight =
        (existing.status === "translating" &&
          existing.activeDirection === oppDir) ||
        existing.pendingDirection === oppDir;

      const entersOrStaysConflict =
        existing.status === "conflict" || isOppositeInFlight;

      const nextEnRev =
        action.lang === "en" ? existing.enRevision + 1 : existing.enRevision;
      const nextZhRev =
        action.lang === "zh" ? existing.zhRevision + 1 : existing.zhRevision;
      const nextSourceRev = action.lang === "en" ? nextEnRev : nextZhRev;

      const nextEnText = action.lang === "en" ? action.text : existing.en;
      const nextZhText = action.lang === "zh" ? action.text : existing.zh;

      const nextDoc = mapPairInDocument(state.document, action.pairId, (pair) => {
        if (entersOrStaysConflict) {
          return {
            ...pair,
            [action.lang]: action.text,
            enRevision: nextEnRev,
            zhRevision: nextZhRev,
            status: "conflict",
            activeDirection: undefined,
            activeRequestId: undefined,
            pendingDirection: undefined,
            errorMessage: undefined,
          };
        }

        return {
          ...pair,
          [action.lang]: action.text,
          enRevision: nextEnRev,
          zhRevision: nextZhRev,
          status: "idle",
          activeRequestId: undefined,
          activeDirection: undefined,
          pendingDirection: editDir,
          errorMessage: undefined,
        };
      });

      const pendingSync: PendingSyncTag | undefined = entersOrStaysConflict
        ? undefined
        : { direction: editDir, sourceRevision: nextSourceRev };

      const topPatch =
        state.past.length > 0 ? state.past[state.past.length - 1] : undefined;

      const shouldCoalesce =
        topPatch !== undefined &&
        topPatch.kind === "pair_text" &&
        topPatch.pairId === action.pairId &&
        topPatch.editedLang === action.lang &&
        (Boolean(action.isComposing) ||
          Boolean(topPatch.isComposing) ||
          (action.timestamp !== undefined &&
            topPatch.timestamp !== undefined &&
            action.timestamp - topPatch.timestamp <= EDIT_COALESCE_WINDOW_MS));

      let nextPast: HistoryPatch[];
      if (shouldCoalesce && topPatch.kind === "pair_text") {
        nextPast = [...state.past];
        nextPast[nextPast.length - 1] = {
          ...topPatch,
          after: { en: nextEnText, zh: nextZhText },
          timestamp: action.timestamp ?? topPatch.timestamp,
          isComposing: Boolean(action.isComposing),
          pendingSync,
        };
      } else {
        nextPast = pushHistoryPatch(state.past, {
          kind: "pair_text",
          pairId: action.pairId,
          editedLang: action.lang,
          before: { en: existing.en, zh: existing.zh },
          after: { en: nextEnText, zh: nextZhText },
          timestamp: action.timestamp,
          isComposing: Boolean(action.isComposing),
          pendingSync,
        });
      }

      const nextTypos = state.typoIssues.filter(
        (issue) =>
          !(issue.pairId === action.pairId && issue.lang === action.lang)
      );

      const nextRewrite =
        state.rewriteProposal &&
        state.rewriteProposal.pairId === action.pairId &&
        state.rewriteProposal.lang === action.lang
          ? null
          : state.rewriteProposal;

      return {
        ...state,
        document: nextDoc,
        typoIssues: nextTypos,
        rewriteProposal: nextRewrite,
        past: nextPast,
        future: [],
      };
    }

    case "RECORD_BATCH_RETRANSLATE_PATCH": {
      const dir = action.direction ?? "en-to-zh";
      const entries: Array<{
        pairId: string;
        before: PairTextSnapshot;
        after: PairTextSnapshot;
        pendingSync?: PendingSyncTag;
      }> = [];

      for (const pid of action.pairIds) {
        const pair = findPairInDocument(state.document, pid);
        if (!pair) continue;
        const sourceRev =
          dir === "en-to-zh" ? pair.enRevision : pair.zhRevision;
        entries.push({
          pairId: pid,
          before: { en: pair.en, zh: pair.zh },
          after: { en: pair.en, zh: pair.zh },
          pendingSync: { direction: dir, sourceRevision: sourceRev },
        });
      }

      if (entries.length === 0) return state;

      return {
        ...state,
        past: pushHistoryPatch(state.past, {
          kind: "batch_pairs_text",
          entries,
        }),
        future: [],
      };
    }

    case "START_TRANSLATION": {
      const nextDoc = mapPairInDocument(
        state.document,
        action.pairId,
        (pair) => {
          if (pair.status === "conflict" && !action.forceResolveConflict) {
            return pair;
          }

          const currentSourceRev =
            action.direction === "en-to-zh"
              ? pair.enRevision
              : pair.zhRevision;

          if (
            !action.forceResolveConflict &&
            currentSourceRev !== action.sourceRevision
          ) {
            return pair;
          }

          return {
            ...pair,
            status: "translating",
            activeDirection: action.direction,
            activeRequestId: action.requestId,
            pendingDirection: undefined,
            errorMessage: undefined,
          };
        }
      );

      return { ...state, document: nextDoc };
    }

    case "COMPLETE_TRANSLATION": {
      let appliedTargetLang: Language | null = null;
      const nextDoc = mapPairInDocument(
        state.document,
        action.pairId,
        (pair) => {
          if (pair.activeRequestId !== action.requestId) {
            return pair;
          }
          if (pair.status === "conflict") {
            return pair;
          }
          const currentSourceRev =
            action.direction === "en-to-zh"
              ? pair.enRevision
              : pair.zhRevision;
          if (currentSourceRev !== action.sourceRevision) {
            return pair;
          }

          if (action.direction === "en-to-zh") {
            appliedTargetLang = "zh";
            return {
              ...pair,
              zh: action.translatedText,
              zhRevision: pair.zhRevision + 1,
              status: "idle",
              activeDirection: undefined,
              activeRequestId: undefined,
              pendingDirection: undefined,
              errorMessage: undefined,
            };
          } else {
            appliedTargetLang = "en";
            return {
              ...pair,
              en: action.translatedText,
              enRevision: pair.enRevision + 1,
              status: "idle",
              activeDirection: undefined,
              activeRequestId: undefined,
              pendingDirection: undefined,
              errorMessage: undefined,
            };
          }
        }
      );

      if (nextDoc === state.document) return state;

      const nextTypos = appliedTargetLang
        ? state.typoIssues.filter(
            (issue) =>
              !(
                issue.pairId === action.pairId &&
                issue.lang === appliedTargetLang
              )
          )
        : state.typoIssues;

      const nextPast = backfillTranslationIntoHistory(state.past, {
        pairId: action.pairId,
        direction: action.direction,
        sourceRevision: action.sourceRevision,
        translatedText: action.translatedText,
      });

      return {
        ...state,
        document: nextDoc,
        typoIssues: nextTypos,
        past: nextPast,
      };
    }

    case "FAIL_TRANSLATION": {
      const nextDoc = mapPairInDocument(
        state.document,
        action.pairId,
        (pair) => {
          if (pair.activeRequestId !== action.requestId) {
            return pair;
          }
          if (pair.status === "conflict") {
            return pair;
          }
          return {
            ...pair,
            status: action.status,
            activeRequestId: undefined,
            pendingDirection: undefined,
            errorMessage: action.errorMessage,
          };
        }
      );
      return { ...state, document: nextDoc };
    }

    case "START_REWRITE": {
      const pair = findPairInDocument(state.document, action.pairId);
      if (!pair) return state;
      const originalText = action.lang === "en" ? pair.en : pair.zh;
      const sourceRevision =
        action.lang === "en" ? pair.enRevision : pair.zhRevision;

      return {
        ...state,
        rewriteProposal: {
          pairId: action.pairId,
          lang: action.lang,
          style: action.style,
          originalText,
          sourceRevision,
          rewrittenText: "",
          status: "loading",
          requestId: action.requestId,
        },
      };
    }

    case "COMPLETE_REWRITE": {
      if (
        !state.rewriteProposal ||
        state.rewriteProposal.requestId !== action.requestId
      ) {
        return state;
      }
      return {
        ...state,
        rewriteProposal: {
          ...state.rewriteProposal,
          rewrittenText: action.rewrittenText,
          status: "ready",
          errorMessage: undefined,
        },
      };
    }

    case "FAIL_REWRITE": {
      if (
        !state.rewriteProposal ||
        state.rewriteProposal.requestId !== action.requestId
      ) {
        return state;
      }
      return {
        ...state,
        rewriteProposal: {
          ...state.rewriteProposal,
          status: action.status,
          errorMessage: action.errorMessage,
        },
      };
    }

    case "CANCEL_REWRITE": {
      if (!state.rewriteProposal) return state;
      return { ...state, rewriteProposal: null };
    }

    case "ADOPT_REWRITE": {
      const proposal = state.rewriteProposal;
      if (!proposal || proposal.status !== "ready") return state;

      const existing = findPairInDocument(state.document, proposal.pairId);
      if (!existing) return state;

      const dir = directionForEditedLanguage(proposal.lang);
      const nextEnRev =
        proposal.lang === "en" ? existing.enRevision + 1 : existing.enRevision;
      const nextZhRev =
        proposal.lang === "zh" ? existing.zhRevision + 1 : existing.zhRevision;
      const nextSourceRev = proposal.lang === "en" ? nextEnRev : nextZhRev;

      const nextEnText =
        proposal.lang === "en" ? proposal.rewrittenText : existing.en;
      const nextZhText =
        proposal.lang === "zh" ? proposal.rewrittenText : existing.zh;

      const nextDoc = mapPairInDocument(
        state.document,
        proposal.pairId,
        (pair) => ({
          ...pair,
          [proposal.lang]: proposal.rewrittenText,
          enRevision: nextEnRev,
          zhRevision: nextZhRev,
          status: "translating",
          activeDirection: dir,
          activeRequestId: action.nextTranslationRequestId,
          pendingDirection: undefined,
          errorMessage: undefined,
        })
      );

      const nextTypos = state.typoIssues.filter(
        (issue) =>
          !(issue.pairId === proposal.pairId && issue.lang === proposal.lang)
      );

      return {
        ...state,
        document: nextDoc,
        rewriteProposal: null,
        typoIssues: nextTypos,
        past: pushHistoryPatch(state.past, {
          kind: "pair_text",
          pairId: proposal.pairId,
          editedLang: proposal.lang,
          before: { en: existing.en, zh: existing.zh },
          after: { en: nextEnText, zh: nextZhText },
          pendingSync: { direction: dir, sourceRevision: nextSourceRev },
        }),
        future: [],
      };
    }

    case "START_TYPO_CHECK": {
      return {
        ...state,
        typoCheckStatus: "checking",
        typoCheckMessage: null,
      };
    }

    case "COMPLETE_TYPO_CHECK": {
      const validIssues = action.issues.filter((issue) => {
        const livePair = findPairInDocument(state.document, issue.pairId);
        if (!livePair) return false;
        const liveText = issue.lang === "en" ? livePair.en : livePair.zh;
        return (
          liveText === issue.sourceSnapshot &&
          liveText.slice(issue.startOffset, issue.endOffset) === issue.original
        );
      });

      return {
        ...state,
        typoIssues: validIssues,
        typoCheckStatus: "idle",
        typoCheckMessage:
          validIssues.length === 0
            ? "未发现明显的英文拼写或中文错别字问题。"
            : `共标出 ${validIssues.length} 处可疑词，点击文中高亮词可逐项替换或忽略。`,
      };
    }

    case "FAIL_TYPO_CHECK": {
      return {
        ...state,
        typoCheckStatus: action.status,
        typoCheckMessage: action.message,
      };
    }

    case "IGNORE_TYPO_ISSUE": {
      return {
        ...state,
        typoIssues: state.typoIssues.filter(
          (issue) => issue.id !== action.issueId
        ),
      };
    }

    case "APPLY_TYPO_FIX": {
      const targetIssue = state.typoIssues.find(
        (item) => item.id === action.issueId && item.status === "open"
      );
      if (!targetIssue) return state;

      const livePair = findPairInDocument(state.document, targetIssue.pairId);
      if (!livePair) return state;

      const liveText =
        targetIssue.lang === "en" ? livePair.en : livePair.zh;

      if (
        liveText !== targetIssue.sourceSnapshot ||
        liveText.slice(targetIssue.startOffset, targetIssue.endOffset) !==
          targetIssue.original
      ) {
        return {
          ...state,
          typoIssues: state.typoIssues.filter(
            (item) => item.id !== targetIssue.id
          ),
        };
      }

      const updatedText =
        liveText.slice(0, targetIssue.startOffset) +
        targetIssue.suggestion +
        liveText.slice(targetIssue.endOffset);
      const lengthDelta =
        targetIssue.suggestion.length -
        (targetIssue.endOffset - targetIssue.startOffset);

      const dir = directionForEditedLanguage(targetIssue.lang);
      const nextEnRev =
        targetIssue.lang === "en"
          ? livePair.enRevision + 1
          : livePair.enRevision;
      const nextZhRev =
        targetIssue.lang === "zh"
          ? livePair.zhRevision + 1
          : livePair.zhRevision;
      const nextSourceRev = targetIssue.lang === "en" ? nextEnRev : nextZhRev;

      const nextDoc = mapPairInDocument(
        state.document,
        targetIssue.pairId,
        (pair) => ({
          ...pair,
          [targetIssue.lang]: updatedText,
          enRevision: nextEnRev,
          zhRevision: nextZhRev,
          status: "translating",
          activeDirection: dir,
          activeRequestId: action.nextTranslationRequestId,
          pendingDirection: undefined,
          errorMessage: undefined,
        })
      );

      const nextTypos: TypoIssue[] = [];
      for (const issue of state.typoIssues) {
        if (issue.id === targetIssue.id) continue;
        if (
          issue.pairId !== targetIssue.pairId ||
          issue.lang !== targetIssue.lang
        ) {
          nextTypos.push(issue);
          continue;
        }
        const overlaps =
          issue.startOffset < targetIssue.endOffset &&
          issue.endOffset > targetIssue.startOffset;
        if (overlaps) continue;

        if (issue.startOffset >= targetIssue.endOffset) {
          nextTypos.push({
            ...issue,
            sourceSnapshot: updatedText,
            startOffset: issue.startOffset + lengthDelta,
            endOffset: issue.endOffset + lengthDelta,
          });
        } else {
          nextTypos.push({
            ...issue,
            sourceSnapshot: updatedText,
          });
        }
      }

      return {
        ...state,
        document: nextDoc,
        typoIssues: nextTypos,
        past: pushHistoryPatch(state.past, {
          kind: "pair_text",
          pairId: targetIssue.pairId,
          editedLang: targetIssue.lang,
          before: { en: livePair.en, zh: livePair.zh },
          after: {
            en: targetIssue.lang === "en" ? updatedText : livePair.en,
            zh: targetIssue.lang === "zh" ? updatedText : livePair.zh,
          },
          pendingSync: { direction: dir, sourceRevision: nextSourceRev },
        }),
        future: [],
      };
    }

    case "MARK_QUEUED_MISSING_KEY": {
      const nextBlocks = state.document.blocks.map((block) => ({
        ...block,
        pairs: block.pairs.map((pair) =>
          pair.status === "queued"
            ? {
                ...pair,
                status: "missing_key" as const,
                activeDirection: pair.activeDirection ?? ("en-to-zh" as const),
                activeRequestId: undefined,
                errorMessage: action.errorMessage,
              }
            : pair
        ),
      }));
      return {
        ...state,
        document: {
          ...state.document,
          blocks: nextBlocks,
        },
      };
    }

    case "INSERT_PAIR_AFTER": {
      let patch: HistoryPatch | null = null;
      const nextBlocks = state.document.blocks.map((block, blockIndex) => {
        const idx = block.pairs.findIndex((p) => p.id === action.pairId);
        if (idx === -1) return block;
        const newPair: ExtendedSentencePair = {
          id: action.newPairId,
          en: "",
          zh: "",
          enRevision: 0,
          zhRevision: 0,
          status: "idle",
        };
        patch = {
          kind: "block_pairs_splice",
          blockId: block.id,
          blockIndex,
          blockType: block.type,
          removedEntireBlock: false,
          startIndex: idx + 1,
          beforePairs: [],
          afterPairs: [structuredClone(newPair)],
        };
        const nextPairs = [
          ...block.pairs.slice(0, idx + 1),
          newPair,
          ...block.pairs.slice(idx + 1),
        ];
        return { ...block, pairs: nextPairs };
      });
      if (!patch) return state;
      return {
        ...state,
        document: { ...state.document, blocks: nextBlocks },
        past: pushHistoryPatch(state.past, patch),
        future: [],
      };
    }

    case "SPLIT_PAIR": {
      let patch: HistoryPatch | null = null;
      const dir = directionForEditedLanguage(action.lang);

      const nextBlocks = state.document.blocks.map((block, blockIndex) => {
        const idx = block.pairs.findIndex((p) => p.id === action.pairId);
        if (idx === -1) return block;

        const orig = block.pairs[idx];
        const firstEnRev = orig.enRevision + 1;
        const firstZhRev = orig.zhRevision + 1;

        const updatedFirst: ExtendedSentencePair = {
          id: orig.id,
          en: action.lang === "en" ? action.firstSource : action.firstOpposite,
          zh: action.lang === "zh" ? action.firstSource : action.firstOpposite,
          enRevision: firstEnRev,
          zhRevision: firstZhRev,
          status:
            action.firstTranslationRequestId !== undefined
              ? "translating"
              : "idle",
          activeDirection:
            action.firstTranslationRequestId !== undefined ? dir : undefined,
          activeRequestId: action.firstTranslationRequestId,
          pendingDirection: undefined,
          errorMessage: undefined,
        };

        const createdSecond: ExtendedSentencePair = {
          id: action.newPairId,
          en:
            action.lang === "en" ? action.secondSource : action.secondOpposite,
          zh:
            action.lang === "zh" ? action.secondSource : action.secondOpposite,
          enRevision: 1,
          zhRevision: 1,
          status:
            action.secondTranslationRequestId !== undefined
              ? "translating"
              : "idle",
          activeDirection:
            action.secondTranslationRequestId !== undefined ? dir : undefined,
          activeRequestId: action.secondTranslationRequestId,
          pendingDirection: undefined,
          errorMessage: undefined,
        };

        const pendingSyncByPairId: Record<string, PendingSyncTag> = {};
        if (action.firstTranslationRequestId !== undefined) {
          pendingSyncByPairId[orig.id] = {
            direction: dir,
            sourceRevision: action.lang === "en" ? firstEnRev : firstZhRev,
          };
        }
        if (action.secondTranslationRequestId !== undefined) {
          pendingSyncByPairId[action.newPairId] = {
            direction: dir,
            sourceRevision: 1,
          };
        }

        patch = {
          kind: "block_pairs_splice",
          blockId: block.id,
          blockIndex,
          blockType: block.type,
          removedEntireBlock: false,
          startIndex: idx,
          beforePairs: [sanitizePairForHistorySnapshot(orig)],
          afterPairs: [
            sanitizePairForHistorySnapshot(updatedFirst),
            sanitizePairForHistorySnapshot(createdSecond),
          ],
          pendingSyncByPairId,
        };

        const nextPairs = [
          ...block.pairs.slice(0, idx),
          updatedFirst,
          createdSecond,
          ...block.pairs.slice(idx + 1),
        ];
        return { ...block, pairs: nextPairs };
      });

      if (!patch) return state;

      return {
        ...state,
        document: { ...state.document, blocks: nextBlocks },
        typoIssues: state.typoIssues.filter((i) => i.pairId !== action.pairId),
        rewriteProposal:
          state.rewriteProposal?.pairId === action.pairId
            ? null
            : state.rewriteProposal,
        past: pushHistoryPatch(state.past, patch),
        future: [],
      };
    }

    case "MERGE_PAIR_WITH_NEXT": {
      let mergedSecondId: string | null = null;
      let patch: HistoryPatch | null = null;

      const nextBlocks = state.document.blocks.map((block, blockIndex) => {
        const idx = block.pairs.findIndex((p) => p.id === action.pairId);
        if (idx === -1 || idx + 1 >= block.pairs.length) return block;
        const first = block.pairs[idx];
        const second = block.pairs[idx + 1];
        mergedSecondId = second.id;

        const combinedEn = [first.en.trim(), second.en.trim()]
          .filter(Boolean)
          .join(" ");
        const combinedZh = [first.zh.trim(), second.zh.trim()]
          .filter(Boolean)
          .join("");

        const mergedPair: ExtendedSentencePair = {
          id: first.id,
          en: combinedEn,
          zh: combinedZh,
          enRevision: first.enRevision + 1,
          zhRevision: first.zhRevision + 1,
          status: "idle",
          activeDirection: undefined,
          activeRequestId: undefined,
          pendingDirection: undefined,
          errorMessage: undefined,
        };

        patch = {
          kind: "block_pairs_splice",
          blockId: block.id,
          blockIndex,
          blockType: block.type,
          removedEntireBlock: false,
          startIndex: idx,
          beforePairs: [
            sanitizePairForHistorySnapshot(first),
            sanitizePairForHistorySnapshot(second),
          ],
          afterPairs: [sanitizePairForHistorySnapshot(mergedPair)],
        };

        const nextPairs = [
          ...block.pairs.slice(0, idx),
          mergedPair,
          ...block.pairs.slice(idx + 2),
        ];
        return { ...block, pairs: nextPairs };
      });

      if (!mergedSecondId || !patch) return state;

      const nextTypos = state.typoIssues.filter(
        (i) => i.pairId !== action.pairId && i.pairId !== mergedSecondId
      );
      const nextRewrite =
        state.rewriteProposal &&
        (state.rewriteProposal.pairId === action.pairId ||
          state.rewriteProposal.pairId === mergedSecondId)
          ? null
          : state.rewriteProposal;

      return {
        ...state,
        document: { ...state.document, blocks: nextBlocks },
        typoIssues: nextTypos,
        rewriteProposal: nextRewrite,
        past: pushHistoryPatch(state.past, patch),
        future: [],
      };
    }

    case "DELETE_PAIR": {
      let totalPairs = 0;
      for (const b of state.document.blocks) {
        totalPairs += b.pairs.length;
      }
      if (totalPairs <= 1) return state;

      let patch: HistoryPatch | null = null;
      const nextBlocks: ExtendedDocumentBlock[] = [];

      state.document.blocks.forEach((block, blockIndex) => {
        const idx = block.pairs.findIndex((p) => p.id === action.pairId);
        if (idx === -1) {
          nextBlocks.push(block);
          return;
        }

        const deletedPair = block.pairs[idx];
        const remainingPairs = block.pairs.filter(
          (p) => p.id !== action.pairId
        );
        const removedEntireBlock = remainingPairs.length === 0;

        patch = {
          kind: "block_pairs_splice",
          blockId: block.id,
          blockIndex,
          blockType: block.type,
          removedEntireBlock,
          startIndex: idx,
          beforePairs: [sanitizePairForHistorySnapshot(deletedPair)],
          afterPairs: [],
        };

        if (!removedEntireBlock) {
          nextBlocks.push({
            ...block,
            pairs: remainingPairs,
          });
        }
      });

      if (!patch || nextBlocks.length === 0) return state;

      return {
        ...state,
        document: { ...state.document, blocks: nextBlocks },
        typoIssues: state.typoIssues.filter((i) => i.pairId !== action.pairId),
        rewriteProposal:
          state.rewriteProposal?.pairId === action.pairId
            ? null
            : state.rewriteProposal,
        past: pushHistoryPatch(state.past, patch),
        future: [],
      };
    }

    case "UNDO": {
      if (state.past.length === 0) return state;
      const patch = state.past[state.past.length - 1];
      const nextPast = state.past.slice(0, -1);
      const nextDoc = applyHistoryPatch(state.document, patch, "undo");
      if (nextDoc === state.document) return state;

      return {
        ...state,
        document: nextDoc,
        rewriteProposal: null,
        typoIssues: filterValidTyposForDoc(state.typoIssues, nextDoc),
        past: nextPast,
        future: pushHistoryPatch(state.future, patch),
      };
    }

    case "REDO": {
      if (state.future.length === 0) return state;
      const patch = state.future[state.future.length - 1];
      const nextFuture = state.future.slice(0, -1);
      const nextDoc = applyHistoryPatch(state.document, patch, "redo");
      if (nextDoc === state.document) return state;

      return {
        ...state,
        document: nextDoc,
        rewriteProposal: null,
        typoIssues: filterValidTyposForDoc(state.typoIssues, nextDoc),
        past: pushHistoryPatch(state.past, patch),
        future: nextFuture,
      };
    }

    default:
      return state;
  }
}
