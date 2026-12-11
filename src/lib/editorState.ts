import type {
  ActiveSelection,
  BilingualDocument,
  Language,
  PairTranslationStatus,
  RewriteProposal,
  RewriteStyle,
  SentencePair,
  TranslationDirection,
  TypoIssue,
} from "./types";

export interface ExtendedSentencePair extends SentencePair {
  /** Set while user is actively typing / debouncing / IME-composing before request fires */
  pendingDirection?: TranslationDirection;
}

export interface ExtendedDocumentBlock {
  id: string;
  type: BilingualDocument["blocks"][number]["type"];
  pairs: ExtendedSentencePair[];
}

export interface ExtendedBilingualDocument
  extends Omit<BilingualDocument, "blocks"> {
  blocks: ExtendedDocumentBlock[];
}

export interface EditorState {
  document: ExtendedBilingualDocument;
  hoveredPairId: string | null;
  activeSelection: ActiveSelection | null;
  rewriteProposal: RewriteProposal | null;
  typoIssues: TypoIssue[];
  typoCheckStatus: "idle" | "checking" | "error" | "missing_key";
  typoCheckMessage: string | null;
}

export type EditorAction =
  | { type: "LOAD_DOCUMENT"; document: BilingualDocument }
  | { type: "SET_HOVERED_PAIR"; pairId: string | null }
  | { type: "SET_ACTIVE_SELECTION"; selection: ActiveSelection | null }
  | {
      type: "USER_EDIT_SENTENCE";
      pairId: string;
      lang: Language;
      text: string;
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
      type: "MERGE_PAIR_WITH_NEXT";
      pairId: string;
    }
  | {
      type: "DELETE_PAIR";
      pairId: string;
    };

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

