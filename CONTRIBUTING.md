# Contributing to `dotenv-guardrail`

Thanks for taking the time to contribute. Bug reports, false-positive reports, new secret patterns, and PRs are all welcome.

## Design Principles

Before opening a large PR, keep these project constraints in mind:

- **Zero runtime dependencies.** Use Node.js 18+ built-ins only (`node:fs`, `node:path`, `node:child_process`, `node:util`).
- **Zero-config by default.** New checks should work out of the box without requiring users to write a schema file.
- **Near-zero false positives.** Prefer high-signal patterns and explicit allowlists over noisy heuristics.
- **Strict redaction.** Never print or serialize raw secret values in diagnostics, JSON, GitHub annotations, or SARIF output.

## Local Setup

Requires Node.js 18+.

```bash
git clone https://github.com/JordanCJ7/dotenv-guardrail.git
cd dotenv-guardrail
npm install
npm run check
```

### Scripts

- `npm run typecheck` — Run `tsc --noEmit`
- `npm run build` — Build ESM bundles (`dist/index.js`, `dist/cli.js`) and `.d.ts` declarations via `tsup`
- `npm test` — Build and run the native `node --test` suite
- `npm run check` — Run `typecheck` and `test` together (same command CI runs)

## Project Structure

- `src/parser/env-parser.ts` — Line-accurate `.env` parser and inline ignore directives
- `src/checks/` — Individual check suites (`drift`, `public-leak`, `git-guard`, `secret-leak`, `code-drift`, `ai-guard`)
- `src/fix/auto-fix.ts` — Safe `--fix` implementation (never copies secret values)
- `src/reporters/` — Output formatters (`pretty`, `json`, `github`, `sarif`)
- `test/` — Unit and integration tests using `node:test`

## Submitting a Pull Request

1. Fork the repo and create a branch from `main` (e.g., `fix/vite-prefix-detection` or `feat/add-gitlab-token-pattern`).
2. Add or update tests in `test/` covering your change.
   - **Never commit real credentials** in test fixtures—use clearly synthetic strings that match the pattern structure.
3. Run `npm run check` locally and verify all tests pass.
4. Use [Conventional Commits](https://www.conventionalcommits.org/) for commit messages (`feat:`, `fix:`, `docs:`, `test:`, `chore:`).
5. Open a PR and fill out the PR template.

## Reporting False Positives or New Secret Patterns

False positives on real projects are treated as high-priority bugs. Open an issue with:
- The rule ID (e.g., `env/public-leak` or `env/live-secret`)
- The redacted variable name/format (never paste real secrets)
- Your framework (Next.js, Vite, Astro, Expo, etc.)
