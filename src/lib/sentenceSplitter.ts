import type { Language } from "./types";

/**
 * Precision English & Chinese sentence splitters, dominant language detector,
 * and word-boundary-safe sentence split helpers for bilingual document alignment.
 */

const NON_BREAKING_ABBREVIATIONS = new Set([
  // Titles & honorifics
  "dr.",
  "mr.",
  "mrs.",
  "ms.",
  "mx.",
  "prof.",
  "rev.",
  "hon.",
  "sr.",
  "jr.",
  "st.",
  "gen.",
  "col.",
  "lt.",
  "capt.",
  "sgt.",
  "rep.",
  "sen.",
  "gov.",
  "pres.",
  "supt.",
  // Latin & scholarly
  "e.g.",
  "i.e.",
  "cf.",
  "al.",
  "ca.",
  "vs.",
  "v.",
  "viz.",
  "ibid.",
  "approx.",
  "est.",
  // Degrees
  "ph.d.",
  "m.d.",
  "b.a.",
  "m.a.",
  "b.s.",
  "m.s.",
  "j.d.",
  // References & units
  "no.",
  "nos.",
  "fig.",
  "figs.",
  "eq.",
  "eqs.",
  "vol.",
  "vols.",
  "ch.",
  "sec.",
  "pp.",
  "p.",
  "pt.",
  "ed.",
  "eds.",
  "trans.",
  // Organizations & addresses
  "co.",
  "corp.",
  "inc.",
  "ltd.",
  "dept.",
  "univ.",
  "assn.",
  "bros.",
  "mt.",
  "ft.",
  "ave.",
  "blvd.",
  "rd.",
  "ln.",
  "pl.",
  "ste.",
  "apt.",
  // Months & days
  "jan.",
  "feb.",
  "mar.",
  "apr.",
  "jun.",
  "jul.",
  "aug.",
  "sep.",
  "sept.",
  "oct.",
  "nov.",
  "dec.",
  "mon.",
  "tue.",
  "tues.",
  "wed.",
  "thu.",
  "thur.",
  "thurs.",
  "fri.",
  "sat.",
  "sun.",
]);

const CONTEXTUAL_END_ABBREVIATIONS = new Set([
  "etc.",
  "u.s.",
  "u.k.",
  "e.u.",
  "u.n.",
  "u.s.a.",
  "a.m.",
  "p.m.",
]);

const CLOSING_PUNCTUATION = new Set([
  '"',
  "'",
  "”",
  "’",
  ")",
  "]",
  "}",
  "）",
  "】",
  "》",
  "」",
  "』",
]);
const OPENING_OR_QUOTE = new Set([
  '"',
  "'",
  "“",
  "‘",
  "(",
  "[",
  "{",
  "（",
  "【",
  "《",
  "「",
  "『",
]);

function extractTrailingToken(buffer: string): string {
  const trimmed = buffer.trimEnd();
  const match = trimmed.match(/([^\s]+)$/);
  if (!match) return "";
  let token = match[1];
  while (token.length > 0 && OPENING_OR_QUOTE.has(token[0])) {
    token = token.slice(1);
  }
  while (
    token.length > 1 &&
    CLOSING_PUNCTUATION.has(token[token.length - 1])
  ) {
    token = token.slice(0, -1);
  }
  return token;
}

function peekNextSignificantChar(
  text: string,
  fromIndex: number
): { char: string; index: number } | null {
  let i = fromIndex;
  while (i < text.length) {
    const ch = text[i];
    if (!/\s/.test(ch) && !OPENING_OR_QUOTE.has(ch)) {
      return { char: ch, index: i };
    }
    i++;
  }
  return null;
}

