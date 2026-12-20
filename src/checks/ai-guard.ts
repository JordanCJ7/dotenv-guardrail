import fs from 'node:fs';
import path from 'node:path';
import type { Diagnostic, ResolvedConfig } from '../types.js';

const AI_IGNORE_FILES = [
  '.cursorignore',
  '.aiignore',
  '.claudeignore',
  '.codeiumignore',
] as const;

const ENV_IGNORE_LINE_RE = /^\s*(?:\*\*\/)?\.env(?:\*|\.\*|\.\w+)?\s*$/;

/**
 * Advisory check: if the repository uses AI coding assistant ignore files
 * (`.cursorignore`, `.aiignore`, `.claudeignore`, `.codeiumignore`), verify
 * that `.env` files are excluded so secrets are not ingested into AI context.
 */
export function runAiGuardCheck(config: ResolvedConfig): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  if (config.envFiles.length === 0) return diagnostics;

  for (const ignoreName of AI_IGNORE_FILES) {
    const fullPath = path.join(config.cwd, ignoreName);
    if (!fs.existsSync(fullPath)) continue;

    let content: string;
    try {
      content = fs.readFileSync(fullPath, 'utf8');
    } catch {
      continue;
    }

    const lines = content.split(/\r?\n/);
    const excludesEnv = lines.some(
      (line) => !line.trim().startsWith('#') && ENV_IGNORE_LINE_RE.test(line),
    );

    if (!excludesEnv) {
      diagnostics.push({
        rule: 'env/ai-exposed',
        severity: 'info',
        file: ignoreName,
        message: `"${ignoreName}" does not exclude ".env" files — AI coding tools may read local secrets into context.`,
        hint: `Add ".env" and ".env.*" (with "!.env.example") to ${ignoreName}.`,
      });
    }
  }

  return diagnostics;
}
