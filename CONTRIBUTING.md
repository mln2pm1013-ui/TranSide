# Contributing to TranSide

Thank you for your interest in improving TranSide!

## Local Development Setup

### Prerequisites
- **Node.js** `>= 20` (Node 22 LTS recommended)
- **npm** `>= 10`

### Quick Start

```bash
git clone https://github.com/mln2pm1013-ui/TranSide.git
cd TranSide
npm install

# Optional: copy env template if testing with a server-side default Gemini key
# (You can also leave .env.local empty and test via the in-app "客定 API" BYOK modal)
cp .env.example .env.local

npm run dev
```

## Architecture & Key Invariants

- `src/lib/sentenceSplitter.ts` — Deterministic English & Chinese sentence splitters, word-token language detector, and zero-data-loss natural split calculator.
- `src/lib/docParser.ts` & `src/lib/docxBuilder.ts` — Pure-JS OOXML `.docx` parser (with decompression-bomb & size guards) and bilingual/single-language `.docx` generator (with XML 1.0 control-char sanitization).
- `src/lib/editorState.ts` — Pure reducer state machine managing per-pair monotonic `activeRequestId` concurrency, bidirectional conflict protection, and 50-step operation-delta `HistoryPatch` Undo/Redo.
- `src/lib/glossaryMatcher.ts` & `src/lib/draftStorage.ts` — Stem-aware glossary inspection (`WeakMap` cached) and key-free `localStorage` draft persistence.
- `src/lib/geminiServer.ts` & `src/lib/apiSecurity.ts` — Server-only multi-provider LLM adapter (Gemini + OpenAI-compatible gateways) with SSRF hard-blocking, same-origin CSRF checks, payload bounds, and sliding-window rate limiting.
- **Next.js 16 `cacheComponents` Note**: `next.config.ts` enables `cacheComponents: true`. Do not add `export const dynamic = "force-dynamic"` to route files; use `await connection()` from `"next/server"` for dynamic GET handlers, and hydrate `localStorage` state asynchronously after mount (`useEffect` + `queueMicrotask`).

## Pre-PR Verification Checklist

Every Pull Request must pass all four automated gates locally and in GitHub Actions CI:

```bash
npm run lint
npm test
npm run build
npx playwright install chromium   # first run only on macOS / Windows / CI
npm run test:e2e
```
