import fs from 'node:fs';
import path from 'node:path';
import type { Diagnostic, ParsedEnvFile, ResolvedConfig } from '../types.js';

/**
 * Apply strictly SAFE automatic fixes:
 * 1. Append undocumented keys from `.env*` to `.env.example` as EMPTY placeholders (`KEY=`).
 *    NEVER copies real secret values into `.env.example`.
 * 2. Append unignored `.env*` filenames to `.gitignore` if flagged by `env/git-not-ignored`.
 */
export function applySafeFixes(
  envFiles: ParsedEnvFile[],
  exampleFile: ParsedEnvFile | null,
  diagnostics: Diagnostic[],
  config: ResolvedConfig,
): string[] {
  const fixesApplied: string[] = [];

  // 1. Append undocumented extra keys to .env.example as empty placeholders
  if (exampleFile) {
    const missingFromExample: string[] = [];
    const seen = new Set<string>();

    for (const file of envFiles) {
      for (const entry of file.entries) {
        if (config.ignoreKeys.has(entry.key)) continue;
        if (!exampleFile.byKey.has(entry.key) && !seen.has(entry.key)) {
          seen.add(entry.key);
          missingFromExample.push(entry.key);
        }
      }
    }

    if (missingFromExample.length > 0) {
      const existing = fs.readFileSync(exampleFile.filePath, 'utf8');
      const eol = existing.includes('\r\n') ? '\r\n' : '\n';
      const needsLeadingNewline = existing.length > 0 && !existing.endsWith('\n');
      const block = missingFromExample.map((k) => `${k}=`).join(eol);
      const updated = `${existing}${needsLeadingNewline ? eol : ''}${block}${eol}`;

      fs.writeFileSync(exampleFile.filePath, updated, 'utf8');
      fixesApplied.push(
        `Appended ${missingFromExample.length} empty placeholder key(s) to ${exampleFile.relativePath}: ${missingFromExample.join(', ')}`,
      );
    }
  }

  // 2. Add unignored .env files to .gitignore
  const unignoredFiles = diagnostics
    .filter((d) => d.rule === 'env/git-not-ignored')
    .map((d) => d.file);

  if (unignoredFiles.length > 0) {
    const gitignorePath = path.join(config.cwd, '.gitignore');
    const existing = fs.existsSync(gitignorePath)
      ? fs.readFileSync(gitignorePath, 'utf8')
      : '';
    const existingLines = new Set(
      existing.split(/\r?\n/).map((line) => line.trim()),
    );
    const toAdd = Array.from(new Set(unignoredFiles)).filter(
      (f) => !existingLines.has(f),
    );

    if (toAdd.length > 0) {
      const eol = existing.includes('\r\n') ? '\r\n' : '\n';
      const needsLeadingNewline = existing.length > 0 && !existing.endsWith('\n');
      const header = existing.includes('# Environment files')
        ? ''
        : `# Environment files${eol}`;
      const block = `${header}${toAdd.join(eol)}${eol}`;
      const updated = `${existing}${needsLeadingNewline ? eol : ''}${block}`;

      fs.writeFileSync(gitignorePath, updated, 'utf8');
      fixesApplied.push(
        `Added ${toAdd.join(', ')} to .gitignore`,
      );
    }
  }

  return fixesApplied;
}