export function splitEnglishSentences(paragraph: string): string[] {
  const normalized = paragraph.replace(/\s+/g, " ").trim();
  if (!normalized) {
    return [];
  }

  const sentences: string[] = [];
  let buffer = "";
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];
    buffer += ch;

    if (
      ch === "." ||
      ch === "!" ||
      ch === "?" ||
      ch === "…" ||
      ch === "。" ||
      ch === "！" ||
      ch === "？"
    ) {
      if (ch === ".") {
        const prevChar = i > 0 ? normalized[i - 1] : "";
        const nextChar = i + 1 < normalized.length ? normalized[i + 1] : "";
        if (/\d/.test(prevChar) && /\d/.test(nextChar)) {
          i++;
          continue;
        }
        if (
          nextChar &&
          !/\s/.test(nextChar) &&
          !CLOSING_PUNCTUATION.has(nextChar)
        ) {
          i++;
          continue;
        }
      }

      while (
        i + 1 < normalized.length &&
        (normalized[i + 1] === "." ||
          normalized[i + 1] === "!" ||
          normalized[i + 1] === "?")
      ) {
        i++;
        buffer += normalized[i];
      }

      const endedWithPeriod = buffer.endsWith(".");

      let tempIdx = i;
      let trailingClosers = "";
      while (
        tempIdx + 1 < normalized.length &&
        CLOSING_PUNCTUATION.has(normalized[tempIdx + 1])
      ) {
        tempIdx++;
        trailingClosers += normalized[tempIdx];
      }

      if (tempIdx + 1 >= normalized.length) {
        buffer += trailingClosers;
        i = tempIdx + 1;
        break;
      }

      const afterClosers = normalized[tempIdx + 1];
      const isCjkTerminal = ch === "。" || ch === "！" || ch === "？";
      if (!isCjkTerminal && !/\s/.test(afterClosers)) {
        i++;
        continue;
      }

      const nextSig = peekNextSignificantChar(normalized, tempIdx + 1);

      if (
        !endedWithPeriod &&
        trailingClosers.length > 0 &&
        nextSig &&
        /[a-z]/.test(nextSig.char)
      ) {
        buffer += trailingClosers;
        i = tempIdx + 1;
        continue;
      }

      if (endedWithPeriod) {
        const token = extractTrailingToken(buffer);
        const lowerToken = token.toLowerCase();

        if (/^\d+\.$/.test(buffer.trim())) {
          buffer += trailingClosers;
          i = tempIdx + 1;
          continue;
        }

        if (NON_BREAKING_ABBREVIATIONS.has(lowerToken)) {
          buffer += trailingClosers;
          i = tempIdx + 1;
          continue;
        }

        if (
          /^(?:[a-z]\.){2,}$/i.test(token) &&
          !CONTEXTUAL_END_ABBREVIATIONS.has(lowerToken)
        ) {
          buffer += trailingClosers;
          i = tempIdx + 1;
          continue;
        }

        if (/^[A-Z]\.$/.test(token)) {
          const wordsBefore = buffer.trim().split(/\s+/);
          const rawPrevWord =
            wordsBefore.length >= 2
              ? wordsBefore[wordsBefore.length - 2].replace(/^["'“‘([{}]+/, "")
              : "";
          const prevWordLower = rawPrevWord.toLowerCase();
          const isPrecededByCapitalizedOrStart =
            wordsBefore.length === 1 || /^[A-Z]/.test(rawPrevWord);
          const isLabelLike = new Set([
            "plan",
            "option",
            "type",
            "group",
            "section",
            "appendix",
            "part",
            "grade",
            "class",
            "exhibit",
            "sensor",
            "model",
            "device",
            "sample",
            "phase",
            "stage",
            "step",
            "item",
            "case",
            "vitamin",
          ]).has(prevWordLower);
          if (
            isPrecededByCapitalizedOrStart &&
            !isLabelLike &&
            nextSig &&
            /[A-Z]/.test(nextSig.char)
          ) {
            buffer += trailingClosers;
            i = tempIdx + 1;
            continue;
          }
        }

        if (
          (CONTEXTUAL_END_ABBREVIATIONS.has(lowerToken) ||
            buffer.endsWith("...")) &&
          nextSig &&
          /[a-z,\d;:]/.test(nextSig.char)
        ) {
          buffer += trailingClosers;
          i = tempIdx + 1;
          continue;
        }

        if (nextSig && /[a-z]/.test(nextSig.char)) {
          buffer += trailingClosers;
          i = tempIdx + 1;
          continue;
        }
      }

      buffer += trailingClosers;
      const completed = buffer.trim();
      if (completed) {
        sentences.push(completed);
      }
      buffer = "";
      i = tempIdx + 1;
      while (i < normalized.length && /\s/.test(normalized[i])) {
        i++;
      }
      continue;
    }

    i++;
  }

  const tail = buffer.trim();
  if (tail) {
    sentences.push(tail);
  }

  return sentences;
}

