"use client";

import React, { useState } from "react";
import {
  DOMAIN_PRESET_LABELS,
  LLM_VENDOR_PRESETS,
  type ApiErrorPayload,
  type CustomClientSettings,
  type DomainPreset,
  type LlmVendorPreset,
} from "@/lib/types";

const VENDOR_ORDER: LlmVendorPreset[] = [
  "gemini",
  "deepseek",
  "openai",
  "qwen",
  "openrouter",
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
  const initialVendor: LlmVendorPreset =
    initialSettings.vendorPreset &&
    LLM_VENDOR_PRESETS[initialSettings.vendorPreset]
      ? initialSettings.vendorPreset
      : "gemini";
  const initialPresetMeta = LLM_VENDOR_PRESETS[initialVendor];

  const [vendorPreset, setVendorPreset] =
    useState<LlmVendorPreset>(initialVendor);
  const [apiKey, setApiKey] = useState<string>(initialSettings.apiKey);
  const [showKey, setShowKey] = useState<boolean>(false);
  const [model, setModel] = useState<string>(
    initialSettings.model || initialPresetMeta.models[0].id
  );
  const [customModelMode, setCustomModelMode] = useState<boolean>(
    () =>
      !initialPresetMeta.models.some(
        (m) => m.id === (initialSettings.model || initialPresetMeta.models[0].id)
      )
  );
  const [baseUrl, setBaseUrl] = useState<string>(
    initialSettings.baseUrl || initialPresetMeta.defaultBaseUrl
  );
  const [showAdvancedBaseUrl, setShowAdvancedBaseUrl] = useState<boolean>(
    () =>
      initialPresetMeta.provider === "openai-compatible" &&
      Boolean(initialSettings.baseUrl) &&
      initialSettings.baseUrl !== initialPresetMeta.defaultBaseUrl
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

  React.useEffect(() => {
    if (!isOpen) return;
    const prevFocused = document.activeElement as HTMLElement | null;
    const frame = requestAnimationFrame(() => {
      const inputEl = document.getElementById(
        "byok-api-key-input"
      ) as HTMLInputElement | null;
      inputEl?.focus();
    });
    return () => {
      cancelAnimationFrame(frame);
      prevFocused?.focus?.();
    };
  }, [isOpen]);

  if (!isOpen) return null;

  const activeMeta = LLM_VENDOR_PRESETS[vendorPreset];
  const activeProvider = activeMeta.provider;

  const handleSelectVendor = (nextVendor: LlmVendorPreset) => {
    const meta = LLM_VENDOR_PRESETS[nextVendor];
    setVendorPreset(nextVendor);
    setModel(meta.models[0].id);
    setCustomModelMode(false);
    setBaseUrl(meta.defaultBaseUrl);
    setShowAdvancedBaseUrl(false);
    setVerifyResult(null);
  };

  const sanitizeKeyInput = (raw: string) =>
    raw.replace(/[\u200B-\u200D\uFEFF\u3000]/g, "").trim();

  const handleVerify = async () => {
    const trimmedKey = sanitizeKeyInput(apiKey);
    const cleanedModel = sanitizeKeyInput(model);
    const canUseServerDefault =
      activeProvider === "gemini" && serverHasDefaultKey;

    if (!trimmedKey && !canUseServerDefault) {
      setVerifyResult({
        ok: false,
        message: `请先粘贴你的 ${activeMeta.label} API Key 再点击“测试连接”。`,
      });
      return;
    }

    if (
      (trimmedKey && !/^[\x20-\x7E]*$/.test(trimmedKey)) ||
      (cleanedModel && !/^[\x20-\x7E]*$/.test(cleanedModel))
    ) {
      setVerifyResult({
        ok: false,
        message: "API Key 或模型名称包含非英文字符，请核对后重新粘贴纯文本密钥。",
      });
      return;
    }

    setVerifying(true);
    setVerifyResult(null);
    try {
      const headers: Record<string, string> = {
        "x-user-llm-provider": activeProvider,
      };
      if (trimmedKey) {
        headers["x-user-api-key"] = trimmedKey;
        if (activeProvider === "gemini") {
          headers["x-user-gemini-key"] = trimmedKey;
        }
      }
      if (cleanedModel) {
        headers["x-user-model"] = cleanedModel;
        if (activeProvider === "gemini") {
          headers["x-user-gemini-model"] = cleanedModel;
        }
      }
      if (activeProvider === "openai-compatible") {
        const effectiveUrl = sanitizeKeyInput(
          baseUrl || activeMeta.defaultBaseUrl
        );
        if (effectiveUrl && /^[\x20-\x7E]*$/.test(effectiveUrl)) {
          headers["x-user-base-url"] = effectiveUrl;
        }
      }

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
          message: `连接成功！${activeMeta.label} 模型 ${data.model ?? model} 已就绪，可进行双向互译、改写与查错字。`,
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
    const effectiveBaseUrl =
      activeProvider === "openai-compatible"
        ? sanitizeKeyInput(baseUrl) || activeMeta.defaultBaseUrl
        : "";
    onSave({
      provider: activeProvider,
      vendorPreset,
      apiKey: sanitizeKeyInput(apiKey),
      model: sanitizeKeyInput(model) || activeMeta.models[0].id,
      baseUrl: effectiveBaseUrl,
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
      onKeyDown={(e) => {
        if (e.key === "Escape" && !e.nativeEvent.isComposing) {
          e.stopPropagation();
          onClose();
        }
      }}
      onClick={(e) => {
        if (e.target === e.currentTarget) onClose();
      }}
    >
      <form className="modal-dialog" onSubmit={handleSave}>
        <div className="modal-header">
          <div>
            <h2 id="api-settings-modal-title" className="modal-title">
              客定 API 与多模型偏好 (BYOK)
            </h2>
            <p className="modal-subtitle">
              一键切换主流大模型与领域文风。密钥仅通过 HTTPS 请求头转发，服务端绝不落盘或记录日志。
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
            <span className="form-label">选择模型厂商</span>
            <div
              className="vendor-pills-row"
              role="group"
              aria-label="模型厂商预设"
            >
              {VENDOR_ORDER.map((vid) => {
                const meta = LLM_VENDOR_PRESETS[vid];
                return (
                  <button
                    key={vid}
                    type="button"
                    data-testid={`vendor-preset-${vid}`}
                    data-selected={vendorPreset === vid ? "true" : "false"}
                    className="domain-pill"
                    onClick={() => handleSelectVendor(vid)}
                  >
                    {meta.label}
                  </button>
                );
              })}
            </div>
          </div>

          <div className="form-field">
            <div className="form-label-row">
              <label htmlFor="byok-api-key-input" className="form-label">
                你的 {activeMeta.label} API Key
              </label>
              <a
                href={activeMeta.keyPortalUrl}
                target="_blank"
                rel="noopener noreferrer"
                className="form-link"
              >
                {activeMeta.keyPortalLabel}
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
                  activeProvider === "gemini" && serverHasDefaultKey
                    ? "留空则使用站点默认 Gemini 密钥，填入则优先使用你的密钥…"
                    : activeMeta.keyPlaceholder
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
            {activeProvider === "gemini" && (
              <p className="form-hint">
                提示：Google AI Studio 免费层无需绑卡即可申请，日常文档双向互译与校对可零成本使用。
              </p>
            )}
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

          <div className="form-field">
            <div className="form-label-row">
              <label htmlFor="byok-model-select" className="form-label">
                调用模型选择
              </label>
              <div style={{ display: "inline-flex", gap: "8px" }}>
                {activeProvider === "openai-compatible" && (
                  <button
                    type="button"
                    data-testid="toggle-custom-baseurl-btn"
                    className="btn btn-ghost btn-xs"
                    onClick={() => setShowAdvancedBaseUrl((prev) => !prev)}
                  >
                    {showAdvancedBaseUrl
                      ? "收起代理地址 ▴"
                      : "自定义代理地址（高级）▾"}
                  </button>
                )}
                <button
                  type="button"
                  data-testid="toggle-custom-model-btn"
                  className="btn btn-ghost btn-xs"
                  onClick={() => setCustomModelMode((prev) => !prev)}
                >
                  {customModelMode ? "切换预设列表" : "手动输入模型名"}
                </button>
              </div>
            </div>

            {customModelMode ? (
              <input
                id="byok-model-select"
                data-testid="byok-custom-model-input"
                type="text"
                className="text-input"
                placeholder={`例如 ${activeMeta.models[0].id}`}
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
                {activeMeta.models.map((m) => (
                  <option key={m.id} value={m.id}>
                    {m.label}
                  </option>
                ))}
              </select>
            )}

            {activeProvider === "openai-compatible" && showAdvancedBaseUrl && (
              <div style={{ marginTop: "6px" }}>
                <input
                  id="byok-base-url-input"
                  data-testid="byok-base-url-input"
                  type="url"
                  className="text-input"
                  placeholder={activeMeta.defaultBaseUrl}
                  value={baseUrl}
                  onChange={(e) => {
                    setBaseUrl(e.target.value);
                    setVerifyResult(null);
                  }}
                />
                <p className="form-hint" style={{ marginTop: "4px" }}>
                  默认已填官方 HTTPS 接口地址（仅支持受信任的 HTTPS 官方大模型网关域名）。
                </p>
              </div>
            )}
          </div>

          <label className="checkbox-row">
            <input
              type="checkbox"
              data-testid="remember-key-checkbox"
              checked={rememberInBrowser}
              onChange={(e) => setRememberInBrowser(e.target.checked)}
            />
            <span>
              <strong>在此浏览器本机记住我的密钥与偏好</strong>{" "}
              <span style={{ color: "var(--ink-muted)" }}>
                （默认不勾选，仅存当前标签页内存，关闭即销毁）
              </span>
            </span>
          </label>

          <div className="form-field">
            <span className="form-label">客定领域文风</span>
            <div
              className="domain-pills-row"
              role="group"
              aria-label="领域文风"
            >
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
            <button type="button" className="btn btn-sm" onClick={onClose}>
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
