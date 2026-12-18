import type {
  ExtendedBilingualDocument,
  ExtendedSentencePair,
} from "./editorState";
import { createSampleDocument } from "./sampleDocument";
import type {
  BilingualDocument,
  BlockType,
  DocumentBlock,
  PairTranslationStatus,
  SentencePair,
  TranslationDirection,
} from "./types";

export const STORAGE_KEY_WORKSPACE_DRAFT = "transide_workspace_draft_v3";

export interface SerializedWorkspaceDraft {
  version: 3;
  savedAt: number;
  document: BilingualDocument;
}

const VALID_BLOCK_TYPES = new Set<BlockType>([
  "heading-1",
  "heading-2",
  "heading-3",
  "paragraph",
]);

const VALID_PAIR_STATUSES = new Set<PairTranslationStatus>([
  "idle",
  "queued",
  "translating",
  "conflict",
  "error",
  "missing_key",
]);

let cachedBaselineSample: BilingualDocument | null = null;

function getBaselineSample(): BilingualDocument {
  if (!cachedBaselineSample) {
    cachedBaselineSample = createSampleDocument();
  }
  return cachedBaselineSample;
}

/**
 * Returns true ONLY if `doc` still matches the unmodified built-in sample document
 * (including title, block structure, and every sentence pair's text).
 * If the user modified even a single character or renamed the title on the sample,
 * this returns false so their edits are protected by draft persistence.
 */
export function isEquivalentToInitialSample(
  doc: BilingualDocument | ExtendedBilingualDocument
): boolean {
  const sample = getBaselineSample();
  if (!doc.isSample) return false;
  if (doc.title !== sample.title) return false;
  if (doc.blocks.length !== sample.blocks.length) return false;

  for (let b = 0; b < sample.blocks.length; b++) {
    const db = doc.blocks[b];
    const sb = sample.blocks[b];
    if (db.type !== sb.type || db.pairs.length !== sb.pairs.length) {
      return false;
    }
    for (let p = 0; p < sb.pairs.length; p++) {
      const dp = db.pairs[p];
      const sp = sb.pairs[p];
      if (dp.id !== sp.id || dp.en !== sp.en || dp.zh !== sp.zh) {
        return false;
      }
    }
  }
  return true;
}

export function isUntouchedBlankDocument(
  doc: BilingualDocument | ExtendedBilingualDocument
): boolean {
  if (doc.isSample) return false;
  if (doc.title !== "未命名双语文稿") return false;
  if (doc.blocks.length !== 1) return false;
  const pairs = doc.blocks[0].pairs;
  if (pairs.length !== 1) return false;
  return pairs[0].en.trim() === "" && pairs[0].zh.trim() === "";
}

export function shouldPersistDraftDocument(
  doc: BilingualDocument | ExtendedBilingualDocument
): boolean {
  return !isEquivalentToInitialSample(doc) && !isUntouchedBlankDocument(doc);
}

function normalizePairForDraftPersistence(
  pair: ExtendedSentencePair | SentencePair
): SentencePair {
  const ext = pair as ExtendedSentencePair;
  const inferredDir: TranslationDirection =
    ext.pendingDirection ??
    pair.activeDirection ??
    (pair.zh.trim() && !pair.en.trim() ? "zh-to-en" : "en-to-zh");

  const sourceHasText =
    inferredDir === "en-to-zh"
      ? pair.en.trim().length > 0
      : pair.zh.trim().length > 0;

  let nextStatus: PairTranslationStatus = pair.status;
  let nextDirection: TranslationDirection | undefined = pair.activeDirection;

  if (
    pair.status === "translating" ||
    pair.status === "missing_key" ||
    pair.status === "queued" ||
    ext.pendingDirection !== undefined
  ) {
    if (sourceHasText) {
      nextStatus = "queued";
      nextDirection = inferredDir;
    } else {
      nextStatus = "idle";
      nextDirection = undefined;
    }
  } else if (pair.status === "conflict") {
    nextStatus = "conflict";
    nextDirection = undefined;
  } else if (pair.status === "error") {
    nextStatus = "error";
    nextDirection = inferredDir;
  } else {
    nextStatus = "idle";
    nextDirection = undefined;
  }

  const clean: SentencePair = {
    id: pair.id,
    en: pair.en,
    zh: pair.zh,
    enRevision: Number.isFinite(pair.enRevision) ? pair.enRevision : 0,
    zhRevision: Number.isFinite(pair.zhRevision) ? pair.zhRevision : 0,
    status: nextStatus,
  };
  if (nextDirection) {
    clean.activeDirection = nextDirection;
  }
  if (nextStatus === "error" && pair.errorMessage) {
    clean.errorMessage = pair.errorMessage;
  }
  return clean;
}

/**
 * Serializes ONLY workspace document text and queue state (never API keys or undo history).
 * In-flight `translating`, `missing_key`, and debouncing `pendingDirection` rows are
 * deterministically converted to `status: "queued"` while preserving `activeDirection`.
 */
export function serializeWorkspaceDraft(
  doc: BilingualDocument | ExtendedBilingualDocument
): string {
  const cleanBlocks: DocumentBlock[] = doc.blocks
    .map((block) => ({
      id: block.id,
      type: block.type,
      pairs: block.pairs.map((p) => normalizePairForDraftPersistence(p)),
    }))
    .filter((b) => b.pairs.length > 0);

  const payload: SerializedWorkspaceDraft = {
    version: 3,
    savedAt: Date.now(),
    document: {
      id: doc.id,
      title: doc.title,
      sourceLabel: doc.sourceLabel,
      isSample: Boolean(doc.isSample),
      blocks: cleanBlocks,
    },
  };

  return JSON.stringify(payload);
}