export function editorReducer(
  state: EditorState,
  action: EditorAction
): EditorState {
  switch (action.type) {
    case "LOAD_DOCUMENT": {
      return {
        document: structuredClone(action.document) as ExtendedBilingualDocument,
        hoveredPairId: null,
        activeSelection: null,
        rewriteProposal: null,
        typoIssues: [],
        typoCheckStatus: "idle",
        typoCheckMessage: null,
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
      const currentText =
        action.lang === "en" ? existing.en : existing.zh;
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

      const nextDoc = mapPairInDocument(
        state.document,
        action.pairId,
        (pair) => {
          const nextEnRev =
            action.lang === "en" ? pair.enRevision + 1 : pair.enRevision;
          const nextZhRev =
            action.lang === "zh" ? pair.zhRevision + 1 : pair.zhRevision;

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
            // Immediately invalidate any previous in-flight request for this pair so stale responses can never commit
            activeRequestId: undefined,
            activeDirection: undefined,
            pendingDirection: editDir,
            errorMessage: undefined,
          };
        }
      );

      // Invalidate any stale typo suggestions for this specific edited sentence
      const nextTypos = state.typoIssues.filter(
        (issue) =>
          !(issue.pairId === action.pairId && issue.lang === action.lang)
      );

      // Clear rewrite proposal if user manually modified the same sentence being rewritten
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
      };
    }

    case "START_TRANSLATION": {
      const nextDoc = mapPairInDocument(
        state.document,
        action.pairId,
        (pair) => {
          // Do not let an automatic timer override an active conflict unless user explicitly clicked conflict resolution
          if (pair.status === "conflict" && !action.forceResolveConflict) {
            return pair;
          }

          const currentSourceRev =
            action.direction === "en-to-zh"
              ? pair.enRevision
              : pair.zhRevision;

          // If source moved ahead since timer was scheduled, ignore stale start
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
          // Strict concurrency & conflict guards:
          // 1. Must match the single activeRequestId
          if (pair.activeRequestId !== action.requestId) {
            return pair;
          }
          // 2. Never overwrite a row in conflict
          if (pair.status === "conflict") {
            return pair;
          }
          // 3. Source revision must still match what was translated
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

      // Remove any old typo markers on the newly updated target language sentence
      const nextTypos = appliedTargetLang
        ? state.typoIssues.filter(
            (issue) =>
              !(
                issue.pairId === action.pairId &&
                issue.lang === appliedTargetLang
              )
          )
        : state.typoIssues;

      return {
        ...state,
        document: nextDoc,
        typoIssues: nextTypos,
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
            // Preserve activeDirection so "重试" knows which direction to retry!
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

      const dir = directionForEditedLanguage(proposal.lang);
      const nextDoc = mapPairInDocument(
        state.document,
        proposal.pairId,
        (pair) => {
          const nextEnRev =
            proposal.lang === "en" ? pair.enRevision + 1 : pair.enRevision;
          const nextZhRev =
            proposal.lang === "zh" ? pair.zhRevision + 1 : pair.zhRevision;

          return {
            ...pair,
            [proposal.lang]: proposal.rewrittenText,
            enRevision: nextEnRev,
            zhRevision: nextZhRev,
            status: "translating",
            activeDirection: dir,
            activeRequestId: action.nextTranslationRequestId,
            pendingDirection: undefined,
            errorMessage: undefined,
          };
        }
      );

      // Adopting rewrite replaces sentence text -> invalidate old typo markers on that sentence
      const nextTypos = state.typoIssues.filter(
        (issue) =>
          !(issue.pairId === proposal.pairId && issue.lang === proposal.lang)
      );

      return {
        ...state,
        document: nextDoc,
        rewriteProposal: null,
        typoIssues: nextTypos,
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
      // Only attach issues whose sourceSnapshot STILL matches the live sentence text in the editor!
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

      // Guard: if the user already manually modified this sentence, reject applying stale typo suggestion!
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

      const nextDoc = mapPairInDocument(
        state.document,
        targetIssue.pairId,
        (pair) => {
          const nextEnRev =
            targetIssue.lang === "en" ? pair.enRevision + 1 : pair.enRevision;
          const nextZhRev =
            targetIssue.lang === "zh" ? pair.zhRevision + 1 : pair.zhRevision;

          return {
            ...pair,
            [targetIssue.lang]: updatedText,
            enRevision: nextEnRev,
            zhRevision: nextZhRev,
            status: "translating",
            activeDirection: dir,
            activeRequestId: action.nextTranslationRequestId,
            pendingDirection: undefined,
            errorMessage: undefined,
          };
        }
      );

      // Update remaining sibling open typo issues on the same sentence so multi-typo sentences can be fixed item by item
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
        // Check for overlap with replaced span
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
                activeDirection: "en-to-zh" as const,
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
      let inserted = false;
      const nextBlocks = state.document.blocks.map((block) => {
        const idx = block.pairs.findIndex((p) => p.id === action.pairId);
        if (idx === -1) return block;
        inserted = true;
        const newPair: ExtendedSentencePair = {
          id: action.newPairId,
          en: "",
          zh: "",
          enRevision: 0,
          zhRevision: 0,
          status: "idle",
        };
        const nextPairs = [
          ...block.pairs.slice(0, idx + 1),
          newPair,
          ...block.pairs.slice(idx + 1),
        ];
        return { ...block, pairs: nextPairs };
      });
      if (!inserted) return state;
      return {
        ...state,
        document: { ...state.document, blocks: nextBlocks },
      };
    }

    case "MERGE_PAIR_WITH_NEXT": {
      let mergedSecondId: string | null = null;
      const nextBlocks = state.document.blocks.map((block) => {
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

        const nextPairs = [
          ...block.pairs.slice(0, idx),
          mergedPair,
          ...block.pairs.slice(idx + 2),
        ];
        return { ...block, pairs: nextPairs };
      });

      if (!mergedSecondId) return state;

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
      };
    }

    case "DELETE_PAIR": {
      let totalPairs = 0;
      for (const b of state.document.blocks) {
        totalPairs += b.pairs.length;
      }
      if (totalPairs <= 1) return state;

      let removed = false;
      const nextBlocks = state.document.blocks
        .map((block) => {
          if (!block.pairs.some((p) => p.id === action.pairId)) return block;
          removed = true;
          return {
            ...block,
            pairs: block.pairs.filter((p) => p.id !== action.pairId),
          };
        })
        .filter((block) => block.pairs.length > 0);

      if (!removed) return state;

      return {
        ...state,
        document: { ...state.document, blocks: nextBlocks },
        typoIssues: state.typoIssues.filter((i) => i.pairId !== action.pairId),
        rewriteProposal:
          state.rewriteProposal?.pairId === action.pairId
            ? null
            : state.rewriteProposal,
      };
    }

    default:
      return state;
  }
}
