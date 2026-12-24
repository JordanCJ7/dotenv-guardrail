import fs from 'node:fs';
import path from 'node:path';
import { toPosixRelative } from '../parser/env-parser.js';
import type { Diagnostic, ParsedEnvFile, ResolvedConfig } from '../types.js';

const CODE_EXTENSIONS = new Set([
  '.ts',
  '.tsx',
  '.js',
  '.jsx',
  '.mjs',
  '.cjs',
  '.mts',
  '.cts',
  '.vue',
  '.svelte',
  '.astro',
]);

const SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
  '.nuxt',
  '.svelte-kit',
  '.astro',
  '.turbo',
  'coverage',
  '.vercel',
  '.output',
]);

/**
 * Runtime / framework / platform built-ins that are injected automatically
 * and shouldn't be flagged as missing from `.env.example`.
 */
const BUILTIN_ENV_VARS = new Set([
  'NODE_ENV',
  'MODE',
  'DEV',
  'PROD',
  'SSR',
  'BASE_URL',
  'CI',
  'TZ',
  'PATH',
  'HOME',
  'USER',
  'SHELL',
  'PWD',
  'TERM',
  'DEBUG',
  'NO_COLOR',
  'FORCE_COLOR',
  'VITEST',
  'VITEST_WORKER_ID',
  'JEST_WORKER_ID',
  'TEST',
  'PLAYWRIGHT',
  'CI_PLAYWRIGHT',
  'PLAYWRIGHT_TEST_BASE_URL',
  'CYPRESS',
  'STORYBOOK',
  'HOSTNAME',
  'TMPDIR',
  'TEMP',
  'TMP',
  'ANALYZE',
  'TURBO_HASH',
  'TURBO_TEAM',
  'TURBO_TOKEN',
  'NEXT_RUNTIME',
  'NEXT_PHASE',
  'VERCEL',
  'VERCEL_ENV',
  'VERCEL_URL',
  'VERCEL_PROJECT_ID',
  'VERCEL_PROJECT_PRODUCTION_URL',
  'VERCEL_BRANCH_URL',
  'VERCEL_REGION',
  'VERCEL_DEPLOYMENT_ID',
  'VERCEL_AUTOMATION_BYPASS_SECRET',
  'VERCEL_GIT_PROVIDER',
  'VERCEL_GIT_REPO_SLUG',
  'VERCEL_GIT_REPO_OWNER',
  'VERCEL_GIT_COMMIT_REF',
  'VERCEL_GIT_COMMIT_SHA',
  'VERCEL_GIT_COMMIT_MESSAGE',
  'VERCEL_GIT_COMMIT_AUTHOR_LOGIN',
  'VERCEL_GIT_COMMIT_AUTHOR_NAME',
  'NEXT_PUBLIC_VERCEL_ENV',
  'NEXT_PUBLIC_VERCEL_URL',
  'NEXT_PUBLIC_VERCEL_BRANCH_URL',
  'NEXT_PUBLIC_VERCEL_PROJECT_PRODUCTION_URL',
  'NETLIFY',
  'CF_PAGES',
  'PORT',
  'HOST',
  'RENDER',
  'RENDER_INTERNAL_HOSTNAME',
  'RENDER_EXTERNAL_URL',
  'RENDER_SERVICE_ID',
  'RAILWAY_ENVIRONMENT',
  'RAILWAY_PUBLIC_DOMAIN',
  'FLY_APP_NAME',
  'FLY_REGION',
  'PRIMARY_REGION',
  'SKIP_ENV_VALIDATION',
  'GITHUB_ACTIONS',
  'GITHUB_SHA',
  'GITHUB_REF',
]);