/**
 * Validates and deserializes a saved workspace draft, returning `null` on corrupt
 * JSON, invalid schema, or unmodified sample/blank documents.
 */
export function deserializeWorkspaceDraft(
  raw: string | null
): BilingualDocument | null {
  if (!raw || typeof raw !== "string") return null;

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return null;
  }

  if (!parsed || typeof parsed !== "object") return null;
  const envelope = parsed as Record<string, unknown>;
  if (envelope.version !== 3) return null;

  const rawDoc = envelope.document;
  if (!rawDoc || typeof rawDoc !== "object") return null;
  const docObj = rawDoc as Record<string, unknown>;

  if (
    typeof docObj.id !== "string" ||
    !docObj.id ||
    typeof docObj.title !== "string" ||
    typeof docObj.sourceLabel !== "string" ||
    !Array.isArray(docObj.blocks) ||
    docObj.blocks.length === 0
  ) {
    return null;
  }

  const blocks: DocumentBlock[] = [];
  const seenPairIds = new Set<string>();

  for (const rawBlock of docObj.blocks) {
    if (!rawBlock || typeof rawBlock !== "object") return null;
    const bObj = rawBlock as Record<string, unknown>;
    if (
      typeof bObj.id !== "string" ||
      !bObj.id ||
      typeof bObj.type !== "string" ||
      !VALID_BLOCK_TYPES.has(bObj.type as BlockType) ||
      !Array.isArray(bObj.pairs)
    ) {
      return null;
    }

    const pairs: SentencePair[] = [];
    for (const rawPair of bObj.pairs) {
      if (!rawPair || typeof rawPair !== "object") return null;
      const pObj = rawPair as Record<string, unknown>;
      if (
        typeof pObj.id !== "string" ||
        !pObj.id ||
        seenPairIds.has(pObj.id) ||
        typeof pObj.en !== "string" ||
        typeof pObj.zh !== "string"
      ) {
        return null;
      }
      seenPairIds.add(pObj.id);

      const rawStatus = pObj.status;
      if (
        typeof rawStatus !== "string" ||
        !VALID_PAIR_STATUSES.has(rawStatus as PairTranslationStatus)
      ) {
        return null;
      }

      const rawDir = pObj.activeDirection;
      const validDir: TranslationDirection | undefined =
        rawDir === "en-to-zh" || rawDir === "zh-to-en" ? rawDir : undefined;

      const normalized = normalizePairForDraftPersistence({
        id: pObj.id,
        en: pObj.en,
        zh: pObj.zh,
        enRevision:
          typeof pObj.enRevision === "number" && Number.isFinite(pObj.enRevision)
            ? pObj.enRevision
            : 0,
        zhRevision:
          typeof pObj.zhRevision === "number" && Number.isFinite(pObj.zhRevision)
            ? pObj.zhRevision
            : 0,
        status: rawStatus as PairTranslationStatus,
        activeDirection: validDir,
        errorMessage:
          typeof pObj.errorMessage === "string" ? pObj.errorMessage : undefined,
      });
      pairs.push(normalized);
    }

    if (pairs.length > 0) {
      blocks.push({
        id: bObj.id,
        type: bObj.type as BlockType,
        pairs,
      });
    }
  }

  if (blocks.length === 0) return null;

  const hydratedDoc: BilingualDocument = {
    id: docObj.id,
    title: docObj.title.trim() || "未命名双语文稿",
    sourceLabel: docObj.sourceLabel,
    isSample: Boolean(docObj.isSample),
    blocks,
  };

  if (!shouldPersistDraftDocument(hydratedDoc)) {
    return null;
  }

  return hydratedDoc;
}

export function saveDraftToLocalStorage(
  doc: BilingualDocument | ExtendedBilingualDocument
): { saved: boolean; quotaExceeded?: boolean } {
  if (typeof window === "undefined") return { saved: false };

  try {
    if (!shouldPersistDraftDocument(doc)) {
      window.localStorage.removeItem(STORAGE_KEY_WORKSPACE_DRAFT);
      return { saved: false };
    }
    const serialized = serializeWorkspaceDraft(doc);
    window.localStorage.setItem(STORAGE_KEY_WORKSPACE_DRAFT, serialized);
    return { saved: true };
  } catch (err) {
    const isQuota =
      err instanceof DOMException &&
      (err.name === "QuotaExceededError" ||
        err.name === "NS_ERROR_DOM_QUOTA_REACHED");
    return { saved: false, quotaExceeded: isQuota };
  }
}

export function loadDraftFromLocalStorage(): BilingualDocument | null {
  if (typeof window === "undefined") return null;
  try {
    const raw = window.localStorage.getItem(STORAGE_KEY_WORKSPACE_DRAFT);
    return deserializeWorkspaceDraft(raw);
  } catch {
    return null;
  }
}

export function clearDraftFromLocalStorage(): void {
  if (typeof window === "undefined") return;
  try {
    window.localStorage.removeItem(STORAGE_KEY_WORKSPACE_DRAFT);
  } catch {
    // ignore storage restrictions
  }
}
