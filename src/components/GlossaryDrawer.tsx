"use client";

import React, { useRef, useState } from "react";
import { parseBulkGlossaryInput } from "@/lib/glossaryMatcher";
import type { GlossaryEntry, GlossaryTermPair } from "@/lib/types";

export interface GlossaryDrawerProps {
  isOpen: boolean;
  entries: GlossaryEntry[];
  mismatchPairCount: number;
  onAddEntry: (en: string, zh: string) => void;
  onBulkImportEntries: (pairs: GlossaryTermPair[]) => void;
  onExportTsv: () => void;
  onBatchRetranslateMismatches: () => void;
  onToggleEntry: (id: string) => void;
  onRemoveEntry: (id: string) => void;
  onLoadSampleTerms: () => void;
  onClose: () => void;
}

export function GlossaryDrawer({
  isOpen,
  entries,
  mismatchPairCount,
  onAddEntry,
  onBulkImportEntries,
  onExportTsv,
  onBatchRetranslateMismatches,
  onToggleEntry,
  onRemoveEntry,
  onLoadSampleTerms,
  onClose,
}: GlossaryDrawerProps) {
  const [enTerm, setEnTerm] = useState<string>("");
  const [zhTerm, setZhTerm] = useState<string>("");
  const [showBulkBox, setShowBulkBox] = useState<boolean>(false);
  const [bulkText, setBulkText] = useState<string>("");
  const [bulkHint, setBulkHint] = useState<string | null>(null);
  const bulkFileInputRef = useRef<HTMLInputElement | null>(null);

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!enTerm.trim() || !zhTerm.trim()) return;
    onAddEntry(enTerm.trim(), zhTerm.trim());
    setEnTerm("");
    setZhTerm("");
  };

  const handleParseAndImport = () => {
    const parsed = parseBulkGlossaryInput(bulkText);
    if (parsed.length === 0) {
      setBulkHint(
        "未识别到有效术语对。请每行输入一对（支持 Excel 复制的 Tab 分隔、英文 -> 中文、英文, 中文 或 JSON）。"
      );
      return;
    }
    onBulkImportEntries(parsed);
    setBulkText("");
    setBulkHint(null);
    setShowBulkBox(false);
  };

  const handleGlossaryFileChange = async (
    e: React.ChangeEvent<HTMLInputElement>
  ) => {
    const file = e.target.files?.[0];
    e.target.value = "";
    if (!file) return;
    try {
      const text = await file.text();
      const parsed = parseBulkGlossaryInput(text);
      if (parsed.length === 0) {
        setBulkHint("所选文件中未识别出有效的中英术语列。");
        setShowBulkBox(true);
        return;
      }
      onBulkImportEntries(parsed);
      setBulkHint(null);
      setShowBulkBox(false);
    } catch {
      setBulkHint("读取术语文件失败，请确认文件为 UTF-8 编码。");
      setShowBulkBox(true);
    }
  };

  return (
    <section
      className="glossary-drawer"
      aria-label="专业术语表管理面板"
      data-testid="glossary-drawer"
    >
      <div className="glossary-drawer-inner">
        <div className="glossary-top-row">
          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "10px",
              flexWrap: "wrap",
            }}
          >
            <strong style={{ fontSize: "0.875rem" }}>
              客定专业术语表（重译、改写与正文实时巡检自动对齐）
            </strong>
            <span
              style={{
                fontSize: "0.79rem",
                color: "var(--ink-muted)",
              }}
            >
              已启用 {entries.filter((e) => e.enabled).length} /{" "}
              {entries.length} 条
            </span>

            {mismatchPairCount > 0 && (
              <button
                type="button"
                data-testid="batch-retranslate-glossary-btn"
                className="btn btn-xs glossary-mismatch-batch-btn"
                onClick={onBatchRetranslateMismatches}
              >
                批量重译未对齐句 ({mismatchPairCount})
              </button>
            )}
          </div>

          <div
            style={{
              display: "flex",
              alignItems: "center",
              gap: "6px",
              flexWrap: "wrap",
            }}
          >
            <input
              ref={bulkFileInputRef}
              type="file"
              accept=".tsv,.csv,.txt,.json"
              data-testid="glossary-file-input"
              className="hidden-file-input"
              onChange={handleGlossaryFileChange}
            />
            <button
              type="button"
              data-testid="toggle-bulk-glossary-btn"
              className="btn btn-ghost btn-xs"
              onClick={() => {
                setBulkHint(null);
                setShowBulkBox((prev) => !prev);
              }}
            >
              {showBulkBox ? "收起批量导入" : "批量粘贴 / 导入"}
            </button>
            {entries.length > 0 && (
              <button
                type="button"
                data-testid="export-glossary-tsv-btn"
                className="btn btn-ghost btn-xs"
                onClick={onExportTsv}
              >
                导出 .tsv
              </button>
            )}
            <button
              type="button"
              data-testid="load-sample-glossary-btn"
              className="btn btn-ghost btn-xs"
              onClick={onLoadSampleTerms}
            >
              载入示例术语
            </button>
            <button
              type="button"
              className="btn btn-ghost btn-xs"
              onClick={onClose}
            >
              收起
            </button>
          </div>
        </div>

        {showBulkBox && (
          <div
            className="glossary-bulk-box"
            data-testid="glossary-bulk-box"
          >
            <textarea
              data-testid="bulk-glossary-textarea"
              className="glossary-bulk-textarea"
              rows={3}
              placeholder={
                "可直接从 Excel / 表格复制两列粘贴（英文 [Tab] 中文），或每行输入：\nthermocouple -> 热电偶\ncalibration log, 标定日志"
              }
              value={bulkText}
              onChange={(e) => {
                setBulkText(e.target.value);
                setBulkHint(null);
              }}
            />
            {bulkHint && (
              <p
                className="form-hint"
                style={{ color: "var(--danger-ink)", marginTop: "4px" }}
              >
                {bulkHint}
              </p>
            )}
            <div className="glossary-bulk-actions">
              <button
                type="button"
                data-testid="upload-glossary-file-btn"
                className="btn btn-xs"
                onClick={() => bulkFileInputRef.current?.click()}
              >
                从文件导入 (.tsv / .csv / .json)
              </button>
              <div style={{ display: "flex", gap: "6px" }}>
                <button
                  type="button"
                  className="btn btn-ghost btn-xs"
                  onClick={() => setShowBulkBox(false)}
                >
                  取消
                </button>
                <button
                  type="button"
                  data-testid="confirm-bulk-glossary-btn"
                  className="btn btn-primary btn-xs"
                  disabled={!bulkText.trim()}
                  onClick={handleParseAndImport}
                >
                  解析并导入
                </button>
              </div>
            </div>
          </div>
        )}

        <form className="glossary-add-row" onSubmit={handleSubmit}>
          <input
            type="text"
            data-testid="glossary-en-input"
            className="text-input"
            placeholder="英文术语（如 thermocouple / calibration log）"
            value={enTerm}
            onChange={(e) => setEnTerm(e.target.value)}
          />
          <input
            type="text"
            data-testid="glossary-zh-input"
            className="text-input"
            placeholder="锁定中文译法（如 热电偶 / 标定日志）"
            value={zhTerm}
            onChange={(e) => setZhTerm(e.target.value)}
          />
          <button
            type="submit"
            data-testid="glossary-add-btn"
            className="btn btn-primary"
            style={{ height: "36px" }}
            disabled={!enTerm.trim() || !zhTerm.trim()}
          >
            添加术语
          </button>
        </form>

        {entries.length === 0 ? (
          <p className="form-hint">
            暂无自定义术语。添加或从表格批量粘贴后，正文会自动巡检未对齐译文，并在重译与改写时强制锁定译法。
          </p>
        ) : (
          <div className="glossary-tags-list" data-testid="glossary-tags-list">
            {entries.map((entry) => (
              <span
                key={entry.id}
                className="glossary-chip"
                data-enabled={entry.enabled ? "true" : "false"}
              >
                <input
                  type="checkbox"
                  checked={entry.enabled}
                  aria-label={`启用术语 ${entry.en}`}
                  onChange={() => onToggleEntry(entry.id)}
                  style={{ accentColor: "var(--accent-primary)" }}
                />
                <span>
                  <strong>{entry.en}</strong> → {entry.zh}
                </span>
                <button
                  type="button"
                  className="glossary-chip-remove"
                  aria-label={`删除术语 ${entry.en}`}
                  onClick={() => onRemoveEntry(entry.id)}
                >
                  ×
                </button>
              </span>
            ))}
          </div>
        )}
      </div>
    </section>
  );
}
