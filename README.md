# dotenv-guardrail

Zero-config CLI for catching `.env` drift, leaked client-side secrets, git exposure, and live keys in `.env.example`.

[![npm](https://img.shields.io/npm/v/dotenv-guardrail)](https://www.npmjs.com/package/dotenv-guardrail)
[![CI](https://github.com/JordanCJ7/dotenv-guardrail/actions/workflows/ci.yml/badge.svg)](https://github.com/JordanCJ7/dotenv-guardrail/actions/workflows/ci.yml)
[![license](https://img.shields.io/github/license/JordanCJ7/dotenv-guardrail)](./LICENSE)

No runtime dependencies. Requires Node.js 18+.

## Quickstart

Run in any project directory without installing anything:

```bash
npx dotenv-guardrail
```

```text
.env
  ERROR [env/public-leak] Sensitive AI provider API key "NEXT_PUBLIC_OPENAI_API_KEY" uses client-exposed prefix "NEXT_PUBLIC_" — this will leak into the browser bundle. (.env:4)
        → Rename to "OPENAI_API_KEY" (server-only), or if intentionally public, add "NEXT_PUBLIC_OPENAI_API_KEY" to allowPublicKeys or append "# dotenv-guardrail-ignore public-leak".
  WARN  [env/extra-key] Undocumented key "REDIS_URL" exists in ".env" but is missing from ".env.example". (.env:7)
        → Run "npx dotenv-guardrail --fix" to safely append "REDIS_URL=" as an empty placeholder to ".env.example".

.env.example
  ERROR [env/live-secret] Possible live GitHub Personal Access Token found in ".env.example" for key "GITHUB_TOKEN" (ghp_...wxyz). (.env.example:2)
        → Replace the value with an empty placeholder (GITHUB_TOKEN=) and rotate the credential if it was committed.

✖ dotenv-guardrail failed: 2 errors, 1 warning (2 files checked in 9ms)
```

Raw secret values are always redacted in terminal, JSON, GitHub, and SARIF output.

## Checks

| Suite | Rules | What it checks |
| --- | --- | --- |
| Drift and syntax | `env/missing-key`, `env/extra-key`, `env/empty-value`, `env/duplicate-key`, `env/syntax-error` | Missing or undocumented keys between `.env*` and `.env.example`, empty values, duplicate keys, and malformed lines. |
| Public-prefix leaks | `env/public-leak` | Server secrets accidentally prefixed with `NEXT_PUBLIC_`, `VITE_` (including custom `envPrefix`), `EXPO_PUBLIC_`, `NUXT_PUBLIC_`, `PUBLIC_`, `REACT_APP_`, etc. Allowlists known client-safe keys (`pk_live_`, `phc_`, Sentry DSNs, Firebase web keys). |
| Git exposure | `env/git-not-ignored`, `env/git-tracked`, `env/git-staged` | Uses `git check-ignore`, `git ls-files`, and `git diff --cached` to catch unignored, already-tracked, or staged `.env*` files. |
| Template secrets | `env/live-secret` | Scans `.env.example` and tracked `.env*` files for live provider keys (OpenAI, Anthropic, Gemini, AWS, GitHub, Stripe, Slack, Resend, HuggingFace, JWTs, private keys, DB URLs with credentials). |
| Codebase usage | `env/phantom-var`, `env/unused-var` | Scans `process.env`, `import.meta.env`, `Bun.env`, and `Deno.env.get` references to find variables missing from `.env` or unused in `.env.example`. |
| AI ignore files | `env/ai-exposed` | Notes when `.cursorignore`, `.aiignore`, `.claudeignore`, or `.codeiumignore` exists without excluding `.env`. |

## Options

```bash
npx dotenv-guardrail [options]
```

| Flag | Description |
| --- | --- |
| `--cwd <dir>` | Directory to check (defaults to current working directory). |
| `--env <file>` | Specific `.env` file(s) to check. Can be repeated. |
| `--example <file>` | Template file path (auto-detected if omitted). |
| `--format <type>` | Output format: `pretty`, `json`, `github`, or `sarif`. |
| `--fix` | Append undocumented keys to `.env.example` as empty `KEY=` placeholders and add unignored `.env*` files to `.gitignore`. Never copies secret values. |
| `--staged` | Pre-commit mode focusing git checks on staged files. |
| `--strict` | Treat warnings as errors (exit code `1`). |
| `-w`, `--workspaces` | Scan monorepo packages declared in `package.json` (`workspaces`) or `pnpm-workspace.yaml`. |
| `--no-<check>` | Disable a check suite: `drift`, `public-leak`, `git-guard`, `secret-leak`, `code-drift`, or `ai-guard`. |
| `-v`, `--version` | Print version. |
| `-h`, `--help` | Print help. |

**Exit codes:** `0` passed, `1` errors found, `2` invalid arguments or config.

## CI and pre-commit

### package.json and Husky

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

### Monorepos

Scan the root and every package listed in `package.json` (`workspaces`) or `pnpm-workspace.yaml`:

```bash
npx dotenv-guardrail --workspaces
```

### GitHub Actions

Inline PR annotations:

```yaml
- name: Check environment files
  run: npx dotenv-guardrail --format github --strict
```

Code Scanning (SARIF 2.1.0):

```yaml
- name: Run dotenv-guardrail
  run: npx dotenv-guardrail --format sarif > dotenv-guardrail.sarif
  continue-on-error: true

- name: Upload SARIF
  uses: github/codeql-action/upload-sarif@v3
  with:
    sarif_file: dotenv-guardrail.sarif
```

## Ignoring rules and config

Ignore a line or file directly in `.env`:

```dotenv
# dotenv-guardrail-ignore public-leak
NEXT_PUBLIC_CUSTOM_TOKEN=intentionally_public

OPTIONAL_FLAG= # dotenv-guardrail-ignore empty-value
```

For an entire file, add `# dotenv-guardrail-ignore-file unused-var` at the top.

Optional configuration can live in `dotenv-guardrail.config.json` or under `"dotenv-guardrail"` in `package.json`:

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

## Programmatic API

Ships as ESM with TypeScript declarations (`.d.ts`).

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

## License

[MIT](./LICENSE)
