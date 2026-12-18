"use client";

import React from "react";
import type { ExtendedSentencePair } from "@/lib/editorState";
import type { GlossaryMismatch } from "@/lib/glossaryMatcher";
import {
  REWRITE_STYLE_LABELS,
  type Language,
  type RewriteProposal,
  type RewriteStyle,
  type TranslationDirection,
  type TypoIssue,
} from "@/lib/types";
import { SentenceCell, type CellSubmenuKind } from "./SentenceCell";

const REWRITE_STYLES: RewriteStyle[] = ["natural", "concise", "formal"];

export interface SentencePairRowProps {
  pair: ExtendedSentencePair;
  sentenceIndex: number;
  hasNextInBlock: boolean;
  canDeletePair: boolean;
  isSearchHidden?: boolean;
  isHovered: boolean;
  isActive: boolean;
  focusedLang: Language | null;
  activeCellSubmenuKey: string | null;
  onToggleCellSubmenu: (
    pairId: string,
    lang: Language,
    submenu: CellSubmenuKind | null
  ) => void;
  batchCompletedCount: number;
  batchTotalCount: number;
  batchPaused: boolean;
  enTypoIssues: TypoIssue[];
  zhTypoIssues: TypoIssue[];
  glossaryMismatches: GlossaryMismatch[];
  openTypoId: string | null;
  rewriteProposal: RewriteProposal | null;
  onOpenTypo: (issueId: string | null) => void;
  onApplyTypo: (issueId: string) => void;
  onIgnoreTypo: (issueId: string) => void;
  onRetranslateForGlossary: (pairId: string) => void;
  onIgnoreGlossaryMismatches: (pairId: string, entryIds: string[]) => void;
  onHoverEnter: (pairId: string) => void;
  onHoverLeave: (pairId: string) => void;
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
  onRetryPair: (pairId: string) => void;
  onResolveConflict: (
    pairId: string,
    direction: TranslationDirection
  ) => void;
  onRequestRewriteStyle: (
    pairId: string,
    lang: Language,
    style: RewriteStyle
  ) => void;
  onAdoptRewrite: () => void;
  onCancelRewrite: () => void;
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

function parseOpenSubmenuForCell(
  activeKey: string | null,
  pairId: string,
  lang: Language
): CellSubmenuKind | null {
  if (!activeKey) return null;
  if (activeKey === `${pairId}:${lang}:rewrite`) return "rewrite";
  if (activeKey === `${pairId}:${lang}:more`) return "more";
  return null;
}

export function SentencePairRow({
  pair,
  sentenceIndex,
  hasNextInBlock,
  canDeletePair,
  isSearchHidden = false,
  isHovered,
  isActive,
  focusedLang,
  activeCellSubmenuKey,
  onToggleCellSubmenu,
  batchCompletedCount,
  batchTotalCount,
  batchPaused,
  enTypoIssues,
  zhTypoIssues,
  glossaryMismatches,
  openTypoId,
  rewriteProposal,
  onOpenTypo,
  onApplyTypo,
  onIgnoreTypo,
  onRetranslateForGlossary,
  onIgnoreGlossaryMismatches,
  onHoverEnter,
  onHoverLeave,
  onFocusCell,
  onBlurCell,
  onEditText,
  onCompositionStartCell,
  onCompositionEndCell,
  onRetryPair,
  onResolveConflict,
  onRequestRewriteStyle,
  onAdoptRewrite,
  onCancelRewrite,
  onSplitPair,
  onCopySentence,
  onInsertPairAfter,
  onMergeWithNext,
  onDeletePair,
}: SentencePairRowProps) {
  const isConflict = pair.status === "conflict";
  const dir: TranslationDirection = pair.activeDirection ?? "en-to-zh";

  const enPlaceholder =
    pair.status === "queued" && dir === "zh-to-en"
      ? batchPaused
        ? "待翻译英文（可点击上方“继续翻译”或直接手写）…"
        : batchTotalCount > 0
          ? `等待分批英译（已完成 ${batchCompletedCount}/${batchTotalCount}）…`
          : "等待翻译为英文…"
      : pair.status === "translating" && dir === "zh-to-en" && !pair.en
        ? "正在生成英文译文…"
        : "点击输入英文句子…";

  const zhPlaceholder =
    pair.status === "queued" && dir === "en-to-zh"
      ? batchPaused
        ? "待翻译中文（可点击上方“继续翻译”或直接手写）…"
        : batchTotalCount > 0
          ? `等待分批翻译（已完成 ${batchCompletedCount}/${batchTotalCount}）…`
          : "等待翻译…"
      : pair.status === "translating" && dir === "en-to-zh" && !pair.zh
        ? "正在生成译文…"
        : "点击输入中文译文…";

  const formattedIndex =
    sentenceIndex < 10 ? `0${sentenceIndex}` : `${sentenceIndex}`;

  const enSubmenu = parseOpenSubmenuForCell(
    activeCellSubmenuKey,
    pair.id,
    "en"
  );
  const zhSubmenu = parseOpenSubmenuForCell(
    activeCellSubmenuKey,
    pair.id,
    "zh"
  );
  const hasOpenMenu = enSubmenu !== null || zhSubmenu !== null;

  return (
    <div
      id={`pair-row-${pair.id}`}
      data-testid={`pair-row-${pair.id}`}
      data-pair-id={pair.id}
      data-hovered={isHovered ? "true" : "false"}
      data-active={isActive ? "true" : "false"}
      data-menu-open={hasOpenMenu ? "true" : "false"}
      data-conflict={isConflict ? "true" : "false"}
      data-search-dimmed={isSearchHidden ? "true" : "false"}
      className="sentence-pair-row"
      onMouseLeave={() => onHoverLeave(pair.id)}
    >
      <span className="pair-index-gutter" aria-hidden="true">
        {formattedIndex}
      </span>

      <SentenceCell
        pairId={pair.id}
        lang="en"
        text={pair.en}
        placeholder={enPlaceholder}
        isFocusedCell={focusedLang === "en"}
        hasNextInBlock={hasNextInBlock}
        canDeletePair={canDeletePair}
        openCellSubmenu={enSubmenu}
        onToggleCellSubmenu={onToggleCellSubmenu}
        typoIssues={enTypoIssues}
        openTypoId={openTypoId}
        onOpenTypo={onOpenTypo}
        onApplyTypo={onApplyTypo}
        onIgnoreTypo={onIgnoreTypo}
        onHoverEnter={onHoverEnter}
        onFocusCell={onFocusCell}
        onBlurCell={onBlurCell}
        onEditText={onEditText}
        onCompositionStartCell={onCompositionStartCell}
        onCompositionEndCell={onCompositionEndCell}
        onQuickRewrite={onRequestRewriteStyle}
        onSplitPair={onSplitPair}
        onCopySentence={onCopySentence}
        onInsertPairAfter={onInsertPairAfter}
        onMergeWithNext={onMergeWithNext}
        onDeletePair={onDeletePair}
      />

      <SentenceCell
        pairId={pair.id}
        lang="zh"
        text={pair.zh}
        placeholder={zhPlaceholder}
        isFocusedCell={focusedLang === "zh"}
        hasNextInBlock={hasNextInBlock}
        canDeletePair={canDeletePair}
        openCellSubmenu={zhSubmenu}
        onToggleCellSubmenu={onToggleCellSubmenu}
        typoIssues={zhTypoIssues}
        openTypoId={openTypoId}
        onOpenTypo={onOpenTypo}
        onApplyTypo={onApplyTypo}
        onIgnoreTypo={onIgnoreTypo}
        onHoverEnter={onHoverEnter}
        onFocusCell={onFocusCell}
        onBlurCell={onBlurCell}
        onEditText={onEditText}
        onCompositionStartCell={onCompositionStartCell}
        onCompositionEndCell={onCompositionEndCell}
        onQuickRewrite={onRequestRewriteStyle}
        onSplitPair={onSplitPair}
        onCopySentence={onCopySentence}
        onInsertPairAfter={onInsertPairAfter}
        onMergeWithNext={onMergeWithNext}
        onDeletePair={onDeletePair}
      />

      {pair.status === "idle" && glossaryMismatches.length > 0 && (
        <div
          className="pair-glossary-hint"
          data-testid={`glossary-hint-${pair.id}`}
        >
          <span>
            术语待对齐：
            {glossaryMismatches
              .map((m) => `${m.en} → ${m.zh}`)
              .join("；")}
          </span>
          <div className="pair-glossary-hint-actions">
            <button
              type="button"
              tabIndex={-1}
              data-testid={`retranslate-glossary-${pair.id}`}
              className="btn btn-xs"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() => onRetranslateForGlossary(pair.id)}
            >
              按术语重译
            </button>
            <button
              type="button"
              tabIndex={-1}
              data-testid={`ignore-glossary-${pair.id}`}
              className="btn btn-ghost btn-xs"
              onMouseDown={(e) => e.preventDefault()}
              onClick={() =>
                onIgnoreGlossaryMismatches(
                  pair.id,
                  glossaryMismatches.map((m) => m.entryId)
                )
              }
            >
              忽略
            </button>
          </div>
        </div>
      )}

      {pair.status !== "idle" && (
        <div
          className="pair-status-bar"
          data-testid={`pair-status-${pair.id}`}
        >
          {pair.status === "translating" && (
            <span className="status-label-translating">
              <span className="spinner-dot" aria-hidden="true" />
              <span>翻译中</span>
            </span>
          )}

          {pair.status === "queued" && (
            <span className="status-label-queued">
              <span>
                {batchPaused
                  ? "已分句待译（配置 API 或点击上方“继续翻译”后自动补齐）"
                  : `等待分批翻译 · 当前进度 ${batchCompletedCount}/${Math.max(
                      batchTotalCount,
                      1
                    )}`}
              </span>
            </span>
          )}

          {(pair.status === "error" || pair.status === "missing_key") && (
            <div className="status-label-error">
              <span>
                {pair.errorMessage ??
                  (pair.status === "missing_key"
                    ? "未检测到可用密钥，可点击右上角「客定 API」填入密钥或配置服务端 GEMINI_API_KEY。"
                    : "该句翻译请求失败。")}
              </span>
              <button
                type="button"
                id={`retry-btn-${pair.id}`}
                data-testid={`retry-btn-${pair.id}`}
                className="btn btn-xs"
                onMouseDown={(e) => e.preventDefault()}
                onClick={() => onRetryPair(pair.id)}
              >
                重试
              </button>
            </div>
          )}

          {pair.status === "conflict" && (
            <div className="status-label-conflict">
              <span>
                翻译返回前另一侧已手改，已保留两边文字，请选择重译基准：
              </span>
              <div className="conflict-actions">
                <button
                  type="button"
                  id={`resolve-en-${pair.id}`}
                  data-testid={`resolve-en-${pair.id}`}
                  className="btn btn-xs"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onResolveConflict(pair.id, "en-to-zh")}
                >
                  以英文为准重译
                </button>
                <button
                  type="button"
                  id={`resolve-zh-${pair.id}`}
                  data-testid={`resolve-zh-${pair.id}`}
                  className="btn btn-xs"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() => onResolveConflict(pair.id, "zh-to-en")}
                >
                  以中文为准重译
                </button>
              </div>
            </div>
          )}
        </div>
      )}

      {rewriteProposal && (
        <div
          id={`rewrite-panel-${pair.id}`}
          data-testid={`rewrite-panel-${pair.id}`}
          className="rewrite-comparison-panel"
        >
          <div className="rewrite-panel-top">
            <span className="rewrite-panel-title">
              <span>
                {rewriteProposal.lang === "en" ? "英文改写对比" : "中文改写对比"}
              </span>
            </span>
            <div
              className="rewrite-style-pills"
              role="group"
              aria-label="切换改写风格"
            >
              {REWRITE_STYLES.map((st) => (
                <button
                  key={st}
                  type="button"
                  data-testid={`inline-rewrite-style-${st}`}
                  data-selected={rewriteProposal.style === st ? "true" : "false"}
                  className="style-pill-btn"
                  onMouseDown={(e) => e.preventDefault()}
                  onClick={() =>
                    onRequestRewriteStyle(pair.id, rewriteProposal.lang, st)
                  }
                >
                  {REWRITE_STYLE_LABELS[st]}
                </button>
              ))}
            </div>
          </div>

          <div className="rewrite-columns">
            <div className="rewrite-box">
              <div className="rewrite-box-caption">原句</div>
              <div
                className="rewrite-box-text"
                data-testid="rewrite-original-text"
              >
                {rewriteProposal.originalText}
              </div>
            </div>

            <div className="rewrite-box rewrite-box-suggested">
              <div className="rewrite-box-caption">
                建议（{REWRITE_STYLE_LABELS[rewriteProposal.style]}）
              </div>
              <div
                className="rewrite-box-text"
                data-testid="rewrite-suggested-text"
              >
                {rewriteProposal.status === "loading" && (
                  <span className="status-label-translating">
                    <span className="spinner-dot" aria-hidden="true" />
                    <span>正在生成改写建议…</span>
                  </span>
                )}
                {rewriteProposal.status === "ready" &&
                  rewriteProposal.rewrittenText}
                {(rewriteProposal.status === "error" ||
                  rewriteProposal.status === "missing_key") && (
                  <span className="status-label-error">
                    <span>
                      {rewriteProposal.errorMessage ?? "获取改写建议失败"}
                    </span>
                    <button
                      type="button"
                      className="btn btn-xs"
                      onMouseDown={(e) => e.preventDefault()}
                      onClick={() =>
                        onRequestRewriteStyle(
                          pair.id,
                          rewriteProposal.lang,
                          rewriteProposal.style
                        )
                      }
                    >
                      重试
                    </button>
                  </span>
                )}
              </div>
            </div>
          </div>

          <div className="rewrite-panel-actions">
            <button
              type="button"
              id="cancel-rewrite-btn"
              data-testid="cancel-rewrite-btn"
              className="btn btn-sm"
              onMouseDown={(e) => e.preventDefault()}
              onClick={onCancelRewrite}
            >
              取消
            </button>
            <button
              type="button"
              id="adopt-rewrite-btn"
              data-testid="adopt-rewrite-btn"
              className="btn btn-primary btn-sm"
              disabled={rewriteProposal.status !== "ready"}
              onMouseDown={(e) => e.preventDefault()}
              onClick={onAdoptRewrite}
            >
              采用
            </button>
          </div>
        </div>
      )}
    </div>
  );
}
