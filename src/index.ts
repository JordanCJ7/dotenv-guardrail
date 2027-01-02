import fs from 'node:fs';
import path from 'node:path';
import { runAiGuardCheck } from './checks/ai-guard.js';
import { runCodeDriftCheck } from './checks/code-drift.js';
import { runDriftCheck } from './checks/drift.js';
import { runGitGuardCheck } from './checks/git-guard.js';
import { runPublicLeakCheck } from './checks/public-leak.js';
import { runSecretLeakCheck } from './checks/secret-leak.js';
import { discoverWorkspaces, resolveConfig } from './config.js';
import { applySafeFixes } from './fix/auto-fix.js';
import { parseEnvContent, parseEnvFile } from './parser/env-parser.js';
import { formatGitHub } from './reporters/github.js';
import { formatJson } from './reporters/json.js';
import { formatPretty } from './reporters/pretty.js';
import { formatSarif } from './reporters/sarif.js';
import type {
  CheckResult,
  Diagnostic,
  PreflightOptions,
  OutputFormat,
  ParsedEnvFile,
  ResolvedConfig,
  Severity,
} from './types.js';

export type {
  CheckResult,
  CheckToggles,
  Diagnostic,
  PreflightOptions,
  OutputFormat,
  ParsedEnvEntry,
  ParsedEnvFile,
  ResolvedConfig,
  RuleId,
  Severity,
} from './types.js';

export {
  DEFAULT_PUBLIC_PREFIXES,
  discoverEnvFiles,
  discoverExampleFile,
  discoverWorkspaces,
  isTemplateEnvFile,
  resolveConfig,
} from './config.js';
export { parseEnvContent, parseEnvFile } from './parser/env-parser.js';
export { detectLiveSecret, isPlaceholderValue, redactSecret } from './checks/secret-leak.js';
export { initProject } from './init.js';
export type { InitOptions, InitResult } from './init.js';
export { formatGitHub, formatJson, formatPretty, formatSarif };

const SEVERITY_ORDER: Record<Severity, number> = {
  error: 0,
  warning: 1,
  info: 2,
};

function sortDiagnostics(diagnostics: Diagnostic[]): Diagnostic[] {
  return [...diagnostics].sort((a, b) => {
    const fileCmp = a.file.localeCompare(b.file);
    if (fileCmp !== 0) return fileCmp;
    const sevCmp = SEVERITY_ORDER[a.severity] - SEVERITY_ORDER[b.severity];
    if (sevCmp !== 0) return sevCmp;
    const lineA = a.line ?? 0;
    const lineB = b.line ?? 0;
    if (lineA !== lineB) return lineA - lineB;
    return a.rule.localeCompare(b.rule);
  });
}

function executePass(config: ResolvedConfig): {
  parsedEnvFiles: ParsedEnvFile[];
  parsedExample: ParsedEnvFile | null;
  diagnostics: Diagnostic[];
  filesChecked: string[];
} {
  const parsedEnvFiles: ParsedEnvFile[] = [];
  for (const rel of config.envFiles) {
    const abs = path.resolve(config.cwd, rel);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      parsedEnvFiles.push(parseEnvFile(abs, config.cwd));
    }
  }

  let parsedExample: ParsedEnvFile | null = null;
  if (config.exampleFile) {
    const abs = path.resolve(config.cwd, config.exampleFile);
    if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
      parsedExample = parseEnvFile(abs, config.cwd);
    }
  }

  const diagnostics: Diagnostic[] = [];
  let trackedEnvFiles: string[] = [];

  // 1. Git guard (ignore, tracked, staged)
  if (config.checks.gitGuard) {
    const gitRes = runGitGuardCheck(config);
    diagnostics.push(...gitRes.diagnostics);
    trackedEnvFiles = gitRes.trackedEnvFiles;
  }

  // 2. Drift & syntax hygiene
  if (config.checks.drift) {
    diagnostics.push(...runDriftCheck(parsedEnvFiles, parsedExample, config));
  }

  // 3. Client-bundle public prefix leak guard
  if (config.checks.publicLeak) {
    const filesToCheck = parsedExample
      ? [parsedExample, ...parsedEnvFiles]
      : parsedEnvFiles;
    diagnostics.push(...runPublicLeakCheck(filesToCheck, config));
  }

  // 4. Live secret scanner on example/template files & any tracked .env files
  if (config.checks.secretLeak) {
    const secretScanTargets: ParsedEnvFile[] = [];
    const seen = new Set<string>();

    if (parsedExample) {
      secretScanTargets.push(parsedExample);
      seen.add(parsedExample.relativePath);
    }
    for (const trackedRel of trackedEnvFiles) {
      if (seen.has(trackedRel)) continue;
      const existing = parsedEnvFiles.find((f) => f.relativePath === trackedRel);
      if (existing) {
        secretScanTargets.push(existing);
        seen.add(trackedRel);
      } else {
        const abs = path.resolve(config.cwd, trackedRel);
        if (fs.existsSync(abs) && fs.statSync(abs).isFile()) {
          secretScanTargets.push(parseEnvFile(abs, config.cwd));
          seen.add(trackedRel);
        }
      }
    }

    diagnostics.push(...runSecretLeakCheck(secretScanTargets));
  }

  // 5. Codebase usage audit (phantom & unused vars)
  if (config.checks.codeDrift && !config.staged) {
    diagnostics.push(...runCodeDriftCheck(parsedEnvFiles, parsedExample, config));
  }

  // 6. AI assistant ignore-file advisory
  if (config.checks.aiGuard && !config.staged) {
    diagnostics.push(...runAiGuardCheck(config));
  }

  const filesChecked = Array.from(
    new Set([
      ...(parsedExample ? [parsedExample.relativePath] : []),
      ...parsedEnvFiles.map((f) => f.relativePath),
    ]),
  ).sort();

  return { parsedEnvFiles, parsedExample, diagnostics, filesChecked };
}