const BRACKET_OPENERS = new Set(["（", "(", "【", "[", "《"]);
const BRACKET_CLOSERS = new Set(["）", ")", "】", "]", "》"]);

/**
 * Precision Chinese sentence splitter handling CJK & mixed English technical text:
 * - Splits on 。！？； (and standalone English .!? when outside abbreviations/decimals)
 * - Does not split inside unclosed parentheses/brackets （）()【】《》
 * - Protects decimals (3.14), abbreviations (Dr., e.g.), leading list numbers (1.), and ellipses (……)
 * - Absorbs trailing closing quotes/brackets (”’）)】》」』)
 */
export function splitChineseSentences(paragraph: string): string[] {
  const normalized = paragraph.replace(/\s+/g, " ").trim();
  if (!normalized) return [];

  const sentences: string[] = [];
  let buffer = "";
  let bracketDepth = 0;
  let i = 0;

  while (i < normalized.length) {
    const ch = normalized[i];
    buffer += ch;

    if (BRACKET_OPENERS.has(ch)) {
      bracketDepth += 1;
      i++;
      continue;
    }
    if (BRACKET_CLOSERS.has(ch)) {
      bracketDepth = Math.max(0, bracketDepth - 1);
      i++;
      continue;
    }

    const isCjkTerm = ch === "。" || ch === "！" || ch === "？" || ch === "；";
    const isAsciiTerm = ch === "." || ch === "!" || ch === "?";

    if (bracketDepth === 0 && (isCjkTerm || isAsciiTerm)) {
      if (ch === ".") {
        const prev = i > 0 ? normalized[i - 1] : "";
        const next = i + 1 < normalized.length ? normalized[i + 1] : "";
        // Decimal or domain/URL or dotted abbreviation
        if (/\d/.test(prev) && /\d/.test(next)) {
          i++;
          continue;
        }
        if (next && !/\s/.test(next) && !CLOSING_PUNCTUATION.has(next)) {
          i++;
          continue;
        }
        if (/^\d+\.$/.test(buffer.trim())) {
          i++;
          continue;
        }
        const tok = extractTrailingToken(buffer).toLowerCase();
        if (
          NON_BREAKING_ABBREVIATIONS.has(tok) ||
          CONTEXTUAL_END_ABBREVIATIONS.has(tok)
        ) {
          i++;
          continue;
        }
        // In Chinese prose, an ASCII period is usually an abbreviation/list marker unless followed by space + capital or end
        const nextSig = peekNextSignificantChar(normalized, i + 1);
        if (nextSig && /[a-z\d]/.test(nextSig.char)) {
          i++;
          continue;
        }
      }

      // Consume consecutive terminal punctuation (e.g. "？！", "!!", "...")
      while (
        i + 1 < normalized.length &&
        (normalized[i + 1] === "。" ||
          normalized[i + 1] === "！" ||
          normalized[i + 1] === "？" ||
          normalized[i + 1] === "!" ||
          normalized[i + 1] === "?")
      ) {
        i++;
        buffer += normalized[i];
      }

      // Absorb immediately attached closing quotes/brackets
      while (
        i + 1 < normalized.length &&
        CLOSING_PUNCTUATION.has(normalized[i + 1])
      ) {
        i++;
        const closer = normalized[i];
        buffer += closer;
        if (BRACKET_CLOSERS.has(closer)) {
          bracketDepth = Math.max(0, bracketDepth - 1);
        }
      }

      const completed = buffer.trim();
      if (completed) {
        sentences.push(completed);
      }
      buffer = "";
      i++;
      while (i < normalized.length && /\s/.test(normalized[i])) {
        i++;
      }
      continue;
    }

    i++;
  }

  const tail = buffer.trim();
  if (tail) {
    sentences.push(tail);
  }
  return sentences;
}

