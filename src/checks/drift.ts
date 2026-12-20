import { isRuleIgnored } from '../parser/env-parser.js';
import type { Diagnostic, ParsedEnvFile, ResolvedConfig } from '../types.js';

/**
 * Check `.env` files for syntax issues, duplicate keys, empty values, and
 * key drift against `.env.example` (missing / undocumented extra keys).
 */
export function runDriftCheck(
  envFiles: ParsedEnvFile[],
  exampleFile: ParsedEnvFile | null,
  config: ResolvedConfig,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  const allFiles = exampleFile ? [exampleFile, ...envFiles] : envFiles;

  // 1. Per-file syntax & duplicate key checks (applies to both .env* and .env.example)
  for (const file of allFiles) {
    if (!isRuleIgnored(file.fileIgnoredRules, 'env/syntax-error')) {
      for (const issue of file.syntaxIssues) {
        diagnostics.push({
          rule: 'env/syntax-error',
          severity: 'error',
          file: file.relativePath,
          line: issue.line,
          message: issue.message,
          hint: issue.hint,
        });
      }
    }

    if (!isRuleIgnored(file.fileIgnoredRules, 'env/duplicate-key')) {
      for (const [key, occurrences] of file.byKey.entries()) {
        if (occurrences.length <= 1) continue;
        const first = occurrences[0]!;
        for (const dup of occurrences.slice(1)) {
          if (isRuleIgnored(dup.ignoredRules, 'env/duplicate-key')) continue;
          diagnostics.push({
            rule: 'env/duplicate-key',
            severity: 'error',
            file: file.relativePath,
            line: dup.line,
            key,
            message: `Duplicate key "${key}" in "${file.relativePath}" (first defined on line ${first.line}). Later value silently overrides earlier one.`,
            hint: `Remove one of the duplicate "${key}" definitions in "${file.relativePath}".`,
          });
        }
      }
    }
  }

  // 2. Empty values in active .env files (not in .env.example where empty is expected)
  for (const file of envFiles) {
    if (isRuleIgnored(file.fileIgnoredRules, 'env/empty-value')) continue;
    for (const entry of file.entries) {
      if (config.ignoreKeys.has(entry.key)) continue;
      if (isRuleIgnored(entry.ignoredRules, 'env/empty-value')) continue;

      if (entry.value === '') {
        diagnostics.push({
          rule: 'env/empty-value',
          severity: 'warning',
          file: file.relativePath,
          line: entry.line,
          key: entry.key,
          message: `Key "${entry.key}" is empty in "${file.relativePath}".`,
          hint: `Set a value for "${entry.key}" or add "# dotenv-guardrail-ignore empty-value" if intentionally blank.`,
        });
      }
    }
  }

  // 3. Cross-file drift between active .env files and .env.example
  if (exampleFile && envFiles.length > 0) {
    // Aggregate keys defined across all active env files (supports .env + .env.local layering)
    const activeKeys = new Map<string, { file: ParsedEnvFile; line: number; ignored: Set<string> }>();
    for (const file of envFiles) {
      for (const entry of file.entries) {
        if (!activeKeys.has(entry.key)) {
          activeKeys.set(entry.key, {
            file,
            line: entry.line,
            ignored: entry.ignoredRules,
          });
        }
      }
    }

    const primaryEnv = envFiles[0]!;

    // 3a. Missing keys (in .env.example, missing from all active .env files)
    if (!isRuleIgnored(exampleFile.fileIgnoredRules, 'env/missing-key')) {
      for (const [key, occurrences] of exampleFile.byKey.entries()) {
        if (config.ignoreKeys.has(key)) continue;
        const entry = occurrences[0]!;
        if (isRuleIgnored(entry.ignoredRules, 'env/missing-key')) continue;

        if (!activeKeys.has(key)) {
          diagnostics.push({
            rule: 'env/missing-key',
            severity: 'error',
            file: primaryEnv.relativePath,
            line: entry.line,
            key,
            message: `Missing required key "${key}" (documented in "${exampleFile.relativePath}:${entry.line}" but not set in ${envFiles.map((f) => f.relativePath).join(', ')}).`,
            hint: `Add "${key}=..." to "${primaryEnv.relativePath}".`,
          });
        }
      }
    }

    // 3b. Extra undocumented keys (in active .env files, missing from .env.example)
    for (const file of envFiles) {
      if (isRuleIgnored(file.fileIgnoredRules, 'env/extra-key')) continue;
      for (const [key, occurrences] of file.byKey.entries()) {
        if (config.ignoreKeys.has(key)) continue;
        const entry = occurrences[0]!;
        if (isRuleIgnored(entry.ignoredRules, 'env/extra-key')) continue;

        if (!exampleFile.byKey.has(key)) {
          diagnostics.push({
            rule: 'env/extra-key',
            severity: 'warning',
            file: file.relativePath,
            line: entry.line,
            key,
            message: `Undocumented key "${key}" exists in "${file.relativePath}" but is missing from "${exampleFile.relativePath}".`,
            hint: `Run "npx dotenv-guardrail --fix" to safely append "${key}=" as an empty placeholder to "${exampleFile.relativePath}".`,
          });
        }
      }
    }
  }

  return diagnostics;
}
