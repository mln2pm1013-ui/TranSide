"use client";

import React, { useState } from "react";
import {
  DOMAIN_PRESET_LABELS,
  type ApiErrorPayload,
  type CustomClientSettings,
  type DomainPreset,
} from "@/lib/types";

const PRESET_MODELS = [
  { id: "gemini-2.5-flash", label: "gemini-2.5-flash（推荐 · 速度与质量均衡）" },
  {
    id: "gemini-2.5-flash-lite",
    label: "gemini-2.5-flash-lite（极速 · 免费额度更宽裕）",
  },
  { id: "gemini-2.5-pro", label: "gemini-2.5-pro（高精度复杂长句）" },
];

const DOMAIN_OPTIONS: DomainPreset[] = [
  "general",
  "academic",
  "technical",
  "business",
  "literary",
];

export interface ApiSettingsModalProps {
  isOpen: boolean;
  initialSettings: CustomClientSettings;
  serverHasDefaultKey: boolean;
  onClose: () => void;
  onSave: (next: CustomClientSettings) => void;
  onClearKey: () => void;
}

export function ApiSettingsModal({
  isOpen,
  initialSettings,
  serverHasDefaultKey,
  onClose,
  onSave,
  onClearKey,
}: ApiSettingsModalProps) {
  const [apiKey, setApiKey] = useState<string>(initialSettings.apiKey);
  const [showKey, setShowKey] = useState<boolean>(false);
  const [model, setModel] = useState<string>(
    initialSettings.model || "gemini-2.5-flash"
  );
  const [customModelMode, setCustomModelMode] = useState<boolean>(
    () =>
      !PRESET_MODELS.some(
        (m) => m.id === (initialSettings.model || "gemini-2.5-flash")
      )
  );
  const [rememberInBrowser, setRememberInBrowser] = useState<boolean>(
    initialSettings.rememberInBrowser
  );
  const [domainPreset, setDomainPreset] = useState<DomainPreset>(
    initialSettings.domainPreset
  );
  const [customInstruction, setCustomInstruction] = useState<string>(
    initialSettings.customInstruction
  );

  const [verifying, setVerifying] = useState<boolean>(false);
  const [verifyResult, setVerifyResult] = useState<{
    ok: boolean;
    message: string;
  } | null>(null);

  if (!isOpen) return null;

  const handleVerify = async () => {
    const trimmedKey = apiKey.trim();
    if (!trimmedKey && !serverHasDefaultKey) {
      setVerifyResult({
        ok: false,
        message: "请先粘贴你的 Gemini API Key 再点击“测试连接”。",
      });
      return;
    }

    setVerifying(true);
    setVerifyResult(null);
    try {
      const headers: Record<string, string> = {};
      if (trimmedKey) headers["x-user-gemini-key"] = trimmedKey;
      if (model.trim()) headers["x-user-gemini-model"] = model.trim();

      const res = await fetch("/api/verify-key", {
        method: "POST",
        headers,
      });

      if (!res.ok) {
        let payload: ApiErrorPayload = { error: "连接验证失败，请核对密钥。" };
        try {
          payload = (await res.json()) as ApiErrorPayload;
        } catch {
          // ignore
        }
        setVerifyResult({
          ok: false,
          message: payload.error || "连接验证失败，请核对密钥或模型名称。",
        });
      } else {
        const data = (await res.json()) as { model?: string };
        setVerifyResult({
          ok: true,
          message: `连接成功！模型 ${data.model ?? model} 已就绪，可正常进行双向互译、改写与查错字。`,
        });
      }
    } catch {
      setVerifyResult({
        ok: false,
        message: "网络请求异常，未能完成连接验证。",
      });
    } finally {
      setVerifying(false);
    }
  };

  const handleSave = (e: React.FormEvent) => {
    e.preventDefault();
    onSave({
      apiKey: apiKey.trim(),
      model: model.trim() || "gemini-2.5-flash",
      rememberInBrowser,
      domainPreset,
      customInstruction: customInstruction.trim(),
    });
  };

  return (
    <div
      className="modal-backdrop"
      role="dialog"
      aria-modal="true"
      aria-labelledby="api-settings-modal-title"
      data-testid="api-settings-modal"
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="modal-dialog" onSubmit={handleSave}>
        <div className="modal-header">
          <div>
            <h2 id="api-settings-modal-title" className="modal-title">
              客定 API 与翻译偏好 (BYOK)
            </h2>
            <p className="modal-subtitle">
              使用你自己的 Gemini API 密钥与领域偏好，独立配额、互不干扰。密钥仅通过加密请求头转发至接口，服务端绝不落盘或记录日志。
            </p>
          </div>
          <button
            type="button"
            className="btn btn-ghost btn-xs"
            onClick={onClose}
            aria-label="关闭设置窗口"
          >
            ✕
          </button>
        </div>

        <div className="form-section">
          <div className="form-field">
            <div className="form-label-row">
              <label htmlFor="byok-api-key-input" className="form-label">
                你的 Gemini API Key
              </label>
              <a
                href="https://aistudio.google.com/apikey"
                target="_blank"
                rel="noopener noreferrer"
                className="form-link"
              >
                前往 Google AI Studio 免费获取 ↗
              </a>
            </div>
            <div className="input-row">
              <input
                id="byok-api-key-input"
                data-testid="byok-api-key-input"
                type={showKey ? "text" : "password"}
                autoComplete="off"
                spellCheck={false}
                className="text-input"
                placeholder={
                  serverHasDefaultKey
                    ? "留空则使用站点默认密钥，填入则优先使用你的密钥…"
                    : "粘贴 AIza... 开头的 Gemini API Key"
                }
                value={apiKey}
                onChange={(e) => {
                  setApiKey(e.target.value);
                  setVerifyResult(null);
                }}
              />
              <button
                type="button"
                className="btn btn-sm"
                onClick={() => setShowKey((prev) => !prev)}
              >
                {showKey ? "隐藏" : "显示"}
              </button>
              <button
                type="button"
                id="verify-byok-btn"
                data-testid="verify-byok-btn"
                className="btn btn-sm"
                disabled={verifying}
                onClick={() => void handleVerify()}
              >
                {verifying ? "验证中…" : "测试连接"}
              </button>
            </div>
            <p className="form-hint">
              提示：Google AI Studio 提供的免费层（Free Tier）无需绑定信用卡，日常文档互译、改写与错字检查即可零成本使用。
            </p>
          </div>

          {verifyResult && (
            <div
              data-testid="verify-key-feedback"
              className={`verify-feedback ${
                verifyResult.ok ? "verify-feedback-ok" : "verify-feedback-err"
              }`}
            >
              {verifyResult.message}
            </div>
          )}

          <label className="checkbox-row">
            <input
              type="checkbox"
              data-testid="remember-key-checkbox"
              checked={rememberInBrowser}
              onChange={(e) => setRememberInBrowser(e.target.checked)}
            />
            <span>
              <strong>在此浏览器本机记住我的密钥与偏好</strong>
              <br />
              <span>
                默认不勾选（仅保存在当前标签页内存中，关闭页面即自动销毁）；在个人设备上可勾选免重复输入。
              </span>
            </span>
          </label>

          <div className="form-field">
            <div className="form-label-row">
              <label htmlFor="byok-model-select" className="form-label">
                调用模型选择
              </label>
              <button
                type="button"
                className="btn btn-ghost btn-xs"
                onClick={() => setCustomModelMode((prev) => !prev)}
              >
                {customModelMode ? "切换预设列表" : "手动输入模型名"}
              </button>
            </div>

            {customModelMode ? (
              <input
                id="byok-model-select"
                data-testid="byok-custom-model-input"
                type="text"
                className="text-input"
                placeholder="例如 gemini-2.5-flash"
                value={model}
                onChange={(e) => setModel(e.target.value)}
              />
            ) : (
              <select
                id="byok-model-select"
                data-testid="byok-model-select"
                className="select-input"
                value={model}
                onChange={(e) => setModel(e.target.value)}
              >
                {PRESET_MODELS.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            )}
          </div>

          <div className="form-field">
            <span className="form-label">客定领域文风</span>
            <div className="domain-pills-row" role="group" aria-label="领域文风">
              {DOMAIN_OPTIONS.map((opt) => (
                <button
                  key={opt}
                  type="button"
                  data-testid={`domain-preset-${opt}`}
                  data-selected={domainPreset === opt ? "true" : "false"}
                  className="domain-pill"
                  onClick={() => setDomainPreset(opt)}
                >
                  {DOMAIN_PRESET_LABELS[opt]}
                </button>
              ))}
            </div>
          </div>

          <div className="form-field">
            <label htmlFor="custom-instruction-input" className="form-label">
              附加客定翻译指令（可选）
            </label>
            <input
              id="custom-instruction-input"
              data-testid="custom-instruction-input"
              type="text"
              maxLength={300}
              className="text-input"
              placeholder="例如：保留所有人名与英文缩写原文不音译；语气简洁克制"
              value={customInstruction}
              onChange={(e) => setCustomInstruction(e.target.value)}
            />
          </div>
        </div>

        <div className="modal-footer">
          <div>
            {(apiKey || initialSettings.apiKey) && (
              <button
                type="button"
                id="clear-byok-btn"
                data-testid="clear-byok-btn"
                className="btn btn-ghost btn-sm"
                onClick={() => {
                  setApiKey("");
                  setRememberInBrowser(false);
                  setVerifyResult(null);
                  onClearKey();
                }}
              >
                清除已填密钥
              </button>
            )}
          </div>
          <div style={{ display: "flex", gap: "8px" }}>
            <button
              type="button"
              className="btn btn-sm"
              onClick={onClose}
            >
              取消
            </button>
            <button
              type="submit"
              id="save-byok-btn"
              data-testid="save-byok-btn"
              className="btn btn-primary btn-sm"
            >
              保存并应用
            </button>
          </div>
        </div>
      </form>
    </div>
  );
}
