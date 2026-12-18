import type { ExtendedBilingualDocument } from "./editorState";
import type { BlockType } from "./types";

function headingPrefix(type: BlockType, markdown: boolean): string {
  if (!markdown) return "";
  switch (type) {
    case "heading-1":
      return "# ";
    case "heading-2":
      return "## ";
    case "heading-3":
      return "### ";
    default:
      return "";
  }
}

export function formatEnglishOnly(
  doc: ExtendedBilingualDocument,
  markdown = false
): string {
  const blocks: string[] = [];
  for (const block of doc.blocks) {
    const joined = block.pairs
      .map((p) => p.en.trim())
      .filter(Boolean)
      .join(" ");
    if (joined) {
      blocks.push(`${headingPrefix(block.type, markdown)}${joined}`);
    }
  }
  return blocks.join("\n\n");
}

export function formatChineseOnly(
  doc: ExtendedBilingualDocument,
  markdown = false
): string {
  const blocks: string[] = [];
  for (const block of doc.blocks) {
    const joined = block.pairs
      .map((p) => p.zh.trim())
      .filter(Boolean)
      .join("");
    if (joined) {
      blocks.push(`${headingPrefix(block.type, markdown)}${joined}`);
    }
  }
  return blocks.join("\n\n");
}

export function formatBilingualText(
  doc: ExtendedBilingualDocument,
  markdown = false
): string {
  const sections: string[] = [];
  for (const block of doc.blocks) {
    const prefix = headingPrefix(block.type, markdown);
    const enJoined = block.pairs
      .map((p) => p.en.trim())
      .filter(Boolean)
      .join(" ");
    const zhJoined = block.pairs
      .map((p) => p.zh.trim())
      .filter(Boolean)
      .join("");

    const lines: string[] = [];
    if (enJoined) lines.push(`${prefix}${enJoined}`);
    if (zhJoined) lines.push(`${prefix}${zhJoined}`);
    if (lines.length > 0) {
      sections.push(lines.join("\n"));
    }
  }
  return sections.join("\n\n");
}

export function computeDocumentStats(doc: ExtendedBilingualDocument): {
  pairCount: number;
  enWordCount: number;
  zhCharCount: number;
  failedOrMissingCount: number;
  queuedCount: number;
} {
  let pairCount = 0;
  let enWordCount = 0;
  let zhCharCount = 0;
  let failedOrMissingCount = 0;
  let queuedCount = 0;

  for (const block of doc.blocks) {
    for (const pair of block.pairs) {
      pairCount += 1;
      const enTrimmed = pair.en.trim();
      if (enTrimmed) {
        enWordCount += enTrimmed.split(/\s+/).length;
      }
      const zhNoSpaces = pair.zh.replace(/\s+/g, "");
      zhCharCount += zhNoSpaces.length;

      if (pair.status === "error" || pair.status === "missing_key") {
        failedOrMissingCount += 1;
      }
      if (pair.status === "queued") {
        queuedCount += 1;
      }
    }
  }

  return {
    pairCount,
    enWordCount,
    zhCharCount,
    failedOrMissingCount,
    queuedCount,
  };
}
