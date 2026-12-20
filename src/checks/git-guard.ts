import { execFileSync } from 'node:child_process';
import type { Diagnostic, ResolvedConfig } from '../types.js';

function runGit(cwd: string, args: string[]): { ok: boolean; stdout: string } {
  try {
    const stdout = execFileSync('git', args, {
      cwd,
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    return { ok: true, stdout: stdout.trim() };
  } catch {
    return { ok: false, stdout: '' };
  }
}

function isGitRepo(cwd: string): boolean {
  const res = runGit(cwd, ['rev-parse', '--is-inside-work-tree']);
  return res.ok && res.stdout === 'true';
}

function isSecretEnvFilename(relPath: string, exampleFile: string | null): boolean {
  const base = relPath.split('/').pop() ?? relPath;
  if (exampleFile && relPath === exampleFile) return false;
  if (
    base === '.env.example' ||
    base === '.env.template' ||
    base === '.env.sample' ||
    base === 'env.example' ||
    base.endsWith('.schema')
  ) {
    return false;
  }
  return base === '.env' || base.startsWith('.env.');
}

/**
 * Verify that `.env*` files are properly ignored by Git, not already tracked
 * in the Git index, and not staged for commit.
 */
export function runGitGuardCheck(config: ResolvedConfig): {
  diagnostics: Diagnostic[];
  trackedEnvFiles: string[];
} {
  const diagnostics: Diagnostic[] = [];
  const trackedEnvFiles: string[] = [];

  if (!isGitRepo(config.cwd)) {
    return { diagnostics, trackedEnvFiles };
  }

  // 1. Check staged files (high-priority pre-commit gate)
  const stagedRes = runGit(config.cwd, ['diff', '--cached', '--name-only', '--diff-filter=ACMR']);
  const stagedSet = new Set<string>();
  if (stagedRes.ok && stagedRes.stdout) {
    for (const rel of stagedRes.stdout.split(/\r?\n/).filter(Boolean)) {
      if (isSecretEnvFilename(rel, config.exampleFile)) {
        stagedSet.add(rel);
        diagnostics.push({
          rule: 'env/git-staged',
          severity: 'error',
          file: rel,
          message: `Secret environment file "${rel}" is staged for commit!`,
          hint: `Unstage it immediately with: git reset HEAD ${rel}`,
        });
      }
    }
  }

  // 2. Check tracked files in the Git index (catches .env committed BEFORE .gitignore was updated)
  const trackedRes = runGit(config.cwd, ['ls-files']);
  const trackedSet = new Set<string>();
  if (trackedRes.ok && trackedRes.stdout) {
    for (const rel of trackedRes.stdout.split(/\r?\n/).filter(Boolean)) {
      if (isSecretEnvFilename(rel, config.exampleFile)) {
        trackedSet.add(rel);
        trackedEnvFiles.push(rel);
        if (!stagedSet.has(rel)) {
          diagnostics.push({
            rule: 'env/git-tracked',
            severity: 'error',
            file: rel,
            message: `Environment file "${rel}" is actively tracked by Git (even if listed in .gitignore).`,
            hint: `Stop tracking without deleting your local file: git rm --cached ${rel}`,
          });
        }
      }
    }
  }

  // 3. Unless in --staged-only mode, verify every discovered .env* file is git-ignored
  if (!config.staged) {
    for (const rel of config.envFiles) {
      if (trackedSet.has(rel) || stagedSet.has(rel)) continue;
      if (!isSecretEnvFilename(rel, config.exampleFile)) continue;

      const ignoreCheck = runGit(config.cwd, ['check-ignore', '-q', rel]);
      if (!ignoreCheck.ok) {
        diagnostics.push({
          rule: 'env/git-not-ignored',
          severity: 'error',
          file: rel,
          message: `Environment file "${rel}" is NOT ignored by .gitignore — one accidental "git add ." will commit your secrets.`,
          hint: `Add "${rel}" to .gitignore or run "npx dotenv-preflight --fix".`,
        });
      }
    }
  }

  return { diagnostics, trackedEnvFiles };
}
