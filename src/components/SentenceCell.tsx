"use client";

import React, { useMemo, useRef, useState } from "react";
import {
  REWRITE_STYLE_LABELS,
  type Language,
  type RewriteStyle,
  type TypoIssue,
} from "@/lib/types";

export type CellSubmenuKind = "rewrite" | "more";

export interface SentenceCellProps {
  pairId: string;
  lang: Language;
  text: string;
  placeholder?: string;
  isFocusedCell: boolean;
  hasNextInBlock: boolean;
  canDeletePair: boolean;
  openCellSubmenu: CellSubmenuKind | null;
  onToggleCellSubmenu: (
    pairId: string,
    lang: Language,
    submenu: CellSubmenuKind | null
  ) => void;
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
  onSplitPair: (
    pairId: string,
    lang: Language,
    cursorOffset: number | null
  ) => void;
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
  openCellSubmenu,
  onToggleCellSubmenu,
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
  onSplitPair,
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
          id={`proofread-${pairId}-${lang}`}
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
              onToggleCellSubmenu(pairId, lang, null);
              onBlurCell(pairId, lang);
            }}
            onKeyDown={(e) => {
              if (
                e.key === "Escape" &&
                !isComposingRef.current &&
                openCellSubmenu !== null
              ) {
                e.stopPropagation();
                onToggleCellSubmenu(pairId, lang, null);
              }
            }}
            onCompositionStart={() => {
              isComposingRef.current = true;
              onToggleCellSubmenu(pairId, lang, null);
              onCompositionStartCell(pairId, lang);
            }}
            onCompositionEnd={(e) => {
              isComposingRef.current = false;
              onCompositionEndCell(pairId, lang, e.currentTarget.value);
            }}
            onChange={(e) => {
              if (openCellSubmenu !== null) {
                onToggleCellSubmenu(pairId, lang, null);
              }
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
          onMouseDown={(e) => e.preventDefault()}
          onClick={(e) => e.stopPropagation()}
        >
          {hasText ? (
            <>
              <div className="cell-chip-anchor">
                <button
                  type="button"
                  tabIndex={-1}
                  data-testid={`cell-rewrite-btn-${pairId}-${lang}`}
                  aria-expanded={openCellSubmenu === "rewrite"}
                  className="cell-chip-btn"
                  title="就地生成同语种改写对比"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    onToggleCellSubmenu(
                      pairId,
                      lang,
                      openCellSubmenu === "rewrite" ? null : "rewrite"
                    )
                  }
                >
                  改写 ▾
                </button>
                {openCellSubmenu === "rewrite" && (
                  <div
                    className="cell-inline-submenu cell-inline-submenu-left"
                    role="menu"
                    data-testid={`cell-rewrite-menu-${pairId}-${lang}`}
                    onMouseDown={(e) => e.preventDefault()}
                  >
                    {(["natural", "concise", "formal"] as RewriteStyle[]).map(
                      (st) => (
                        <button
                          key={st}
                          type="button"
                          role="menuitem"
                          tabIndex={-1}
                          data-testid={`cell-rewrite-${st}-${pairId}-${lang}`}
                          className="cell-submenu-item"
                          onMouseDown={(e) => e.preventDefault()}
                          onClick={() => {
                            onToggleCellSubmenu(pairId, lang, null);
                            onQuickRewrite(pairId, lang, st);
                          }}
                        >
                          {REWRITE_STYLE_LABELS[st]}
                        </button>
                      )
                    )}
                  </div>
                )}
              </div>

              <button
                type="button"
                tabIndex={-1}
                data-testid={`split-pair-${pairId}-${lang}`}
                className="cell-chip-btn"
                title="按光标位置或句中标点拆分为两句"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onToggleCellSubmenu(pairId, lang, null);
                  const cursorOffset = textareaRef.current
                    ? textareaRef.current.selectionStart
                    : null;
                  onSplitPair(pairId, lang, cursorOffset);
                }}
              >
                拆分
              </button>

              <button
                type="button"
                tabIndex={-1}
                data-testid={`copy-sentence-${pairId}-${lang}`}
                className="cell-chip-btn"
                title="复制当前单句"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => {
                  onToggleCellSubmenu(pairId, lang, null);
                  onCopySentence(text, lang);
                }}
              >
                复制
              </button>

              <div className="cell-chip-anchor">
                <button
                  type="button"
                  tabIndex={-1}
                  data-testid={`cell-more-btn-${pairId}-${lang}`}
                  aria-label="更多句对结构操作"
                  aria-expanded={openCellSubmenu === "more"}
                  className="cell-chip-btn"
                  title="插句、合并或删除"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    onToggleCellSubmenu(
                      pairId,
                      lang,
                      openCellSubmenu === "more" ? null : "more"
                    )
                  }
                >
                  ⋯
                </button>
                {openCellSubmenu === "more" && (
                  <div
                    className="cell-inline-submenu cell-inline-submenu-right"
                    role="menu"
                    data-testid={`cell-more-menu-${pairId}-${lang}`}
                    onMouseDown={(e) => e.preventDefault()}
                  >
                    <button
                      type="button"
                      role="menuitem"
                      tabIndex={-1}
                      data-testid={`insert-after-${pairId}-${lang}`}
                      className="cell-submenu-item"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() => {
                        onToggleCellSubmenu(pairId, lang, null);
                        onInsertPairAfter(pairId);
                      }}
                    >
                      + 在下方插句
                    </button>
                    {hasNextInBlock && (
                      <button
                        type="button"
                        role="menuitem"
                        tabIndex={-1}
                        data-testid={`merge-next-${pairId}-${lang}`}
                        className="cell-submenu-item"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          onToggleCellSubmenu(pairId, lang, null);
                          onMergeWithNext(pairId);
                        }}
                      >
                        合并下一句
                      </button>
                    )}
                    {canDeletePair && (
                      <button
                        type="button"
                        role="menuitem"
                        tabIndex={-1}
                        data-testid={`delete-pair-${pairId}-${lang}`}
                        className="cell-submenu-item cell-submenu-item-danger"
                        onMouseDown={(e) => e.preventDefault()}
                        onClick={() => {
                          onToggleCellSubmenu(pairId, lang, null);
                          onDeletePair(pairId);
                        }}
                      >
                        删除此句
                      </button>
                    )}
                  </div>
                )}
              </div>
            </>
          ) : (
            <>
              <button
                type="button"
                tabIndex={-1}
                className="cell-chip-btn"
                data-testid={`insert-after-${pairId}-${lang}`}
                title="在当前句下方插入新句对"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onInsertPairAfter(pairId)}
              >
                +插句
              </button>
              {canDeletePair && (
                <button
                  type="button"
                  tabIndex={-1}
                  className="cell-chip-btn cell-chip-btn-danger"
                  data-testid={`delete-pair-${pairId}-${lang}`}
                  title="删除此空句对"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onDeletePair(pairId)}
                >
                  删除
                </button>
              )}
            </>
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
