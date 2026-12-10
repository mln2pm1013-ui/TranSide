import { describe, expect, it } from "vitest";
import { splitEnglishSentences } from "@/lib/sentenceSplitter";

describe("splitEnglishSentences", () => {
  it("keeps Dr., e.g., i.e., and decimal 3.14 inside the same sentence", () => {
    const input =
      "Dr. Lin tested pi = 3.14 in the lab, e.g. under thermal load and i.e. constant pressure. She published the report in Jan. 2026!";
    expect(splitEnglishSentences(input)).toEqual([
      "Dr. Lin tested pi = 3.14 in the lab, e.g. under thermal load and i.e. constant pressure.",
      "She published the report in Jan. 2026!",
    ]);
  });

  it("does not split when e.g. is immediately followed by a capitalized title like Dr. Smith", () => {
    const input =
      "Several reviewers, e.g. Dr. Smith and Prof. Vance, confirmed the 0.05 threshold. Their findings hold.";
    expect(splitEnglishSentences(input)).toEqual([
      "Several reviewers, e.g. Dr. Smith and Prof. Vance, confirmed the 0.05 threshold.",
      "Their findings hold.",
    ]);
  });

  it("handles initials, closing quotes, and parentheses accurately", () => {
    const input =
      '"Did J. K. Rowling write this?" he asked (see Fig. 2). "Yes, she did."';
    expect(splitEnglishSentences(input)).toEqual([
      '"Did J. K. Rowling write this?" he asked (see Fig. 2).',
      '"Yes, she did."',
    ]);
  });

  it("preserves identical consecutive English sentences as separate items", () => {
    const input = "Repeat after me. Repeat after me.";
    expect(splitEnglishSentences(input)).toEqual([
      "Repeat after me.",
      "Repeat after me.",
    ]);
  });
});
