/**
 * Precision English sentence splitter built for bilingual document alignment.
 * Handles common abbreviations (Dr., Mr., Prof., e.g., i.e., etc., vs., Ph.D., U.S.),
 * decimal numbers & versions (3.14, 0.05, v2.1), initials (J. K. Rowling),
 * ellipses, and closing quotes/parentheses.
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
  // Degrees (note: some may also end sentences when followed by capital verb, but rarely start next sentence without punctuation; handled carefully below)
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

/**
 * Abbreviations like "etc.", "U.S.", "U.K.", "a.m.", "p.m." CAN appear either mid-sentence
 * ("apples, pears, etc. are fruits" or "at 3 p.m. Dr. Lin arrived") OR at the true end of a sentence
 * ("Bring pens, paper, etc. The exam starts soon.").
 * Rule: do NOT split if followed by lowercase/punctuation/digit; split only if followed by
 * an uppercase starter word that is not itself a continuation title/unit.
 */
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

const CLOSING_PUNCTUATION = new Set(['"', "'", "”", "’", ")", "]", "}"]);
const OPENING_OR_QUOTE = new Set(['"', "'", "“", "‘", "(", "[", "{"]);

function extractTrailingToken(buffer: string): string {
  const trimmed = buffer.trimEnd();
  // Strip any leading opening quotes/parens on the last whitespace-delimited token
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

    if (ch === "." || ch === "!" || ch === "?" || ch === "…" || ch === "。" || ch === "！" || ch === "？") {
      // 1. Handle consecutive dots / ellipsis (e.g., "..." or "?!"): consume them together
      if (ch === ".") {
        // Decimal number or version number like 3.14 or v2.1.0 -> never a sentence boundary
        const prevChar = i > 0 ? normalized[i - 1] : "";
        const nextChar = i + 1 < normalized.length ? normalized[i + 1] : "";
        if (/\d/.test(prevChar) && /\d/.test(nextChar)) {
          i++;
          continue;
        }

        // Dotted abbreviation without spaces like "e.g." or "U.S." or "Ph.D." or domain "example.com"
        if (nextChar && !/\s/.test(nextChar) && !CLOSING_PUNCTUATION.has(nextChar)) {
          i++;
          continue;
        }
      }

      // Consume repeated terminal punctuation like "..." or "?!"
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

      // Consume immediately attached closing quotes/brackets: ." or ?)
      let tempIdx = i;
      let trailingClosers = "";
      while (
        tempIdx + 1 < normalized.length &&
        CLOSING_PUNCTUATION.has(normalized[tempIdx + 1])
      ) {
        tempIdx++;
        trailingClosers += normalized[tempIdx];
      }

      // If we are at the end of the paragraph, finish
      if (tempIdx + 1 >= normalized.length) {
        buffer += trailingClosers;
        i = tempIdx + 1;
        break;
      }

      // Must be followed by whitespace to be a sentence split in English
      const afterClosers = normalized[tempIdx + 1];
      const isCjkTerminal = ch === "。" || ch === "！" || ch === "？";
      if (!isCjkTerminal && !/\s/.test(afterClosers)) {
        i++;
        continue;
      }

      const nextSig = peekNextSignificantChar(normalized, tempIdx + 1);

      // Quoted question/exclamation followed by lowercase attribution ("...?\" he asked.") stays one sentence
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

        // List item number at very beginning of a sentence: "1. Introduction"
        if (/^\d+\.$/.test(buffer.trim())) {
          buffer += trailingClosers;
          i = tempIdx + 1;
          continue;
        }

        // Strict non-breaking abbreviations (Dr., Mr., e.g., i.e., Fig., No., etc.)
        if (NON_BREAKING_ABBREVIATIONS.has(lowerToken)) {
          buffer += trailingClosers;
          i = tempIdx + 1;
          continue;
        }

        // Multi-dot internal abbreviations such as "e.g.", "i.e.", "ph.d."
        if (
          /^(?:[a-z]\.){2,}$/i.test(token) &&
          !CONTEXTUAL_END_ABBREVIATIONS.has(lowerToken)
        ) {
          buffer += trailingClosers;
          i = tempIdx + 1;
          continue;
        }

        // Single uppercase initial in a person's name: "J. K. Rowling" or "Alan M. Turing"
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

        // Contextual abbreviations (etc., U.S., a.m., p.m.) or ellipsis ("..."):
        // Only split if the next significant character starts with an uppercase letter or CJK char!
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

        // In general, if a period is followed by a lowercase letter (e.g., unknown abbreviation "approx. 50" or "cf. section 2"), do not split
        if (nextSig && /[a-z]/.test(nextSig.char)) {
          buffer += trailingClosers;
          i = tempIdx + 1;
          continue;
        }
      }

      // Confirmed sentence boundary!
      buffer += trailingClosers;
      const completed = buffer.trim();
      if (completed) {
        sentences.push(completed);
      }
      buffer = "";
      i = tempIdx + 1;
      // Skip whitespace between sentences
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
