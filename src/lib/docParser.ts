import JSZip from "jszip";
import {
  detectDominantLanguage,
  splitChineseSentences,
  splitEnglishSentences,
} from "./sentenceSplitter";
import type {
  BilingualDocument,
  BlockType,
  DocumentBlock,
  Language,
  SentencePair,
} from "./types";

export const MAX_UPLOAD_FILE_BYTES = 15 * 1024 * 1024; // 15 MB raw file limit
export const MAX_DOCX_XML_CHARS = 8_000_000; // 8M chars decompressed XML bomb guard
export const MAX_DOCUMENT_SENTENCE_PAIRS = 3_000; // DOM responsiveness cap per manuscript

export type DocParseErrorCode =
  | "LEGACY_DOC"
  | "UNSUPPORTED_FORMAT"
  | "INVALID_UTF8"
  | "CORRUPT_DOCX"
  | "EMPTY_DOCUMENT"
  | "FILE_TOO_LARGE";

export class DocParseError extends Error {
  readonly code: DocParseErrorCode;

  constructor(code: DocParseErrorCode, message: string) {
    super(message);
    this.name = "DocParseError";
    this.code = code;
  }
}

const OLE2_MAGIC = [0xd0, 0xcf, 0x11, 0xe0, 0xa1, 0xb1, 0x1a, 0xe1];

export function hasOle2Signature(bytes: Uint8Array): boolean {
  if (bytes.length < OLE2_MAGIC.length) return false;
  for (let i = 0; i < OLE2_MAGIC.length; i++) {
    if (bytes[i] !== OLE2_MAGIC[i]) return false;
  }
  return true;
}

export function isLegacyDocFilename(filename: string): boolean {
  return /\.doc$/i.test(filename.trim());
}

let docSequence = 0;

function createDocUid(): string {
  docSequence += 1;
  return `${Date.now().toString(36)}-${docSequence}`;
}

export interface RawBlock {
  type: BlockType;
  text: string;
}

export function createBlankDocument(title = "未命名双语文稿"): BilingualDocument {
  const docId = `blank-${createDocUid()}`;
  const blockId = `${docId}-b1`;
  return {
    id: docId,
    title,
    sourceLabel: "新建空白文稿",
    isSample: false,
    blocks: [
      {
        id: blockId,
        type: "paragraph",
        pairs: [
          {
            id: `${blockId}-s1`,
            en: "",
            zh: "",
            enRevision: 0,
            zhRevision: 0,
            status: "idle",
          },
        ],
      },
    ],
  };
}

export function buildDocumentFromRawBlocks(
  rawBlocks: RawBlock[],
  options: {
    title: string;
    sourceLabel: string;
    initialStatus?: "queued" | "idle";
    sourceLang?: Language;
  }
): BilingualDocument {
  const docId = `doc-${createDocUid()}`;
  const initialStatus = options.initialStatus ?? "queued";
  const combinedSampleText = rawBlocks.map((b) => b.text).join("\n");
  const sourceLang: Language =
    options.sourceLang ?? detectDominantLanguage(combinedSampleText);
  const direction = sourceLang === "zh" ? "zh-to-en" : "en-to-zh";

  const blocks: DocumentBlock[] = [];
  let totalPairs = 0;

  rawBlocks.forEach((raw, blockIndex) => {
    const cleaned = raw.text.replace(/\s+/g, " ").trim();
    if (!cleaned) return;

    const isHeading = raw.type !== "paragraph";
    const sentences = isHeading
      ? [cleaned]
      : sourceLang === "zh"
        ? splitChineseSentences(cleaned)
        : splitEnglishSentences(cleaned);
    if (sentences.length === 0) return;

    totalPairs += sentences.length;
    if (totalPairs > MAX_DOCUMENT_SENTENCE_PAIRS) {
      throw new DocParseError(
        "FILE_TOO_LARGE",
        `单篇文稿超出 ${MAX_DOCUMENT_SENTENCE_PAIRS} 句上限，建议按章节拆分后再导入以保证流畅的对照编辑体验。`
      );
    }

    const blockId = `${docId}-b${blockIndex + 1}`;
    const pairs: SentencePair[] = sentences.map((sentence, sentIndex) => ({
      id: `${blockId}-s${sentIndex + 1}`,
      en: sourceLang === "en" ? sentence : "",
      zh: sourceLang === "zh" ? sentence : "",
      enRevision: 0,
      zhRevision: 0,
      status: initialStatus,
      activeDirection: initialStatus === "queued" ? direction : undefined,
    }));

    blocks.push({
      id: blockId,
      type: raw.type,
      pairs,
    });
  });

  if (blocks.length === 0) {
    throw new DocParseError(
      "EMPTY_DOCUMENT",
      "未检测到可翻译的正文内容，请检查文件或粘贴的文本。"
    );
  }

  return {
    id: docId,
    title: options.title,
    sourceLabel: options.sourceLabel,
    isSample: false,
    blocks,
  };
}

