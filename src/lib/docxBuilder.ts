import JSZip from "jszip";
import type { ExtendedBilingualDocument } from "./editorState";
import type { BlockType } from "./types";

export interface DocxBuildParagraph {
  type?: BlockType;
  text: string;
}

/**
 * Strips characters forbidden by XML 1.0 (control bytes 0x00-0x08, 0x0B, 0x0C, 0x0E-0x1F,
 * 0xFFFE, 0xFFFF, and unpaired UTF-16 surrogates) that commonly sneak in from PDF or terminal
 * copy-pastes and would otherwise cause Microsoft Word to report "unreadable content".
 */
export function sanitizeXmlText(str: string): string {
  return str
    .replace(/[\u000B\u000C]/g, " ")
    .replace(/[\u0000-\u0008\u000E-\u001F\uFFFE\uFFFF]/g, "")
    .replace(
      /[\uD800-\uDBFF](?![\uDC00-\uDFFF])|(?<![\uD800-\uDBFF])[\uDC00-\uDFFF]/g,
      ""
    );
}

function escapeXml(str: string): string {
  return sanitizeXmlText(str)
    .replace(/&/g, "&amp;")
    .replace(/</g, "&lt;")
    .replace(/>/g, "&gt;")
    .replace(/"/g, "&quot;")
    .replace(/'/g, "&apos;");
}

function blockTypeToWordStyle(type: BlockType | undefined): string | null {
  switch (type) {
    case "heading-1":
      return "Heading1";
    case "heading-2":
      return "Heading2";
    case "heading-3":
      return "Heading3";
    default:
      return null;
  }
}

function attachBaseDocxParts(zip: JSZip, bodyInnerXml: string): void {
  zip.file(
    "[Content_Types].xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Types xmlns="http://schemas.openxmlformats.org/package/2006/content-types">
  <Default Extension="rels" ContentType="application/vnd.openxmlformats-package.relationships+xml"/>
  <Default Extension="xml" ContentType="application/xml"/>
  <Override PartName="/word/document.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.document.main+xml"/>
  <Override PartName="/word/styles.xml" ContentType="application/vnd.openxmlformats-officedocument.wordprocessingml.styles+xml"/>
</Types>`
  );

  zip.file(
    "_rels/.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/officeDocument" Target="word/document.xml"/>
</Relationships>`
  );

  zip.file(
    "word/_rels/document.xml.rels",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<Relationships xmlns="http://schemas.openxmlformats.org/package/2006/relationships">
  <Relationship Id="rId1" Type="http://schemas.openxmlformats.org/officeDocument/2006/relationships/styles" Target="styles.xml"/>
</Relationships>`
  );

  zip.file(
    "word/styles.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:styles xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:style w:type="paragraph" w:default="1" w:styleId="Normal">
    <w:name w:val="Normal"/>
    <w:rPr>
      <w:sz w:val="22"/>
      <w:szCs w:val="22"/>
    </w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading1">
    <w:name w:val="heading 1"/>
    <w:pPr><w:spacing w:before="240" w:after="120"/><w:outlineLvl w:val="0"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="34"/><w:szCs w:val="34"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading2">
    <w:name w:val="heading 2"/>
    <w:pPr><w:spacing w:before="200" w:after="100"/><w:outlineLvl w:val="1"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="28"/><w:szCs w:val="28"/></w:rPr>
  </w:style>
  <w:style w:type="paragraph" w:styleId="Heading3">
    <w:name w:val="heading 3"/>
    <w:pPr><w:spacing w:before="160" w:after="80"/><w:outlineLvl w:val="2"/></w:pPr>
    <w:rPr><w:b/><w:sz w:val="24"/><w:szCs w:val="24"/></w:rPr>
  </w:style>
</w:styles>`
  );

  zip.file(
    "word/document.xml",
    `<?xml version="1.0" encoding="UTF-8" standalone="yes"?>
<w:document xmlns:w="http://schemas.openxmlformats.org/wordprocessingml/2006/main">
  <w:body>
${bodyInnerXml}
    <w:sectPr>
      <w:pgSz w:w="11906" w:h="16838"/>
      <w:pgMar w:top="1134" w:right="1134" w:bottom="1134" w:left="1134"/>
    </w:sectPr>
  </w:body>
</w:document>`
  );
}

/**
 * Generates a valid OOXML .docx archive from flat paragraphs (used for fixtures & single-column export).
 */
export async function buildDocxBytes(
  paragraphs: DocxBuildParagraph[]
): Promise<Uint8Array> {
  const zip = new JSZip();
  const bodyXml = paragraphs
    .map((p) => {
      const styleId = blockTypeToWordStyle(p.type);
      const pPr = styleId
        ? `<w:pPr><w:pStyle w:val="${styleId}"/></w:pPr>`
        : `<w:pPr><w:spacing w:after="140" w:line="320" w:lineRule="auto"/></w:pPr>`;
      return `    <w:p>${pPr}<w:r><w:t xml:space="preserve">${escapeXml(p.text)}</w:t></w:r></w:p>`;
    })
    .join("\n");

  attachBaseDocxParts(zip, bodyXml);
  return zip.generateAsync({ type: "uint8array" });
}

/**
 * Exports pure Simplified Chinese .docx preserving Heading 1/2/3 styles and paragraph structure.
 */
export async function buildChineseDocxBytes(
  doc: ExtendedBilingualDocument
): Promise<Uint8Array> {
  const paragraphs: DocxBuildParagraph[] = [];
  for (const block of doc.blocks) {
    const joinedZh = block.pairs
      .map((p) => p.zh.trim())
      .filter(Boolean)
      .join("");
    const fallbackEn = block.pairs
      .map((p) => p.en.trim())
      .filter(Boolean)
      .join(" ");
    const text = joinedZh || fallbackEn;
    if (text) {
      paragraphs.push({ type: block.type, text });
    }
  }
  return buildDocxBytes(paragraphs);
}

/**
 * Exports pure English .docx preserving Heading 1/2/3 styles and joining sentences with single spaces.
 */
export async function buildEnglishDocxBytes(
  doc: ExtendedBilingualDocument
): Promise<Uint8Array> {
  const paragraphs: DocxBuildParagraph[] = [];
  for (const block of doc.blocks) {
    const joinedEn = block.pairs
      .map((p) => p.en.trim())
      .filter(Boolean)
      .join(" ");
    const fallbackZh = block.pairs
      .map((p) => p.zh.trim())
      .filter(Boolean)
      .join("");
    const text = joinedEn || fallbackZh;
    if (text) {
      paragraphs.push({ type: block.type, text });
    }
  }
  return buildDocxBytes(paragraphs);
}

/**
 * Exports a side-by-side bilingual .docx using clean 50%/50% two-column OOXML tables
 * so every English sentence aligns row-by-row with its Simplified Chinese translation in Word/WPS.
 */
export async function buildBilingualDocxBytes(
  doc: ExtendedBilingualDocument
): Promise<Uint8Array> {
  const zip = new JSZip();
  const sectionsXml: string[] = [];

  for (const block of doc.blocks) {
    const styleId = blockTypeToWordStyle(block.type);
    const rowsXml = block.pairs
      .filter((p) => p.en.trim() || p.zh.trim())
      .map((pair) => {
        const pPr = styleId
          ? `<w:pPr><w:pStyle w:val="${styleId}"/></w:pPr>`
          : `<w:pPr><w:spacing w:after="80" w:line="310" w:lineRule="auto"/></w:pPr>`;
        const rPr = styleId ? `<w:rPr><w:b/></w:rPr>` : "";

        return `      <w:tr>
        <w:tc>
          <w:tcPr><w:tcW w:w="2500" w:type="pct"/></w:tcPr>
          <w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(pair.en)}</w:t></w:r></w:p>
        </w:tc>
        <w:tc>
          <w:tcPr><w:tcW w:w="2500" w:type="pct"/></w:tcPr>
          <w:p>${pPr}<w:r>${rPr}<w:t xml:space="preserve">${escapeXml(pair.zh)}</w:t></w:r></w:p>
        </w:tc>
      </w:tr>`;
      })
      .join("\n");

    if (!rowsXml) continue;

    sectionsXml.push(`    <w:tbl>
      <w:tblPr>
        <w:tblW w:w="5000" w:type="pct"/>
        <w:tblBorders>
          <w:top w:val="single" w:sz="4" w:space="0" w:color="E2DFD9"/>
          <w:left w:val="none"/>
          <w:bottom w:val="single" w:sz="4" w:space="0" w:color="E2DFD9"/>
          <w:right w:val="none"/>
          <w:insideH w:val="single" w:sz="4" w:space="0" w:color="ECEAE4"/>
          <w:insideV w:val="single" w:sz="4" w:space="0" w:color="E2DFD9"/>
        </w:tblBorders>
        <w:tblCellMar>
          <w:top w:w="100" w:type="dxa"/>
          <w:left w:w="140" w:type="dxa"/>
          <w:bottom w:w="100" w:type="dxa"/>
          <w:right w:w="140" w:type="dxa"/>
        </w:tblCellMar>
      </w:tblPr>
${rowsXml}
    </w:tbl>
    <w:p><w:pPr><w:spacing w:after="120"/></w:pPr></w:p>`);
  }

  attachBaseDocxParts(zip, sectionsXml.join("\n"));
  return zip.generateAsync({ type: "uint8array" });
}
