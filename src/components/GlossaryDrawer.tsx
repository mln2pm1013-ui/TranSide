"use client";

import React, { useState } from "react";
import type { GlossaryEntry } from "@/lib/types";

export interface GlossaryDrawerProps {
  isOpen: boolean;
  entries: GlossaryEntry[];
  onAddEntry: (en: string, zh: string) => void;
  onToggleEntry: (id: string) => void;
  onRemoveEntry: (id: string) => void;
  onLoadSampleTerms: () => void;
  onClose: () => void;
}

export function GlossaryDrawer({
  isOpen,
  entries,
  onAddEntry,
  onToggleEntry,
  onRemoveEntry,
  onLoadSampleTerms,
  onClose,
}: GlossaryDrawerProps) {
  const [enTerm, setEnTerm] = useState<string>("");
  const [zhTerm, setZhTerm] = useState<string>("");

  if (!isOpen) return null;

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!enTerm.trim() || !zhTerm.trim()) return;
    onAddEntry(enTerm.trim(), zhTerm.trim());
    setEnTerm("");
    setZhTerm("");
  };

  return (
    <section
      className="glossary-drawer"
      aria-label="专业术语表管理面板"
      data-testid="glossary-drawer"
    >
      <div className="glossary-drawer-inner">
        <div className="glossary-top-row">
          <div>
            <strong style={{ fontSize: "0.875rem" }}>
              客定专业术语表（重译与改写时自动锁定译法）
            </strong>
            <span
              style={{
                fontSize: "0.79rem",
                color: "var(--ink-muted)",
                marginLeft: "10px",
              }}
            >
              已启用 {entries.filter((e) => e.enabled).length} /{" "}
              {entries.length} 条术语
            </span>
          </div>
          <div style={{ display: "flex", gap: "8px" }}>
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
            暂无自定义术语。添加后，无论是英译中、中译英还是同语种改写，模型都会严格遵守你锁定的专业词汇译法。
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