export function parseBilingualInputText(
  rawText: string,
  options?: {
    title?: string;
    sourceLabel?: string;
    sourceLang?: Language;
  }
): BilingualDocument {
  const cleanedInput = rawText.replace(/^\uFEFF/, "").replace(/\r\n?/g, "\n");
  const lines = cleanedInput
    .split(/\n+/)
    .map((line) => line.trim())
    .filter((line) => line.length > 0);

  if (lines.length === 0) {
    throw new DocParseError("EMPTY_DOCUMENT", "请输入或粘贴至少一句中文或英文内容。");
  }

  const rawBlocks: RawBlock[] = lines.map((line) => {
    const h3 = line.match(/^###\s+(.+)$/);
    if (h3) return { type: "heading-3", text: h3[1] };
    const h2 = line.match(/^##\s+(.+)$/);
    if (h2) return { type: "heading-2", text: h2[1] };
    const h1 = line.match(/^#\s+(.+)$/);
    if (h1) return { type: "heading-1", text: h1[1] };
    return { type: "paragraph", text: line };
  });

  const resolvedLang =
    options?.sourceLang ?? detectDominantLanguage(cleanedInput);

  const inferredTitle =
    options?.title ??
    (rawBlocks[0].type !== "paragraph"
      ? rawBlocks[0].text.slice(0, 60)
      : resolvedLang === "zh"
        ? "粘贴的中文文稿"
        : "粘贴的英文文稿");

  return buildDocumentFromRawBlocks(rawBlocks, {
    title: inferredTitle,
    sourceLabel:
      options?.sourceLabel ?? (resolvedLang === "zh" ? "粘贴中文" : "粘贴英文"),
    initialStatus: "queued",
    sourceLang: resolvedLang,
  });
}

/**
 * Backwards-compatible English plain text parser (explicitly defaults to sourceLang: "en" unless overridden).
 */
export function parsePlainEnglishText(
  rawText: string,
  options?: { title?: string; sourceLabel?: string; sourceLang?: Language }
): BilingualDocument {
  return parseBilingualInputText(rawText, {
    ...options,
    sourceLang: options?.sourceLang ?? "en",
  });
}

// --- Lightweight, deterministic XML parser for OOXML word/document.xml & word/styles.xml ---

interface XmlNode {
  tag: string;
  attrs: Record<string, string>;
  children: Array<XmlNode | string>;
}

function decodeXmlEntities(text: string): string {
  return text.replace(
    /&(#x[0-9a-fA-F]+|#\d+|amp|lt|gt|quot|apos);/g,
    (full, entity: string) => {
      switch (entity) {
        case "amp":
          return "&";
        case "lt":
          return "<";
        case "gt":
          return ">";
        case "quot":
          return '"';
        case "apos":
          return "'";
        default: {
          if (entity.startsWith("#x") || entity.startsWith("#X")) {
            const code = parseInt(entity.slice(2), 16);
            return Number.isFinite(code) ? String.fromCodePoint(code) : full;
          }
          if (entity.startsWith("#")) {
            const code = parseInt(entity.slice(1), 10);
            return Number.isFinite(code) ? String.fromCodePoint(code) : full;
          }
          return full;
        }
      }
    }
  );
}

function parseXmlAttributes(attrSource: string): Record<string, string> {
  const attrs: Record<string, string> = {};
  const attrRegex = /([A-Za-z_][\w:.-]*)\s*=\s*(?:"([^"]*)"|'([^']*)')/g;
  let match: RegExpExecArray | null;
  while ((match = attrRegex.exec(attrSource)) !== null) {
    const key = match[1];
    const val = decodeXmlEntities(match[2] ?? match[3] ?? "");
    attrs[key] = val;
  }
  return attrs;
}

function parseXmlTree(xml: string): XmlNode {
  const root: XmlNode = { tag: "__root__", attrs: {}, children: [] };
  const stack: XmlNode[] = [root];

  const tokenRegex =
    /<!--[\s\S]*?-->|<\?[\s\S]*?\?>|<!\[CDATA\[([\s\S]*?)\]\]>|<!DOCTYPE[\s\S]*?>|<\/([A-Za-z_][\w:.-]*)\s*>|<([A-Za-z_][\w:.-]*)([^>]*?)(\/?)>|([^<]+)/g;
  let match: RegExpExecArray | null;

  while ((match = tokenRegex.exec(xml)) !== null) {
    const [, cdata, closeTag, openTag, attrStr, selfClosing, textNode] = match;
    const current = stack[stack.length - 1];

    if (cdata !== undefined) {
      current.children.push(cdata);
    } else if (closeTag !== undefined) {
      if (stack.length > 1) {
        for (let idx = stack.length - 1; idx >= 1; idx--) {
          if (stack[idx].tag === closeTag) {
            stack.length = idx;
            break;
          }
        }
      }
    } else if (openTag !== undefined) {
      const node: XmlNode = {
        tag: openTag,
        attrs: attrStr ? parseXmlAttributes(attrStr) : {},
        children: [],
      };
      current.children.push(node);
      if (!selfClosing) {
        stack.push(node);
      }
    } else if (textNode !== undefined) {
      current.children.push(decodeXmlEntities(textNode));
    }
  }

  return root;
}

function localTagName(tag: string): string {
  const colonIdx = tag.indexOf(":");
  return colonIdx >= 0 ? tag.slice(colonIdx + 1) : tag;
}

function getAttr(node: XmlNode, localName: string): string | undefined {
  if (node.attrs[localName] !== undefined) return node.attrs[localName];
  if (node.attrs[`w:${localName}`] !== undefined) {
    return node.attrs[`w:${localName}`];
  }
  for (const [key, val] of Object.entries(node.attrs)) {
    if (localTagName(key) === localName) return val;
  }
  return undefined;
}

function classifyHeadingName(rawName: string): BlockType | null {
  const normalized = rawName.trim().toLowerCase();
  if (!normalized) return null;

  if (normalized === "title" || normalized === "标题") {
    return "heading-1";
  }
  if (normalized === "subtitle" || normalized === "副标题") {
    return "heading-2";
  }

  const headingMatch = normalized.match(
    /^(?:heading|标题|제목|überschrift|titre)\s*[-_]?\s*([1-9])$/i
  );
  if (headingMatch) {
    const level = parseInt(headingMatch[1], 10);
    if (level === 1) return "heading-1";
    if (level === 2) return "heading-2";
    return "heading-3";
  }

  return null;
}

function classifyOutlineLevel(val: string | undefined): BlockType | null {
  if (val === undefined) return null;
  const level = parseInt(val, 10);
  if (!Number.isFinite(level) || level < 0 || level >= 9) return null;
  if (level === 0) return "heading-1";
  if (level === 1) return "heading-2";
  return "heading-3";
}

function parseStylesMap(stylesXml: string): Map<string, BlockType> {
  const map = new Map<string, BlockType>();
  const tree = parseXmlTree(stylesXml);

  function visit(node: XmlNode) {
    if (localTagName(node.tag) === "style") {
      const styleId = getAttr(node, "styleId");
      if (styleId) {
        let detected: BlockType | null = classifyHeadingName(styleId);
        for (const child of node.children) {
          if (typeof child === "string") continue;
          const childTag = localTagName(child.tag);
          if (childTag === "name") {
            const nameVal = getAttr(child, "val");
            if (nameVal) {
              detected = classifyHeadingName(nameVal) ?? detected;
            }
          } else if (childTag === "pPr") {
            for (const pChild of child.children) {
              if (
                typeof pChild !== "string" &&
                localTagName(pChild.tag) === "outlineLvl"
              ) {
                detected =
                  detected ?? classifyOutlineLevel(getAttr(pChild, "val"));
              }
            }
          }
        }
        if (detected) {
          map.set(styleId, detected);
        }
      }
      return;
    }

    for (const child of node.children) {
      if (typeof child !== "string") {
        visit(child);
      }
    }
  }

  visit(tree);
  return map;
}

const SKIPPED_PARAGRAPH_SUBTREES = new Set([
  "pPr",
  "rPr",
  "del",
  "instrText",
  "proofErr",
  "commentRangeStart",
  "commentRangeEnd",
]);

function extractParagraphText(pNode: XmlNode): string {
  const chunks: string[] = [];

  function walk(node: XmlNode) {
    const local = localTagName(node.tag);
    if (SKIPPED_PARAGRAPH_SUBTREES.has(local)) {
      return;
    }
    if (local === "t") {
      for (const child of node.children) {
        if (typeof child === "string") {
          chunks.push(child);
        }
      }
      return;
    }
    if (local === "tab" || local === "br" || local === "cr") {
      chunks.push(" ");
      return;
    }
    for (const child of node.children) {
      if (typeof child !== "string") {
        walk(child);
      }
    }
  }

  walk(pNode);
  return chunks.join("").replace(/\s+/g, " ").trim();
}

function detectParagraphBlockType(
  pNode: XmlNode,
  stylesMap: Map<string, BlockType>
): BlockType {
  for (const child of pNode.children) {
    if (typeof child === "string" || localTagName(child.tag) !== "pPr") {
      continue;
    }
    let fromOutline: BlockType | null = null;
    for (const prop of child.children) {
      if (typeof prop === "string") continue;
      const propTag = localTagName(prop.tag);
      if (propTag === "pStyle") {
        const val = getAttr(prop, "val");
        if (val) {
          const fromMap = stylesMap.get(val);
          if (fromMap) return fromMap;
          const fromName = classifyHeadingName(val);
          if (fromName) return fromName;
        }
      } else if (propTag === "outlineLvl") {
        fromOutline = classifyOutlineLevel(getAttr(prop, "val"));
      }
    }
    if (fromOutline) return fromOutline;
  }
  return "paragraph";
}

export async function parseDocxBytes(
  bytes: Uint8Array,
  filename = "document.docx",
  options?: { sourceLang?: Language }
): Promise<BilingualDocument> {
  if (bytes.byteLength > MAX_UPLOAD_FILE_BYTES) {
    throw new DocParseError(
      "FILE_TOO_LARGE",
      "上传的文档体积超过 15 MB 上限，请压缩图片或按章节拆分后再上传。"
    );
  }

  if (hasOle2Signature(bytes)) {
    throw new DocParseError(
      "LEGACY_DOC",
      "检测到旧版 Word (.doc) 二进制格式。请先在 Word 中将文件“另存为 .docx”后再上传。"
    );
  }

  let zip: JSZip;
  try {
    zip = await JSZip.loadAsync(bytes);
  } catch {
    throw new DocParseError(
      "CORRUPT_DOCX",
      "无法解析该 .docx 文件，请确认文件未损坏且为标准 Word (.docx) 格式。"
    );
  }

  const docXmlFile = zip.file("word/document.xml");
  if (!docXmlFile) {
    throw new DocParseError(
      "CORRUPT_DOCX",
      "该文件缺少 word/document.xml，不是有效的 Word (.docx) 文档。"
    );
  }

  const stylesFile = zip.file("word/styles.xml");
  const stylesXml = stylesFile ? await stylesFile.async("string") : "";
  if (stylesXml.length > MAX_DOCX_XML_CHARS) {
    throw new DocParseError(
      "FILE_TOO_LARGE",
      "该 .docx 样式表体积异常过大，已中止解析以保护浏览器响应。"
    );
  }
  const stylesMap = stylesXml
    ? parseStylesMap(stylesXml)
    : new Map<string, BlockType>();

  const documentXml = await docXmlFile.async("string");
  if (documentXml.length > MAX_DOCX_XML_CHARS) {
    throw new DocParseError(
      "FILE_TOO_LARGE",
      "该 .docx 解压后的正文 XML 超过安全上限，请按章节拆分后上传。"
    );
  }
  const tree = parseXmlTree(documentXml);

  const rawBlocks: RawBlock[] = [];

  function collectParagraphs(node: XmlNode) {
    const local = localTagName(node.tag);
    if (local === "sectPr") return;

    if (local === "p") {
      const text = extractParagraphText(node);
      if (text) {
        const blockType = detectParagraphBlockType(node, stylesMap);
        rawBlocks.push({ type: blockType, text });
      }
      return;
    }

    for (const child of node.children) {
      if (typeof child !== "string") {
        collectParagraphs(child);
      }
    }
  }

  collectParagraphs(tree);

  const cleanBaseTitle = filename.replace(/\.docx$/i, "").trim() || "Word 文档";
  return buildDocumentFromRawBlocks(rawBlocks, {
    title: cleanBaseTitle,
    sourceLabel: filename,
    initialStatus: "queued",
    sourceLang: options?.sourceLang,
  });
}

export async function parseUploadedFile(
  filename: string,
  bytes: Uint8Array
): Promise<BilingualDocument> {
  if (bytes.byteLength > MAX_UPLOAD_FILE_BYTES) {
    throw new DocParseError(
      "FILE_TOO_LARGE",
      "上传的文件体积超过 15 MB 上限，请拆分文稿后再导入。"
    );
  }

  const trimmedName = filename.trim();

  if (isLegacyDocFilename(trimmedName) || hasOle2Signature(bytes)) {
    throw new DocParseError(
      "LEGACY_DOC",
      "暂不支持旧版 .doc 格式，请先在 Word 中将文件“另存为 .docx”后再上传。"
    );
  }

  if (/\.docx$/i.test(trimmedName)) {
    return parseDocxBytes(bytes, trimmedName);
  }

  if (/\.txt$/i.test(trimmedName)) {
    let decoded: string;
    try {
      const decoder = new TextDecoder("utf-8", { fatal: true });
      decoded = decoder.decode(bytes);
    } catch {
      throw new DocParseError(
        "INVALID_UTF8",
        "文本文件编码不是有效的 UTF-8，请将 .txt 另存为 UTF-8 编码后再上传。"
      );
    }
    const baseTitle = trimmedName.replace(/\.txt$/i, "").trim() || "文本文件";
    return parseBilingualInputText(decoded, {
      title: baseTitle,
      sourceLabel: trimmedName,
    });
  }

  throw new DocParseError(
    "UNSUPPORTED_FORMAT",
    "不支持的文件格式。请上传中/英文 .docx 或 UTF-8 编码的 .txt 文件（旧版 .doc 请另存为 .docx）。"
  );
}
