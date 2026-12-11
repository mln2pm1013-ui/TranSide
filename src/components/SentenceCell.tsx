"use client";

import React, { useMemo, useRef, useState } from "react";
import type { Language, RewriteStyle, TypoIssue } from "@/lib/types";

export interface SentenceCellProps {
  pairId: string;
  lang: Language;
  text: string;
  placeholder?: string;
  isFocusedCell: boolean;
  hasNextInBlock: boolean;
  canDeletePair: boolean;
  typoIssues: TypoIssue[];
  openTypoId: string | null;
  onOpenTypo: (issueId: string | null) => void;
  onApplyTypo: (issueId: string) => void;
  onIgnoreTypo: (issueId: string) => void;
  onHoverEnter: (pairId: string) => void;
  onFocusCell: (pairId: string, lang: Language) => void;
  onBlurCell: (pairId: string, lang: Language) => void;
  onEditText: (
    pairId: string,
    lang: Language,
    newText: string,
    isComposing: boolean
  ) => void;
  onCompositionStartCell: (pairId: string, lang: Language) => void;
  onCompositionEndCell: (
    pairId: string,
    lang: Language,
    committedText: string
  ) => void;
  onQuickRewrite: (pairId: string, lang: Language, style: RewriteStyle) => void;
  onCopySentence: (text: string, lang: Language) => void;
  onInsertPairAfter: (pairId: string) => void;
  onMergeWithNext: (pairId: string) => void;
  onDeletePair: (pairId: string) => void;
}

interface TextSegment {
  type: "plain" | "typo";
  content: string;
  issue?: TypoIssue;
}

function buildHighlightedSegments(
  text: string,
  issues: TypoIssue[]
): TextSegment[] {
  const validSorted = issues
    .filter(
      (issue) =>
        issue.status === "open" &&
        issue.sourceSnapshot === text &&
        issue.startOffset >= 0 &&
        issue.endOffset <= text.length &&
        issue.startOffset < issue.endOffset &&
        text.slice(issue.startOffset, issue.endOffset) === issue.original
    )
    .sort((a, b) => a.startOffset - b.startOffset);

  if (validSorted.length === 0) {
    return [{ type: "plain", content: text }];
  }

  const segments: TextSegment[] = [];
  let cursor = 0;

  for (const issue of validSorted) {
    if (issue.startOffset < cursor) continue;
    if (issue.startOffset > cursor) {
      segments.push({
        type: "plain",
        content: text.slice(cursor, issue.startOffset),
      });
    }
    segments.push({
      type: "typo",
      content: text.slice(issue.startOffset, issue.endOffset),
      issue,
    });
    cursor = issue.endOffset;
  }

  if (cursor < text.length) {
    segments.push({
      type: "plain",
      content: text.slice(cursor),
    });
  }

  return segments;
}