/**
 * Determines dominant language of a text block or document by comparing CJK characters
 * against multi-letter English word tokens (preventing URLs/model IDs inside Chinese text
 * from misclassifying Chinese as English, and preventing 1-2 CJK citations inside an English
 * paper from misclassifying English as Chinese).
 */
export function detectDominantLanguage(text: string): Language {
  // Strip URLs so long https://... strings don't inflate English word count
  const withoutUrls = text.replace(/https?:\/\/[^\s)]+/gi, " ");
  const cjkChars = (withoutUrls.match(/[\u4e00-\u9fff]/g) ?? []).length;
  const enWords = (withoutUrls.match(/[A-Za-z]{2,}/g) ?? []).length;

  if (cjkChars === 0) return "en";
  if (enWords === 0) return "zh";

  const totalUnits = cjkChars + enWords;
  // Require CJK characters to represent >= 30% of meaningful units
  return cjkChars / totalUnits >= 0.3 ? "zh" : "en";
}

function isInsideAsciiToken(text: string, index: number): boolean {
  if (index <= 0 || index >= text.length) return false;
  const prev = text[index - 1];
  const next = text[index];
  return /[A-Za-z0-9.]/.test(prev) && /[A-Za-z0-9.]/.test(next);
}

function snapOffsetToSafeBoundary(
  text: string,
  rawOffset: number,
  lang: Language
): number | null {
  if (rawOffset <= 0 || rawOffset >= text.length) return null;

  let offset = rawOffset;
  if (lang === "en" || isInsideAsciiToken(text, offset)) {
    // Snap to nearest whitespace so we never slice an English word or decimal like 3.14 in half
    let left = offset;
    let right = offset;
    while (left > 0 && !/\s/.test(text[left])) left--;
    while (right < text.length && !/\s/.test(text[right])) right++;

    const pickLeft =
      left > 0 && (right >= text.length || offset - left <= right - offset);
    const snapped = pickLeft ? left : right < text.length ? right : 0;
    if (snapped <= 0 || snapped >= text.length) return null;
    offset = snapped;
  }

  const first = text.slice(0, offset).trim();
  const second = text.slice(offset).trim();
  if (!first || !second) return null;
  return offset;
}

/**
 * Finds the most natural clause/sentence split offset closest to the midpoint
 * when the user clicks "拆分" without placing the cursor inside the sentence.
 */
export function findNaturalSplitOffset(
  text: string,
  lang: Language
): number | null {
  if (text.trim().length < 4) return null;

  const mid = text.length / 2;
  // Priority tiers:
  // Tier 1: strong sentence boundaries (。！？.!? followed by non-digit)
  // Tier 2: semicolons / colons (；;：:)
  // Tier 3: commas / dashes (，,——)
  const tiers: RegExp[] = [
    /[。！？!?]|(?<!\d)\.(?!\d)/g,
    /[；;：:]/g,
    /[，,]|——|--/g,
  ];

  for (const regex of tiers) {
    let bestOffset: number | null = null;
    let bestDist = Infinity;
    let match: RegExpExecArray | null;

    while ((match = regex.exec(text)) !== null) {
      let candidate = match.index + match[0].length;
      // Absorb trailing closing quotes right after punctuation
      while (
        candidate < text.length &&
        CLOSING_PUNCTUATION.has(text[candidate])
      ) {
        candidate += 1;
      }

      if (lang === "en") {
        // Skip abbreviations like Dr. or e.g.
        const beforeSlice = text.slice(0, candidate);
        const tok = extractTrailingToken(beforeSlice).toLowerCase();
        if (NON_BREAKING_ABBREVIATIONS.has(tok)) continue;
      }

      const first = text.slice(0, candidate).trim();
      const second = text.slice(candidate).trim();
      if (!first || !second) continue;

      // For weak comma splits, require reasonable length on both sides
      if (regex === tiers[2]) {
        if (lang === "en") {
          if (
            first.split(/\s+/).length < 2 ||
            second.split(/\s+/).length < 2
          ) {
            continue;
          }
        } else if (first.length < 3 || second.length < 3) {
          continue;
        }
      }

      const dist = Math.abs(candidate - mid);
      if (dist < bestDist) {
        bestDist = dist;
        bestOffset = candidate;
      }
    }

    if (bestOffset !== null) {
      return bestOffset;
    }
  }

  // Fallback for English multi-word sentence without punctuation: split near middle space
  if (lang === "en") {
    return snapOffsetToSafeBoundary(text, Math.round(mid), "en");
  }

  return null;
}

