# Security Policy & BYOK Architecture

TranSide is designed as a **zero-trust, Bring-Your-Own-Key (BYOK)** bilingual translation workbench. Protecting user-supplied LLM API keys and manuscript text is a first-class engineering invariant.

## 1. API Key Handling Guarantees

1. **Memory-Only by Default**: User-supplied API keys entered in the **「客定 API」** dialog live solely in current tab memory (`React` state) and are automatically destroyed when the tab closes. Persisting keys to `window.localStorage` is strictly opt-in on personal devices (`rememberInBrowser === false` by default).
2. **Never Stored in Workspace Drafts**: Automatic local draft persistence (`transide_workspace_draft_v3`) serializes only manuscript text and translation queue direction—never API keys or request tokens.
3. **Zero Server Persistence or Logging**:
   - API keys are transmitted exclusively over HTTPS request headers (`x-user-api-key` / `x-user-gemini-key`), never in URL query strings.
   - Server route handlers (`/api/translate`, `/api/rewrite`, `/api/check-typos`, `/api/verify-key`) hold the key only for the in-flight upstream fetch and set `Cache-Control: no-store`.
   - Upstream error messages are sanitized (`redactUpstreamErrorDetail`) to strip echoed `sk-...` / `AIza...` tokens before returning to the client.
4. **Strict Cross-Provider Credential Isolation**:
   - When `x-user-llm-provider: openai-compatible` is selected, the server **never** falls back to `process.env.GEMINI_API_KEY`.
   - When `gemini` is selected, custom `x-user-base-url` headers are ignored.

## 2. SSRF, Browser & Endpoint Hardening

- **Strict HTTPS Gateway Allowlist (`validateAndNormalizeOpenAiEndpoint`)**:
  - Unconditionally blocks non-HTTPS schemes, non-443 ports, URL credentials, IPv4/IPv6 literals (eliminating loopback, RFC1918 private networks, and cloud metadata `169.254.169.254`), `localhost` / `.local` / `.internal` suffixes, and path traversal (`..`).
  - Only exact allowlisted official LLM gateway hostnames and path prefixes (plus optional operator-configured `EXTRA_ALLOWED_LLM_HOSTS` exact domains) are permitted, with `redirect: "error"` to prevent HTTP redirect credential leakage.
- **Browser Content-Security-Policy (CSP) & Clickjacking Protection**:
  - Production responses enforce `connect-src 'self'`, `frame-ancestors 'none'`, `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, and `Referrer-Policy: strict-origin-when-cross-origin`, ensuring frontend JavaScript cannot exfiltrate keys to third-party origins and malicious pages cannot iframe-spoof the key dialog.
- **Same-Origin Enforcement, Payload Caps & Rate Limiting**:
  - All `POST /api/*` routes reject cross-site `Sec-Fetch-Site` / `Origin` requests (`403`), enforce UTF-8 byte caps (`413`) and per-sentence character bounds (`400`), and apply sliding-window per-IP rate limiting (`429`).
- **Document & XML Safety**:
  - Uploaded `.docx` / `.txt` files enforce raw byte (`15 MB`), decompressed XML (`8M` chars), and total sentence-pair (`3,000`) bounds, while `.docx` exports strip illegal XML 1.0 control bytes and unpaired surrogates.

## 3. Reporting a Vulnerability

Please **do not** open a public GitHub issue for security vulnerabilities. Instead, use **GitHub Private Vulnerability Reporting** (`Security` tab → `Report a vulnerability`) on `https://github.com/mln2pm1013-ui/TranSide/security`, including reproduction steps and affected files.