/**
 * Run all enabled `dotenv-guardrail` pre-flight checks in a workspace and return a
 * structured `CheckResult`. Never mutates files unless `fix: true` is set.
 *
 * @example
 * ```ts
 * import { checkEnv } from 'dotenv-guardrail';
 *
 * const result = checkEnv({ cwd: process.cwd() });
 * if (!result.ok) {
 *   console.error(result.diagnostics);
 * }
 * ```
 */
export function checkEnv(options: PreflightOptions = {}): CheckResult {
  const startedAt = performance.now();
  const config = resolveConfig(options);

  if (config.workspaces) {
    const rootResult = checkEnv({ ...options, workspaces: false });
    const workspacePaths = discoverWorkspaces(config.cwd);

    const allDiagnostics: Diagnostic[] = [...rootResult.diagnostics];
    const allFilesChecked = new Set<string>(rootResult.filesChecked);
    const allFixesApplied: string[] = [...rootResult.fixesApplied];

    for (const ws of workspacePaths) {
      const wsResult = checkEnv({
        ...options,
        cwd: path.join(config.cwd, ws),
        workspaces: false,
        envFiles: undefined,
        exampleFile: undefined,
        sourceDirs: undefined,
        checks: {
          ...config.checks,
          gitGuard: false,
        },
      });

      const prefixPath = (rel: string) =>
        rel === ws || rel.startsWith(`${ws}/`) ? rel : `${ws}/${rel}`;

      for (const d of wsResult.diagnostics) {
        allDiagnostics.push({
          ...d,
          file: prefixPath(d.file),
        });
      }
      for (const f of wsResult.filesChecked) {
        allFilesChecked.add(prefixPath(f));
      }
      for (const fix of wsResult.fixesApplied) {
        allFixesApplied.push(`[${ws}] ${fix}`);
      }
    }

    const sorted = sortDiagnostics(allDiagnostics);
    const summary = {
      errors: sorted.filter((d) => d.severity === 'error').length,
      warnings: sorted.filter((d) => d.severity === 'warning').length,
      info: sorted.filter((d) => d.severity === 'info').length,
    };
    const durationMs = Math.max(1, Math.round(performance.now() - startedAt));

    return {
      ok: summary.errors === 0,
      cwd: config.cwd,
      durationMs,
      filesChecked: Array.from(allFilesChecked).sort(),
      exampleFile: rootResult.exampleFile,
      diagnostics: sorted,
      summary,
      fixesApplied: allFixesApplied,
    };
  }

  let pass = executePass(config);
  let fixesApplied: string[] = [];

  if (config.fix) {
    fixesApplied = applySafeFixes(
      pass.parsedEnvFiles,
      pass.parsedExample,
      pass.diagnostics,
      config,
    );
    if (fixesApplied.length > 0) {
      // Re-run verification so returned diagnostics reflect post-fix state
      pass = executePass(config);
    }
  }

  const normalizedDiagnostics: Diagnostic[] = pass.diagnostics.map((d) => {
    if (config.strict && d.severity === 'warning') {
      return { ...d, severity: 'error' };
    }
    return d;
  });

  const sorted = sortDiagnostics(normalizedDiagnostics);
  const summary = {
    errors: sorted.filter((d) => d.severity === 'error').length,
    warnings: sorted.filter((d) => d.severity === 'warning').length,
    info: sorted.filter((d) => d.severity === 'info').length,
  };

  const durationMs = Math.max(1, Math.round(performance.now() - startedAt));

  return {
    ok: summary.errors === 0,
    cwd: config.cwd,
    durationMs,
    filesChecked: pass.filesChecked,
    exampleFile: pass.parsedExample?.relativePath ?? null,
    diagnostics: sorted,
    summary,
    fixesApplied,
  };
}

/**
 * Format a `CheckResult` using the selected output reporter.
 */
export function formatResult(result: CheckResult, format: OutputFormat = 'pretty'): string {
  switch (format) {
    case 'json':
      return formatJson(result);
    case 'github':
      return formatGitHub(result);
    case 'sarif':
      return formatSarif(result);
    case 'pretty':
    default:
      return formatPretty(result);
  }
}
