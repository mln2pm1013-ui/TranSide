import type { ExtendedSentencePair } from "./editorState";
import type { GlossaryEntry, GlossaryTermPair, Language } from "./types";

export interface GlossaryMismatch {
  entryId: string;
  en: string;
  zh: string;
}

export function escapeRegExp(raw: string): string {
  return raw.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

/**
 * Generates bidirectional English singular/plural surface forms for the final word
 * of a glossary term (e.g. "thermocouples" <-> "thermocouple", "battery" <-> "batteries",
 * "calibration log" <-> "calibration logs") while leaving special symbols like "C++" or ".NET" intact.
 */
export function buildEnglishTermVariants(term: string): string[] {
  const cleaned = term.replace(/\s+/g, " ").trim();
  if (!cleaned) return [];

  const seen = new Set<string>([cleaned.toLowerCase()]);
  const variants: string[] = [cleaned];

  const addVariant = (candidate: string) => {
    const c = candidate.trim();
    if (!c) return;
    const key = c.toLowerCase();
    if (!seen.has(key)) {
      seen.add(key);
      variants.push(c);
    }
  };

  const match = cleaned.match(/^([\s\S]*?)([A-Za-z]{3,})$/);
  if (!match) {
    return variants;
  }

  const prefix = match[1];
  const word = match[2];
  const lower = word.toLowerCase();

  // Plural -> Singular candidates
  if (lower.endsWith("ies") && word.length >= 4) {
    addVariant(`${prefix}${word.slice(0, -3)}y`);
  } else if (
    (lower.endsWith("ses") ||
      lower.endsWith("xes") ||
      lower.endsWith("zes") ||
      lower.endsWith("ches") ||
      lower.endsWith("shes")) &&
    word.length >= 4
  ) {
    addVariant(`${prefix}${word.slice(0, -2)}`);
    addVariant(`${prefix}${word.slice(0, -1)}`);
  } else if (
    lower.endsWith("s") &&
    !lower.endsWith("ss") &&
    !lower.endsWith("us") &&
    !lower.endsWith("is")
  ) {
    addVariant(`${prefix}${word.slice(0, -1)}`);
    if (lower.endsWith("es") && word.length >= 4) {
      addVariant(`${prefix}${word.slice(0, -2)}`);
    }
  }

  // Singular -> Plural candidates
  if (!lower.endsWith("s")) {
    if (lower.endsWith("y") && !/[aeiou]y$/.test(lower)) {
      addVariant(`${prefix}${word.slice(0, -1)}ies`);
    } else if (
      lower.endsWith("x") ||
      lower.endsWith("z") ||
      lower.endsWith("ch") ||
      lower.endsWith("sh")
    ) {
      addVariant(`${prefix}${word}es`);
    } else {
      addVariant(`${prefix}${word}s`);
    }
  } else if (lower.endsWith("ss")) {
    addVariant(`${prefix}${word}es`);
  }

  return variants;
}

const regexPatternCache = new Map<string, RegExp | null>();

function getCompiledEnglishTermRegex(enTerm: string): RegExp | null {
  const key = enTerm.replace(/\s+/g, " ").trim().toLowerCase();
  if (!key) return null;
  if (regexPatternCache.has(key)) {
    return regexPatternCache.get(key) ?? null;
  }

  try {
    const variants = buildEnglishTermVariants(enTerm);
    const patterns = variants.map((variant) => {
      const body = variant
        .split(/\s+/)
        .map((tok) => escapeRegExp(tok))
        .join("\\s+");
      return `(?<![A-Za-z0-9_])${body}(?![A-Za-z0-9_])`;
    });

    const compiled = new RegExp(`(?:${patterns.join("|")})`, "i");
    regexPatternCache.set(key, compiled);
    return compiled;
  } catch {
    regexPatternCache.set(key, null);
    return null;
  }
}

export function matchesEnglishTerm(
  enSentence: string,
  enTerm: string
): boolean {
  const normalizedSentence = enSentence.replace(/\s+/g, " ").trim();
  const normalizedTerm = enTerm.replace(/\s+/g, " ").trim();
  if (!normalizedSentence || !normalizedTerm) return false;

  const regex = getCompiledEnglishTermRegex(normalizedTerm);
  if (regex) {
    try {
      return regex.test(normalizedSentence);
    } catch {
      // fallback below
    }
  }
  return normalizedSentence
    .toLowerCase()
    .includes(normalizedTerm.toLowerCase());
}

export function matchesChineseTerm(
  zhSentence: string,
  zhTerm: string
): boolean {
  const normalizedSentence = zhSentence.replace(/\s+/g, "");
  const normalizedTerm = zhTerm.replace(/\s+/g, "");
  if (!normalizedSentence || !normalizedTerm) return false;
  return normalizedSentence
    .toLowerCase()
    .includes(normalizedTerm.toLowerCase());
}

let cachedGlossarySignature = "";
let pairMismatchWeakCache = new WeakMap<
  ExtendedSentencePair,
  GlossaryMismatch[]
>();

function computeGlossarySignature(entries: GlossaryEntry[]): string {
  const parts: string[] = [];
  for (const e of entries) {
    if (e.enabled && e.en.trim() && e.zh.trim()) {
      parts.push(`${e.id}\0${e.en.trim()}\0${e.zh.trim()}`);
    }
  }
  return parts.join("\n");
}

/**
 * Checks a settled sentence pair (`status === "idle"`, both sides non-empty) for enabled
 * glossary terms present in English but missing in Chinese.
 * Uses a signature-invalidated WeakMap so untouched rows cost O(1) during typing.
 */
export function detectPairGlossaryMismatches(
  pair: ExtendedSentencePair,
  entries: GlossaryEntry[],
  ignoredEntryIds?: ReadonlySet<string>
): GlossaryMismatch[] {
  if (
    pair.status !== "idle" ||
    !pair.en.trim() ||
    !pair.zh.trim() ||
    entries.length === 0
  ) {
    return [];
  }

  const sig = computeGlossarySignature(entries);
  if (!sig) return [];

  if (sig !== cachedGlossarySignature) {
    cachedGlossarySignature = sig;
    pairMismatchWeakCache = new WeakMap();
  }

  let baseMismatches = pairMismatchWeakCache.get(pair);
  if (!baseMismatches) {
    baseMismatches = [];
    for (const entry of entries) {
      if (!entry.enabled) continue;
      const en = entry.en.trim();
      const zh = entry.zh.trim();
      if (!en || !zh) continue;
      if (matchesEnglishTerm(pair.en, en) && !matchesChineseTerm(pair.zh, zh)) {
        baseMismatches.push({
          entryId: entry.id,
          en,
          zh,
        });
      }
    }
    pairMismatchWeakCache.set(pair, baseMismatches);
  }

  if (!ignoredEntryIds || ignoredEntryIds.size === 0) {
    return baseMismatches;
  }

  return baseMismatches.filter((m) => !ignoredEntryIds.has(m.entryId));
}

/**
 * Prioritizes glossary terms that actually appear in `sourceText` first (using stem-aware
 * English boundary matching or Chinese substring matching), filling up to `fallbackCap`
 * general terms when fewer terms match so large glossaries (e.g. 200+ entries) never
 * drop matched terms or overflow prompt tokens.
 */
export function selectPrioritizedGlossary(
  sourceText: string,
  sourceLang: Language,
  glossary: GlossaryTermPair[],
  options?: { maxMatched?: number; fallbackCap?: number }
): GlossaryTermPair[] {
  if (!glossary || glossary.length === 0) return [];
  const maxMatched = options?.maxMatched ?? 40;
  const fallbackCap = options?.fallbackCap ?? 25;

  const matched: GlossaryTermPair[] = [];
  const unmatched: GlossaryTermPair[] = [];

  for (const item of glossary) {
    const isHit =
      sourceLang === "en"
        ? matchesEnglishTerm(sourceText, item.en)
        : matchesChineseTerm(sourceText, item.zh);
    if (isHit) {
      matched.push(item);
    } else if (unmatched.length < fallbackCap) {
      unmatched.push(item);
    }
  }

  if (matched.length >= maxMatched) {
    return matched.slice(0, maxMatched);
  }
  if (matched.length > 0) {
    const remainingSlots = Math.max(0, Math.min(fallbackCap, maxMatched) - matched.length);
    return [...matched, ...unmatched.slice(0, remainingSlots)];
  }
  return unmatched.slice(0, fallbackCap);
}

const HEADER_EN_TOKENS = new Set([
  "en",
  "english",
  "source",
  "term",
  "英文",
  "英语",
  "原文",
  "英文术语",
]);
const HEADER_ZH_TOKENS = new Set([
  "zh",
  "chinese",
  "target",
  "translation",
  "中文",
  "汉语",
  "译文",
  "中文译法",
  "锁定中文译法",
]);

function splitSimpleCsvPair(line: string): [string, string] | null {
  // Handles `"term, inc.", "译名"` or `term, 译名`
  const quoted = line.match(
    /^\s*(?:"([^"]+)"|'([^']+)'|([^,]+?))\s*[,，]\s*(?:"([^"]+)"|'([^']+)'|(.+?))\s*$/
  );
  if (!quoted) return null;
  const left = (quoted[1] ?? quoted[2] ?? quoted[3] ?? "").trim();
  const right = (quoted[4] ?? quoted[5] ?? quoted[6] ?? "").trim();
  if (!left || !right) return null;
  return [left, right];
}

