import { describe, expect, it } from "vitest";
import {
  DocParseError,
  parsePlainEnglishText,
  parseUploadedFile,
} from "@/lib/docParser";
import { buildDocxBytes } from "@/lib/docxBuilder";

describe("docParser", () => {
  it("extracts headings and multi-paragraph order from .docx and assigns distinct IDs to identical sentences", async () => {
    const bytes = await buildDocxBytes([
      { type: "heading-1", text: "Chapter 1. Experimental Overview" },
      {
        type: "paragraph",
        text: "Dr. Carter measured 3.14 volts, e.g. across sensor A. Results remained stable.",
      },
      { type: "heading-2", text: "Repeated Observations" },
      {
        type: "paragraph",
        text: "Signal integrity held. Signal integrity held.",
      },
    ]);

    const doc = await parseUploadedFile("study.docx", bytes);
    expect(doc.title).toBe("study");
    expect(doc.isSample).toBe(false);
    expect(doc.blocks).toHaveLength(4);

    expect(doc.blocks[0].type).toBe("heading-1");
    expect(doc.blocks[0].pairs.map((p) => p.en)).toEqual([
      "Chapter 1. Experimental Overview",
    ]);

    expect(doc.blocks[1].type).toBe("paragraph");
    expect(doc.blocks[1].pairs.map((p) => p.en)).toEqual([
      "Dr. Carter measured 3.14 volts, e.g. across sensor A.",
      "Results remained stable.",
    ]);

    expect(doc.blocks[2].type).toBe("heading-2");
    expect(doc.blocks[3].pairs.map((p) => p.en)).toEqual([
      "Signal integrity held.",
      "Signal integrity held.",
    ]);

    // Identical sentences must receive distinct stable IDs
    expect(doc.blocks[3].pairs[0].id).not.toBe(doc.blocks[3].pairs[1].id);
  });

  it("prompts user to save as .docx when uploading legacy .doc filename or OLE2 binary", async () => {
    await expect(
      parseUploadedFile("legacy-report.doc", new Uint8Array([1, 2, 3]))
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocParseError &&
        err.code === "LEGACY_DOC" &&
        err.message.includes("另存为 .docx")
    );

    // Even if renamed to .docx, OLE2 magic bytes are caught
    const ole2Header = new Uint8Array([
      0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1, 0x00, 0x00,
    ]);
    await expect(
      parseUploadedFile("renamed.docx", ole2Header)
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocParseError &&
        err.code === "LEGACY_DOC" &&
        err.message.includes("另存为 .docx")
    );
  });

  it("parses UTF-8 .txt and rejects invalid non-UTF-8 encoding", async () => {
    const utf8Bytes = new TextEncoder().encode(
      "\uFEFFFirst paragraph one. First paragraph two.\n\nSecond paragraph."
    );
    const doc = await parseUploadedFile("notes.txt", utf8Bytes);
    expect(doc.blocks).toHaveLength(2);
    expect(doc.blocks[0].pairs).toHaveLength(2);
    expect(doc.blocks[1].pairs).toHaveLength(1);

    const invalidUtf8 = new Uint8Array([0xff, 0xfe, 0xc3, 0x28]);
    await expect(
      parseUploadedFile("gbk.txt", invalidUtf8)
    ).rejects.toSatisfy(
      (err: unknown) =>
        err instanceof DocParseError && err.code === "INVALID_UTF8"
    );
  });

  it("parses pasted multi-paragraph English text", () => {
    const doc = parsePlainEnglishText(
      "# Research Summary\nDr. Stone recorded 3.14 m/s. Everything matched.\n\nFinal conclusion."
    );
    expect(doc.blocks).toHaveLength(3);
    expect(doc.blocks[0].type).toBe("heading-1");
    expect(doc.blocks[1].pairs).toHaveLength(2);
    expect(doc.blocks[2].pairs[0].en).toBe("Final conclusion.");
  });
});