export function SentenceCell({
  pairId,
  lang,
  text,
  placeholder,
  isFocusedCell,
  hasNextInBlock,
  canDeletePair,
  typoIssues,
  openTypoId,
  onOpenTypo,
  onApplyTypo,
  onIgnoreTypo,
  onHoverEnter,
  onFocusCell,
  onBlurCell,
  onEditText,
  onCompositionStartCell,
  onCompositionEndCell,
  onQuickRewrite,
  onCopySentence,
  onInsertPairAfter,
  onMergeWithNext,
  onDeletePair,
}: SentenceCellProps) {
  const textareaRef = useRef<HTMLTextAreaElement | null>(null);
  const isComposingRef = useRef(false);
  const [isEditingDirect, setIsEditingDirect] = useState(false);

  const activeIssues = useMemo(
    () =>
      typoIssues.filter(
        (issue) =>
          issue.status === "open" &&
          issue.sourceSnapshot === text &&
          text.slice(issue.startOffset, issue.endOffset) === issue.original
      ),
    [typoIssues, text]
  );

  const activePopoverIssue = useMemo(
    () => activeIssues.find((item) => item.id === openTypoId) ?? null,
    [activeIssues, openTypoId]
  );

  const showProofreadOverlay = activeIssues.length > 0 && !isEditingDirect;

  const segments = useMemo(
    () =>
      showProofreadOverlay ? buildHighlightedSegments(text, activeIssues) : [],
    [showProofreadOverlay, text, activeIssues]
  );

  const switchToDirectEdit = () => {
    onOpenTypo(null);
    setIsEditingDirect(true);
    requestAnimationFrame(() => {
      const el = textareaRef.current;
      if (el) {
        el.focus();
        const len = el.value.length;
        el.setSelectionRange(len, len);
      }
    });
  };

  const cellClassName = `sentence-cell ${
    lang === "en" ? "sentence-cell-en" : "sentence-cell-zh"
  }`;

  const hasText = text.trim().length > 0;

  return (
    <div
      id={`cell-${pairId}-${lang}`}
      data-testid={`cell-${pairId}-${lang}`}
      className={cellClassName}
      onMouseEnter={() => onHoverEnter(pairId)}
      onClick={(e) => {
        if (
          (e.target as HTMLElement).closest(
            ".typo-inline-mark, .typo-popover, .cell-quick-bar"
          )
        ) {
          return;
        }
        if (showProofreadOverlay) {
          switchToDirectEdit();
          return;
        }
        if (
          textareaRef.current &&
          document.activeElement !== textareaRef.current
        ) {
          textareaRef.current.focus();
        }
      }}
    >
      <span className="mobile-lang-tag">
        {lang === "en" ? "英文 · EN" : "简体中文 · ZH"}
      </span>

      {showProofreadOverlay ? (
        <div
          className="sentence-rich-display prose-surface"
          data-testid={`proofread-${pairId}-${lang}`}
          tabIndex={0}
          role="textbox"
          aria-label={
            lang === "en" ? "英文句子（含纠错标记）" : "中文句子（含纠错标记）"
          }
          onKeyDown={(e) => {
            if (e.key === "Enter" || e.key === " ") {
              if ((e.target as HTMLElement) === e.currentTarget) {
                e.preventDefault();
                switchToDirectEdit();
              }
            }
          }}
        >
          {segments.map((seg, idx) =>
            seg.type === "typo" && seg.issue ? (
              <button
                key={seg.issue.id}
                type="button"
                id={`typo-mark-${seg.issue.id}`}
                data-testid={`typo-mark-${seg.issue.id}`}
                data-open={openTypoId === seg.issue.id ? "true" : "false"}
                className="typo-inline-mark"
                onClick={(e) => {
                  e.stopPropagation();
                  onFocusCell(pairId, lang);
                  onOpenTypo(
                    openTypoId === seg.issue!.id ? null : seg.issue!.id
                  );
                }}
              >
                {seg.content}
              </button>
            ) : (
              <span key={idx}>{seg.content}</span>
            )
          )}
        </div>
      ) : (
        <div
          className="auto-grow-wrap prose-surface"
          data-replicated-value={text || placeholder || ""}
        >
          <textarea
            ref={textareaRef}
            id={`input-${pairId}-${lang}`}
            data-testid={`input-${pairId}-${lang}`}
            className="sentence-textarea prose-surface"
            rows={1}
            value={text}
            placeholder={
              placeholder ??
              (lang === "en" ? "点击输入英文句子…" : "点击输入中文译文…")
            }
            aria-label={lang === "en" ? "英文句子编辑区" : "中文句子编辑区"}
            onFocus={() => {
              setIsEditingDirect(true);
              onFocusCell(pairId, lang);
            }}
            onBlur={() => {
              isComposingRef.current = false;
              setIsEditingDirect(false);
              onBlurCell(pairId, lang);
            }}
            onCompositionStart={() => {
              isComposingRef.current = true;
              onCompositionStartCell(pairId, lang);
            }}
            onCompositionEnd={(e) => {
              isComposingRef.current = false;
              onCompositionEndCell(pairId, lang, e.currentTarget.value);
            }}
            onChange={(e) => {
              onEditText(
                pairId,
                lang,
                e.target.value,
                isComposingRef.current
              );
            }}
          />
        </div>
      )}

      {isFocusedCell && !showProofreadOverlay && (
        <div
          className="cell-quick-bar"
          aria-label="当前句快捷操作"
          onClick={(e) => e.stopPropagation()}
        >
          {hasText && (
            <>
              <button
                type="button"
                className="cell-chip-btn"
                title="就地生成更自然的改写对比"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onQuickRewrite(pairId, lang, "natural")}
              >
                更自然
              </button>
              <button
                type="button"
                className="cell-chip-btn"
                title="就地生成更简洁的改写对比"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onQuickRewrite(pairId, lang, "concise")}
              >
                更简洁
              </button>
              <button
                type="button"
                className="cell-chip-btn"
                title="就地生成更正式的改写对比"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onQuickRewrite(pairId, lang, "formal")}
              >
                更正式
              </button>
              <button
                type="button"
                className="cell-chip-btn"
                title="复制当前单句"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onCopySentence(text, lang)}
              >
                复制
              </button>
            </>
          )}
          <button
            type="button"
            className="cell-chip-btn"
            data-testid={`insert-after-${pairId}-${lang}`}
            title="在当前句下方插入新句对"
            onMouseDown={(e) => e.preventDefault()}
            onClick={() => onInsertPairAfter(pairId)}
          >
            +插句
          </button>
          {hasNextInBlock && (
            <button
              type="button"
              className="cell-chip-btn"
              data-testid={`merge-next-${pairId}-${lang}`}
              title="将当前句对与同段下一句对合并"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onMergeWithNext(pairId)}
            >
              合并下句
            </button>
          )}
          {canDeletePair && !hasText && (
            <button
              type="button"
              className="cell-chip-btn"
              data-testid={`delete-pair-${pairId}-${lang}`}
              title="删除此空句对"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onDeletePair(pairId)}
            >
              删除
            </button>
          )}
        </div>
      )}

      {activePopoverIssue && (
        <div
          id={`typo-popover-${activePopoverIssue.id}`}
          data-testid={`typo-popover-${activePopoverIssue.id}`}
          className="typo-popover"
          onClick={(e) => e.stopPropagation()}
        >
          <div className="typo-popover-header">
            <span className="typo-word-original">
              {activePopoverIssue.original}
            </span>
            <span className="typo-arrow">→</span>
            <span className="typo-word-suggestion">
              {activePopoverIssue.suggestion}
            </span>
          </div>
          <p className="typo-reason">{activePopoverIssue.reason}</p>
          <div className="typo-popover-actions">
            <button
              type="button"
              id={`typo-apply-${activePopoverIssue.id}`}
              data-testid={`typo-apply-${activePopoverIssue.id}`}
              className="btn btn-primary btn-xs"
              onClick={() => onApplyTypo(activePopoverIssue.id)}
            >
              替换
            </button>
            <button
              type="button"
              id={`typo-ignore-${activePopoverIssue.id}`}
              data-testid={`typo-ignore-${activePopoverIssue.id}`}
              className="btn btn-xs"
              onClick={() => onIgnoreTypo(activePopoverIssue.id)}
            >
              忽略
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={switchToDirectEdit}
            >
              直接手改整句
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
