"use client";

import React from "react";
import { clearDraftFromLocalStorage } from "@/lib/draftStorage";

export default function GlobalEditorErrorBoundary({
  reset,
}: {
  error: Error & { digest?: string };
  reset: () => void;
}) {
  const handleResetWithCleanDraft = () => {
    clearDraftFromLocalStorage();
    reset();
  };

  return (
    <div
      style={{
        minHeight: "100vh",
        display: "flex",
        alignItems: "center",
        justifyContent: "center",
        padding: "24px",
        background: "var(--bg-canvas)",
      }}
    >
      <div
        role="alert"
        style={{
          maxWidth: "480px",
          width: "100%",
          padding: "28px",
          borderRadius: "14px",
          background: "var(--bg-sheet)",
          border: "1px solid var(--border-subtle)",
          boxShadow: "var(--shadow-sheet)",
        }}
      >
        <h2
          style={{
            margin: "0 0 8px",
            fontSize: "1.1rem",
            color: "var(--ink-primary)",
          }}
        >
          页面遇到了意外异常
        </h2>
        <p
          style={{
            margin: "0 0 18px",
            fontSize: "0.875rem",
            lineHeight: 1.6,
            color: "var(--ink-secondary)",
          }}
        >
          你可以先尝试直接恢复编辑器；如果是浏览器插件或异常本地草稿引起的冲突，也可以清除本地草稿并回到初始示例。
        </p>
        <div style={{ display: "flex", gap: "10px", flexWrap: "wrap" }}>
          <button
            type="button"
            className="btn btn-primary btn-sm"
            onClick={() => reset()}
          >
            重新加载编辑器
          </button>
          <button
            type="button"
            className="btn btn-sm"
            onClick={handleResetWithCleanDraft}
          >
            清除本地草稿并恢复示例
          </button>
        </div>
      </div>
    </div>
  );
}
