/**
 * Severity level for an dotenv-guardrail diagnostic.
 */
export type Severity = 'error' | 'warning' | 'info';

/**
 * Built-in rule identifiers emitted by dotenv-guardrail.
 */
export type RuleId =
  | 'env/missing-key'
  | 'env/extra-key'
  | 'env/empty-value'
  | 'env/duplicate-key'
  | 'env/syntax-error'
  | 'env/public-leak'
  | 'env/git-not-ignored'
  | 'env/git-tracked'
  | 'env/git-staged'
  | 'env/live-secret'
  | 'env/phantom-var'
  | 'env/unused-var'
  | 'env/ai-exposed'
  | 'env/mcp-secret';

/**
 * Supported CLI output formats.
 */
export type OutputFormat = 'pretty' | 'json' | 'github' | 'sarif';

/**
 * A single actionable finding reported by dotenv-guardrail.
 * Secret values are strictly redacted and never exposed in raw form.
 */
export interface Diagnostic {
  /** Rule identifier (e.g. `env/public-leak`). */
  rule: RuleId;
  /** Severity level. */
  severity: Severity;
  /** Workspace-relative POSIX file path. */
  file: string;
  /** 1-based line number in the file, when applicable. */
  line?: number;
  /** Environment variable key associated with the diagnostic. */
  key?: string;
  /** Concise human- and agent-readable description of the issue. */
  message: string;
  /** Actionable next step or copy-paste command to fix the issue. */
  hint?: string;
  /** Redacted preview of a value (never contains full secrets). */
  redactedPreview?: string;
}

/**
 * A parsed key-value entry from a `.env` file.
 */
export interface ParsedEnvEntry {
  key: string;
  value: string;
  rawValue: string;
  line: number;
  quoted: 'single' | 'double' | 'backtick' | 'none';
  hasExport: boolean;
  ignoredRules: Set<string>;
}

/**
 * Result of parsing a single `.env` file with line accuracy.
 */
export interface ParsedEnvFile {
  filePath: string;
  relativePath: string;
  entries: ParsedEnvEntry[];
  byKey: Map<string, ParsedEnvEntry[]>;
  syntaxIssues: Array<{
    line: number;
    message: string;
    hint?: string;
  }>;
  commentedKeys: Set<string>;
  fileIgnoredRules: Set<string>;
}

/**
 * Toggle individual check suites on or off.
 */
export interface CheckToggles {
  drift?: boolean;
  publicLeak?: boolean;
  gitGuard?: boolean;
  secretLeak?: boolean;
  codeDrift?: boolean;
  aiGuard?: boolean;
}

/**
 * User-configurable options for `checkEnv` and config files.
 */
export interface PreflightOptions {
  /** Working directory to inspect (defaults to `process.cwd()`). */
  cwd?: string;
  /** Explicit list of `.env` files to check (relative to `cwd`). */
  envFiles?: string[];
  /** Explicit example/template file (relative to `cwd`). */
  exampleFile?: string;
  /** Additional client-exposed variable prefixes (e.g. `CUSTOM_PUBLIC_`). */
  publicPrefixes?: string[];
  /** Key names explicitly allowed under a public prefix. */
  allowPublicKeys?: string[];
  /** Key names ignored by drift and code-usage checks. */
  ignoreKeys?: string[];
  /** Enable or disable specific check suites. */
  checks?: CheckToggles;
  /** Treat warnings as errors (causes non-zero exit code). */
  strict?: boolean;
  /** Focus git-guard checks on staged files (for pre-commit hooks). */
  staged?: boolean;
  /** Automatically apply safe fixes (never copies real secrets). */
  fix?: boolean;
  /** Directories to scan for `code-drift` (auto-detected if omitted). */
  sourceDirs?: string[];
  /** Scan monorepo workspace packages declared in `package.json` or `pnpm-workspace.yaml`. */
  workspaces?: boolean;
}

/**
 * Fully resolved runtime configuration.
 */
export interface ResolvedConfig {
  cwd: string;
  envFiles: string[];
  exampleFile: string | null;
  publicPrefixes: string[];
  allowPublicKeys: Set<string>;
  ignoreKeys: Set<string>;
  checks: Required<CheckToggles>;
  strict: boolean;
  staged: boolean;
  fix: boolean;
  sourceDirs: string[];
  workspaces: boolean;
}

/**
 * Complete result returned by `checkEnv()`.
 */
export interface CheckResult {
  /** `true` when there are zero error-level diagnostics. */
  ok: boolean;
  /** Resolved working directory. */
  cwd: string;
  /** Elapsed execution time in milliseconds. */
  durationMs: number;
  /** Relative paths of `.env` files analyzed. */
  filesChecked: string[];
  /** Relative path of the detected example/template file, if any. */
  exampleFile: string | null;
  /** All emitted diagnostics sorted deterministically. */
  diagnostics: Diagnostic[];
  /** Aggregate counts by severity. */
  summary: {
    errors: number;
    warnings: number;
    info: number;
  };
  /** Human-readable log of safe auto-fixes applied (when `fix: true`). */
  fixesApplied: string[];
}