export interface ComputedSplitResult {
  firstSource: string;
  secondSource: string;
  firstOpposite: string;
  secondOpposite: string;
}

/**
 * Computes a zero-data-loss sentence pair split:
 * - Uses cursorOffset if strictly inside the sentence (snapping out of mid-word if needed, or exact cursor if user intentionally placed it between words/clauses);
 * - Falls back to findNaturalSplitOffset when cursor is at start/end;
 * - Splits oppositeText ONLY if oppositeText has a clean natural punctuation boundary;
 *   otherwise keeps 100% of oppositeText in firstOpposite so zero characters are ever lost!
 */
export function computeSafeSentenceSplit(params: {
  sourceText: string;
  lang: Language;
  cursorOffset: number | null;
  oppositeText: string;
}): ComputedSplitResult | null {
  const { sourceText, lang, cursorOffset, oppositeText } = params;
  if (!sourceText.trim()) return null;

  let splitIdx: number | null = null;

  if (
    cursorOffset !== null &&
    cursorOffset > 0 &&
    cursorOffset < sourceText.length
  ) {
    const leftRaw = sourceText.slice(0, cursorOffset).trim();
    const rightRaw = sourceText.slice(cursorOffset).trim();
    if (leftRaw && rightRaw) {
      // If user explicitly placed cursor inside text, respect exact cursor unless inside a decimal like 3.14
      if (
        /\d/.test(sourceText[cursorOffset - 1]) &&
        /\d/.test(sourceText[cursorOffset])
      ) {
        splitIdx = snapOffsetToSafeBoundary(sourceText, cursorOffset, lang);
      } else {
        splitIdx = cursorOffset;
      }
    }
  }

  if (splitIdx === null) {
    splitIdx = findNaturalSplitOffset(sourceText, lang);
  }

  if (splitIdx === null) return null;

  const firstSource = sourceText.slice(0, splitIdx).trim();
  const secondSource = sourceText.slice(splitIdx).trim();
  if (!firstSource || !secondSource) return null;

  // Opposite-side safety invariant: only split oppositeText if it has a natural punctuation boundary;
  // otherwise keep 100% of oppositeText on the first row so user never loses handwritten translations.
  const oppTrimmed = oppositeText.trim();
  let firstOpposite = oppTrimmed;
  let secondOpposite = "";

  if (oppTrimmed) {
    const oppLang: Language = lang === "en" ? "zh" : "en";
    // Only pre-split opposite if opposite contains natural punctuation
    const hasPunct = /[。！？；，.!?;,]/.test(oppTrimmed.slice(1, -1));
    if (hasPunct) {
      const oppSplit = findNaturalSplitOffset(oppTrimmed, oppLang);
      if (oppSplit !== null) {
        const opp1 = oppTrimmed.slice(0, oppSplit).trim();
        const opp2 = oppTrimmed.slice(oppSplit).trim();
        if (opp1 && opp2) {
          firstOpposite = opp1;
          secondOpposite = opp2;
        }
      }
    }
  }

  return {
    firstSource,
    secondSource,
    firstOpposite,
    secondOpposite,
  };
}
