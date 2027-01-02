# Changelog

All notable changes to `dotenv-guardrail` will be documented in this file.

The format is based on [Keep a Changelog](https://keepachangelog.com/en/1.1.0/),
and this project adheres to [Semantic Versioning](https://semver.org/spec/v2.0.0.html).

## [0.4.0] - 2027-01-02

### Added
- Expanded `ai-guard` to check `.windsurfignore`, `.clineignore`, `.rooignore`, `.aiderignore`, and `.copilotignore` for `.env` exclusions.
- Added `env/mcp-secret` rule to scan `.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`, `.windsurf/mcp.json`, and `.roo/mcp.json` for hardcoded live credentials in `env` and `headers` blocks (with strict redaction and `${...}` template skipping).
- Added `npx dotenv-guardrail init` subcommand (with `--config` and `--force` flags) and programmatic `initProject()` API to generate a safe `.env.example` with all values stripped and an optional `dotenv-guardrail.config.json`.
- Added terminal demo SVG (`assets/demo.svg`), offline execution guarantee, and competitor comparison table to `README.md`.

### Changed
- `ai-guard` now scans MCP configuration files even when no local `.env` file is present.
- Replaced em dashes in CLI help and diagnostic messages with standard hyphens.

## [0.3.4] - 2026-12-27

### Fixed
- Exempted Firebase web API keys (`AIza...` when the key name contains `FIREBASE`) in `env/live-secret` to match `env/public-leak`.
- Treated repeated dummy suffixes (e.g. `SK00000000000000000000000000000000`) as placeholders in `isPlaceholderValue()`.
- Recognized `<your-...>` placeholders inside multiline and PEM key wrappers (e.g. `PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\n<your-rsa-private-key-here>\n..."`).

## [0.3.3] - 2026-12-24

### Added
- Added `SKIP_ENV_VALIDATION` (`@t3-oss/env-nextjs` Docker build flag) and `PRIMARY_REGION` (Fly.io multi-region built-in) to `code-drift` `BUILTIN_ENV_VARS`.

### Fixed
- Skipped commented-out JS/TS lines (starting with `//` or `*`) in `code-drift` so commented examples do not trigger `env/phantom-var` warnings.
- Recognized repeating `blah` placeholders (e.g. `re_blAh_blaHBlaHblahBLAhBlAh`) in `env/live-secret` placeholder detection.

## [0.3.2] - 2026-12-24

### Added
- Expanded `code-drift` built-ins with universal and PaaS environment variables (`PORT`, `HOST`, `RENDER`, `RENDER_INTERNAL_HOSTNAME`, `RENDER_EXTERNAL_URL`, `RENDER_SERVICE_ID`, `RAILWAY_ENVIRONMENT`, `RAILWAY_PUBLIC_DOMAIN`, `FLY_APP_NAME`, `FLY_REGION`).

### Fixed
- Eliminated `env/public-leak` false positives on boolean or empty client feature flags containing `PASSWORD` (e.g. `NEXT_PUBLIC_DISABLE_EMAIL_PASSWORD_SIGNUP=false`) while still catching non-boolean values and real secret names.
- Ignored `.diff` and `.patch` artifacts (e.g. `.env.client.diff`, `.env.vault.diff`) in both `git-guard` and file discovery.
- Skipped Git symlink `.env` entries (`120000` mode in Git index/staging and text symlink pointers like `../../.env` on Windows) to prevent false `env/git-tracked` and `env/syntax-error` reports.
- Treated single-label Docker Compose hostnames without a dot (e.g. `typebot-db`) as local hosts in `env/live-secret` database URL checks.

## [0.3.1] - 2026-12-21

### Added
- Expanded `code-drift` built-in platform variables with Vercel system environment variables (`VERCEL_PROJECT_ID`, `VERCEL_PROJECT_PRODUCTION_URL`, `VERCEL_BRANCH_URL`, `VERCEL_REGION`, `VERCEL_DEPLOYMENT_ID`, `VERCEL_AUTOMATION_BYPASS_SECRET`, `VERCEL_GIT_*`, and `NEXT_PUBLIC_VERCEL_*`).

### Fixed
- Recognized commented-out optional keys in `.env` and template files (e.g. `# ARCJET_KEY=`, `# NEXT_PUBLIC_SENTRY_DSN=`) so they do not trigger `env/phantom-var` warnings while still never causing `env/missing-key` or `env/unused-var`.
- Constructed the synthetic database password in `test/checks.test.mjs` via string concatenation to avoid triggering external secret scanners on PRs.

## [0.3.0] - 2026-12-21

### Added
- Monorepo support via `-w, --workspaces` (reads `package.json` `workspaces` and `pnpm-workspace.yaml` and checks each package with prefixed diagnostic paths).
- Expanded `code-drift` built-in runner variables (`TEST`, `PLAYWRIGHT`, `CI_PLAYWRIGHT`, `PLAYWRIGHT_TEST_BASE_URL`, `CYPRESS`, `STORYBOOK`, `VITEST_WORKER_ID`, `HOSTNAME`, `TMPDIR`, `TEMP`, `TMP`, `ANALYZE`, `TURBO_*`).

### Fixed
- Eliminated `env/live-secret` false positives on inline template placeholders in database URLs (e.g. `postgres://postgres.[USERNAME]:[PASSWORD]@...`, `<USER>:<PASS>`, and `***` masks).
- Recognized template `.env` file variants (`.env.example-e2e`, `.env.local.example`, `.env.test.example`, `.env.dist`, `.env.defaults`, `.env.schema`) in both `git-guard` and file discovery.
- Suppressed `env/unused-var` false positives when a codebase dynamically validates or iterates `process.env` / `import.meta.env` (e.g. Joi, Zod, `createEnv()`, `Object.entries(import.meta.env)`).

## [0.2.1] - 2026-12-21

### Added
- Community health documentation (`CODE_OF_CONDUCT.md`, `CONTRIBUTING.md`, `SECURITY.md`) and GitHub issue/PR templates.

## [0.2.0] - 2026-12-20

### Changed
- Switched release publishing to token-free npm Trusted Publishing (OIDC) with automatic Provenance signing.

## [0.1.1] - 2026-12-20

### Changed
- Polished `README.md` with cleaner layout, accurate example output, and GitHub-backed license badge.

## [0.1.0] - 2026-12-20

### Added
- Zero-config, zero-dependency CLI (`npx dotenv-guardrail`) and typed ESM programmatic API (`checkEnv`, `parseEnvFile`, `parseEnvContent`, `formatResult`).
- Six built-in pre-flight checks:
  - `drift`: missing keys, undocumented extra keys, empty values, duplicate keys, and syntax issues.
  - `public-leak`: framework client-bundle leak guard (`NEXT_PUBLIC_`, `VITE_` + custom `envPrefix`, `EXPO_PUBLIC_`, `NUXT_PUBLIC_`, `PUBLIC_`, `REACT_APP_`, etc.) with smart public-key allowlist.
  - `git-guard`: `git check-ignore`, `git ls-files` (already tracked `.env`), and `git diff --cached` (`--staged` pre-commit mode).
  - `secret-leak`: live credential scanner for `.env.example` and tracked `.env*` files with strict redaction.
  - `code-drift`: `process.env`, `import.meta.env`, `Bun.env`, and `Deno.env.get` phantom/unused variable audit.
  - `ai-guard`: advisory check for `.cursorignore`, `.aiignore`, `.claudeignore`, and `.codeiumignore`.
- Safe `--fix` mode (appends undocumented keys as empty placeholders without copying secret values; updates `.gitignore`).
- Reporters for `pretty`, `json`, `github` (PR annotations), and `sarif` (SARIF 2.1.0).
- Inline `# dotenv-guardrail-ignore` directives and optional `dotenv-guardrail.config.json` / `package.json#dotenv-guardrail` config.
