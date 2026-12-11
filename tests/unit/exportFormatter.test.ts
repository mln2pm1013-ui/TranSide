import { describe, expect, it } from "vitest";
import { createInitialEditorState } from "@/lib/editorState";
import {
  computeDocumentStats,
  formatBilingualText,
  formatChineseOnly,
} from "@/lib/exportFormatter";
import { createSampleDocument } from "@/lib/sampleDocument";

describe("exportFormatter", () => {
  it("formats Chinese-only and bilingual Markdown preserving heading levels", () => {
    const state = createInitialEditorState(createSampleDocument());

    const zhOnly = formatChineseOnly(state.document, false);
    expect(zhOnly).toContain("科研实践中的双语精准对照编辑");
    expect(zhOnly).not.toContain("Precision Bilingual Editing");

    const bilingualMd = formatBilingualText(state.document, true);
    expect(bilingualMd).toContain(
      "# Precision Bilingual Editing in Scientific Practice\n# 科研实践中的双语精准对照编辑"
    );
    expect(bilingualMd).toContain("## Consistency Across Repeated Phrases");
  });

  it("computes accurate English word count, Chinese character count, and pair count", () => {
    const state = createInitialEditorState(createSampleDocument());
    const stats = computeDocumentStats(state.document);
    expect(stats.pairCount).toBe(7);
    expect(stats.enWordCount).toBeGreaterThan(50);
    expect(stats.zhCharCount).toBeGreaterThan(80);
    expect(stats.failedOrMissingCount).toBe(0);
  });
});
