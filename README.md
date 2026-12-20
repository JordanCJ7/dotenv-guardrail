# dotenv-guardrail

**Zero-config, zero-dependency pre-flight check for `.env` files.**

Catch missing keys, client-bundle secret leaks (`NEXT_PUBLIC_`, `VITE_`, `EXPO_PUBLIC_`, `PUBLIC_`), tracked `.env` files, and live API keys in `.env.example` — in under 50ms, before you push or deploy.

[![npm version](https://img.shields.io/npm/v/dotenv-guardrail.svg)](https://www.npmjs.com/package/dotenv-guardrail)
[![CI](https://github.com/JordanCJ7/dotenv-guardrail/actions/workflows/ci.yml/badge.svg)](https://github.com/JordanCJ7/dotenv-guardrail/actions/workflows/ci.yml)
[![license](https://img.shields.io/npm/l/dotenv-guardrail.svg)](./LICENSE)

---

## 10-Second Quickstart

Run in any project with zero setup:

```bash
npx dotenv-guardrail
```

Example output:

```text
.env
  ERROR [env/public-leak] Client-exposed variable "NEXT_PUBLIC_OPENAI_API_KEY" uses client-exposed prefix "NEXT_PUBLIC_" — this will leak into the browser bundle. (.env:4)
        → Rename to "OPENAI_API_KEY" (server-only), or if intentionally public, add to allowPublicKeys or append "# dotenv-guardrail-ignore public-leak".
  WARN  [env/extra-key] Undocumented key "REDIS_URL" exists in ".env" but is missing from ".env.example". (.env:7)
        → Run "npx dotenv-guardrail --fix" to safely append "REDIS_URL=" as an empty placeholder to ".env.example".

.env.example
  ERROR [env/live-secret] Possible live GitHub Personal Access Token found in ".env.example" for key "GITHUB_TOKEN" (ghp_...wxyz). (.env.example:2)
        → Replace the value with an empty placeholder (GITHUB_TOKEN=) and rotate the credential if it was committed.

✖ dotenv-guardrail failed: 2 errors, 1 warning (2 files checked in 9ms)
```

> **Strict Redaction Guarantee:** `dotenv-guardrail` never prints raw secret values to stdout, stderr, JSON, GitHub annotations, or SARIF output.

---

## Why `dotenv-guardrail`?

Most `.env` tools either require maintaining a separate schema file or only solve one slice of the problem. `dotenv-guardrail` bundles **six high-signal checks** with **zero runtime dependencies** and **near-zero false positives**:

| Check | Rules | What It Catches |
| :--- | :--- | :--- |
| **1. Drift & Syntax** | `env/missing-key`, `env/extra-key`, `env/empty-value`, `env/duplicate-key`, `env/syntax-error` | Missing or undocumented keys between `.env*` and `.env.example`, duplicate overrides, empty values, and malformed syntax. |
| **2. Client-Bundle Leak Guard** | `env/public-leak` | Secrets accidentally prefixed with `NEXT_PUBLIC_`, `VITE_` (including custom `envPrefix`), `EXPO_PUBLIC_`, `NUXT_PUBLIC_`, `PUBLIC_`, `REACT_APP_`, etc. Includes a smart allowlist for intentionally public keys (`pk_live_`, `phc_`, Sentry DSN, Firebase web keys). |
| **3. Git Exposure Guard** | `env/git-not-ignored`, `env/git-tracked`, `env/git-staged` | Uses real `git check-ignore`, `git ls-files`, and `git diff --cached` — catches `.env` files that were committed *before* `.gitignore` was updated. |
| **4. Live Secret Scanner** | `env/live-secret` | Real OpenAI, Anthropic, Gemini, AWS, GitHub, Stripe, Slack, Resend, HuggingFace, JWT, private key, and DB-credential leaks pasted into `.env.example` or tracked `.env*` files. |
| **5. Codebase Usage Audit** | `env/phantom-var`, `env/unused-var` | Scans `process.env`, `import.meta.env`, `Bun.env`, and `Deno.env.get` to catch phantom vars missing from `.env` and dead vars in `.env.example`. |
| **6. AI Context Advisory** | `env/ai-exposed` | Advisory check if `.cursorignore`, `.aiignore`, `.claudeignore`, or `.codeiumignore` exists without excluding `.env`. |

---

## CLI Usage

```bash
npx dotenv-guardrail [options]
```

| Flag | Description |
| :--- | :--- |
| `--cwd <dir>` | Working directory to inspect (default: current directory) |
| `--env <file>` | Explicit `.env` file(s) to check (repeatable) |
| `--example <file>` | Explicit example/template file (default: auto-detected) |
| `--format <type>` | Output format: `pretty` \| `json` \| `github` \| `sarif` |
| `--fix` | Safely append undocumented keys to `.env.example` as empty `KEY=` placeholders & add unignored `.env` files to `.gitignore` |
| `--staged` | Pre-commit mode: focus git checks on staged files |
| `--strict` | Treat warnings as errors (exit code `1`) |
| `--no-drift` / `--no-public-leak` / `--no-git-guard` / `--no-secret-leak` / `--no-code-drift` / `--no-ai-guard` | Disable individual check suites |

**Exit Codes:** `0` passed · `1` error-level findings · `2` invalid CLI arguments or config.

---

## Pre-Commit & CI Recipes

### Husky / `package.json`

```json
{
  "scripts": {
    "env:check": "dotenv-guardrail",
    "env:fix": "dotenv-guardrail --fix"
  }
}
```

In `.husky/pre-commit`:

```bash
npx dotenv-guardrail --staged
```

### GitHub Actions (Inline PR Annotations)

```yaml
- name: Env pre-flight check
  run: npx dotenv-guardrail --format github --strict
```

### GitHub Code Scanning (SARIF)

```yaml
- name: Run dotenv-guardrail (SARIF)
  run: npx dotenv-guardrail --format sarif > dotenv-guardrail.sarif
  continue-on-error: true

- name: Upload SARIF
  uses: github/codeql-action/upload-sarif@v3
  with:
    sarif_file: dotenv-guardrail.sarif
```

---

## Escape Hatches & Optional Config

### Inline Ignore Comments

```dotenv
# dotenv-guardrail-ignore public-leak
NEXT_PUBLIC_CUSTOM_TOKEN=intentionally_public_value

OPTIONAL_FLAG= # dotenv-guardrail-ignore empty-value
```

Or at the top of a file: `# dotenv-guardrail-ignore-file unused-var`.

### Optional Configuration (`dotenv-guardrail.config.json` or `"dotenv-guardrail"` in `package.json`)

No config file is required. When you want to customize rules:

```json
{
  "publicPrefixes": ["MY_APP_PUBLIC_"],
  "allowPublicKeys": ["NEXT_PUBLIC_CUSTOM_KEY"],
  "ignoreKeys": ["LEGACY_DEBUG_FLAG"],
  "strict": false,
  "checks": {
    "codeDrift": true,
    "aiGuard": true
  }
}
```

---

## Programmatic TypeScript API

```ts
import { checkEnv, formatResult } from 'dotenv-guardrail';

const result = checkEnv({
  cwd: process.cwd(),
  strict: true,
});

if (!result.ok) {
  console.error(formatResult(result, 'pretty'));
  process.exit(1);
}
```

Full TypeScript declarations (`.d.ts`) and JSDoc are included.

---

## License

[MIT](./LICENSE)