// Matches:
// - process.env.MY_VAR
// - process.env['MY_VAR'] / process.env["MY_VAR"]
// - import.meta.env.MY_VAR / import.meta.env['MY_VAR']
// - Bun.env.MY_VAR
// - Deno.env.get('MY_VAR')
const ENV_REF_PATTERNS: RegExp[] = [
  /\b(?:process|Bun)\.env\.([A-Z_][A-Z0-9_]*)\b/g,
  /\b(?:process|Bun)\.env\[['"]([A-Z_][A-Z0-9_]*)['"]\]/g,
  /\bimport\.meta\.env\.([A-Z_][A-Z0-9_]*)\b/g,
  /\bimport\.meta\.env\[['"]([A-Z_][A-Z0-9_]*)['"]\]/g,
  /\bDeno\.env\.get\(\s*['"]([A-Z_][A-Z0-9_]*)['"]\s*\)/g,
];

// Detects whole-object / dynamic env validation (e.g. Joi, Zod, t3-env, envalid, Vite Object.entries)
const DYNAMIC_ENV_ACCESS_RE =
  /\b(?:Object\.(?:entries|keys|values|assign)\(\s*(?:process|import\.meta|Bun)\.env\b|(?:validate|safeParse|parse|parseAsync|safeParseAsync|cleanEnv)\(\s*(?:process|import\.meta|Bun)\.env\b|\.\.\.(?:process|import\.meta|Bun)\.env\b|createEnv\s*\()/;

interface CodeReference {
  file: string;
  line: number;
}

function collectSourceFiles(dirPath: string, out: string[], maxFiles = 2000): void {
  if (out.length >= maxFiles) return;
  let entries: fs.Dirent[];
  try {
    entries = fs.readdirSync(dirPath, { withFileTypes: true });
  } catch {
    return;
  }

  for (const entry of entries) {
    if (out.length >= maxFiles) return;
    if (entry.isDirectory()) {
      if (SKIP_DIRS.has(entry.name)) continue;
      collectSourceFiles(path.join(dirPath, entry.name), out, maxFiles);
    } else if (entry.isFile()) {
      const ext = path.extname(entry.name).toLowerCase();
      if (CODE_EXTENSIONS.has(ext)) {
        out.push(path.join(dirPath, entry.name));
      }
    }
  }
}

/**
 * Scan source directories for environment variable references (`process.env`,
 * `import.meta.env`, `Bun.env`, `Deno.env.get`) and report:
 * - `env/phantom-var`: referenced in code, missing from both `.env.example` and `.env*`
 * - `env/unused-var`: declared in `.env.example`, never referenced in scanned source code
 */
export function runCodeDriftCheck(
  envFiles: ParsedEnvFile[],
  exampleFile: ParsedEnvFile | null,
  config: ResolvedConfig,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  if (config.sourceDirs.length === 0) return diagnostics;
  // Need at least one env or example file for meaningful comparison
  if (!exampleFile && envFiles.length === 0) return diagnostics;

  const sourceFiles: string[] = [];
  for (const dir of config.sourceDirs) {
    const abs = path.resolve(config.cwd, dir);
    if (fs.existsSync(abs)) {
      collectSourceFiles(abs, sourceFiles);
    }
  }

  if (sourceFiles.length === 0) return diagnostics;

  const references = new Map<string, CodeReference[]>();
  let hasDynamicEnvAccess = false;

  for (const filePath of sourceFiles) {
    let content: string;
    try {
      content = fs.readFileSync(filePath, 'utf8');
    } catch {
      continue;
    }

    // Fast pre-check before line splitting
    if (!content.includes('.env') && !content.includes('createEnv')) continue;

    if (!hasDynamicEnvAccess && DYNAMIC_ENV_ACCESS_RE.test(content)) {
      hasDynamicEnvAccess = true;
    }

    if (!content.includes('.env')) continue;

    const rel = toPosixRelative(config.cwd, filePath);
    const lines = content.split(/\r?\n/);

    for (let idx = 0; idx < lines.length; idx += 1) {
      const lineText = lines[idx] ?? '';
      if (!lineText.includes('.env')) continue;
      const trimmedLine = lineText.trimStart();
      if (trimmedLine.startsWith('//') || trimmedLine.startsWith('*')) continue;
      if (/dotenv-guardrail-ignore(?:\s|$)/i.test(lineText)) continue;

      for (const pattern of ENV_REF_PATTERNS) {
        pattern.lastIndex = 0;
        let match: RegExpExecArray | null;
        while ((match = pattern.exec(lineText)) !== null) {
          const key = match[1];
          if (!key || BUILTIN_ENV_VARS.has(key) || config.ignoreKeys.has(key)) {
            continue;
          }
          const list = references.get(key) ?? [];
          list.push({ file: rel, line: idx + 1 });
          references.set(key, list);
        }
      }
    }
  }

  const definedKeys = new Set<string>();
  if (exampleFile) {
    for (const k of exampleFile.byKey.keys()) definedKeys.add(k);
    for (const k of exampleFile.commentedKeys) definedKeys.add(k);
  }
  for (const file of envFiles) {
    for (const k of file.byKey.keys()) definedKeys.add(k);
    for (const k of file.commentedKeys) definedKeys.add(k);
  }

  // 1. Phantom vars: used in code but missing from all env & example files
  for (const [key, refs] of references.entries()) {
    if (!definedKeys.has(key)) {
      const first = refs[0]!;
      const extraCount = refs.length - 1;
      const suffix = extraCount > 0 ? ` (+${extraCount} more reference${extraCount > 1 ? 's' : ''})` : '';
      diagnostics.push({
        rule: 'env/phantom-var',
        severity: 'warning',
        file: first.file,
        line: first.line,
        key,
        message: `Environment variable "${key}" is referenced in code${suffix} but is not defined in any .env or example file.`,
        hint: exampleFile
          ? `Add "${key}=" to "${exampleFile.relativePath}" and set it in your local .env.`
          : `Define "${key}" in your .env file (or add it to ignoreKeys if injected by your host).`,
      });
    }
  }

  // 2. Unused vars: in .env.example, never referenced in scanned source files
  // Suppressed automatically when the repo validates/iterates process.env or import.meta.env dynamically
  if (exampleFile && !hasDynamicEnvAccess) {
    for (const [key, entries] of exampleFile.byKey.entries()) {
      if (config.ignoreKeys.has(key) || BUILTIN_ENV_VARS.has(key)) continue;
      const entry = entries[0]!;
      if (entry.ignoredRules.has('*') || entry.ignoredRules.has('env/unused-var')) continue;
      if (!references.has(key)) {
        diagnostics.push({
          rule: 'env/unused-var',
          severity: 'info',
          file: exampleFile.relativePath,
          line: entry.line,
          key,
          message: `Variable "${key}" in "${exampleFile.relativePath}" was not found in scanned source directories (${config.sourceDirs.join(', ')}).`,
          hint: `Remove it if obsolete, or ignore if consumed by a config/runtime tool outside ${config.sourceDirs.join(', ')}.`,
        });
      }
    }
  }

  return diagnostics;
}