/**
 * Parses bulk glossary entries from Excel/TSV copy-paste (`en\tzh`), CSV (`en,zh`),
 * arrow/equals notation (`en -> zh`, `en → zh`, `en = zh`), or JSON array/object.
 */
export function parseBulkGlossaryInput(rawInput: string): GlossaryTermPair[] {
  const cleaned = rawInput.replace(/^\uFEFF/, "").trim();
  if (!cleaned) return [];

  const deduped = new Map<string, GlossaryTermPair>();
  const recordPair = (rawEn: unknown, rawZh: unknown) => {
    if (typeof rawEn !== "string" || typeof rawZh !== "string") return;
    const en = rawEn.replace(/\s+/g, " ").trim().slice(0, 120);
    const zh = rawZh.replace(/\s+/g, " ").trim().slice(0, 120);
    if (!en || !zh) return;
    if (
      HEADER_EN_TOKENS.has(en.toLowerCase()) &&
      HEADER_ZH_TOKENS.has(zh.toLowerCase())
    ) {
      return;
    }
    deduped.set(en.toLowerCase(), { en, zh });
  };

  // 1) Try JSON array or key-value map first if input starts with '[' or '{'
  if (cleaned.startsWith("[") || cleaned.startsWith("{")) {
    try {
      const parsed = JSON.parse(cleaned) as unknown;
      if (Array.isArray(parsed)) {
        for (const item of parsed.slice(0, 500)) {
          if (item && typeof item === "object") {
            const rec = item as Record<string, unknown>;
            recordPair(
              rec.en ?? rec.source ?? rec.term,
              rec.zh ?? rec.target ?? rec.translation
            );
          }
        }
        return Array.from(deduped.values());
      }
      if (parsed && typeof parsed === "object") {
        for (const [k, v] of Object.entries(
          parsed as Record<string, unknown>
        ).slice(0, 500)) {
          recordPair(k, v);
        }
        return Array.from(deduped.values());
      }
    } catch {
      // Fall through to line-by-line parsing
    }
  }

  // 2) Line-by-line TSV / arrow / equals / CSV parsing
  const lines = cleaned.split(/\r?\n/);
  for (const rawLine of lines) {
    if (deduped.size >= 500) break;
    const line = rawLine.trim();
    if (!line || line.startsWith("#") || line.startsWith("//")) continue;

    // Priority A: Tab-separated (Excel / Google Sheets copy-paste)
    if (line.includes("\t")) {
      const parts = line
        .split("\t")
        .map((s) => s.trim())
        .filter(Boolean);
      if (parts.length >= 2) {
        recordPair(parts[0], parts[1]);
        continue;
      }
    }

    // Priority B: Explicit arrow or equals (`->`, `→`, `=>`, `=`)
    const arrowMatch = line.match(/^(.+?)\s*(?:->|→|=>|=)\s*(.+)$/);
    if (arrowMatch) {
      recordPair(arrowMatch[1], arrowMatch[2]);
      continue;
    }

    // Priority C: CSV comma
    const csvPair = splitSimpleCsvPair(line);
    if (csvPair) {
      recordPair(csvPair[0], csvPair[1]);
    }
  }

  return Array.from(deduped.values());
}

export function formatGlossaryAsTsv(entries: GlossaryEntry[]): string {
  const header = "en\tzh";
  const rows = entries
    .filter((e) => e.en.trim() && e.zh.trim())
    .map((e) => `${e.en.replace(/\t+/g, " ").trim()}\t${e.zh.replace(/\t+/g, " ").trim()}`);
  return [header, ...rows].join("\n");
}
