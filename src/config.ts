import fs from 'node:fs';
import path from 'node:path';
import type { PreflightOptions, ResolvedConfig } from './types.js';

export const DEFAULT_PUBLIC_PREFIXES = [
  'NEXT_PUBLIC_',
  'VITE_',
  'EXPO_PUBLIC_',
  'NUXT_PUBLIC_',
  'PUBLIC_',
  'REACT_APP_',
  'GATSBY_',
  'QUASAR_',
  'STORYBOOK_',
] as const;

const EXAMPLE_CANDIDATES = [
  '.env.example',
  '.env.template',
  '.env.sample',
  'env.example',
] as const;

const DEFAULT_SOURCE_DIRS = ['src', 'app', 'pages', 'lib', 'server', 'api', 'components'] as const;

const TEMPLATE_ENV_RE =
  /^(?:\.env|env)(?:[.-][A-Za-z0-9_-]+)*\.(?:example|template|sample|dist|defaults|schema)(?:[-.][A-Za-z0-9_-]+)?$/i;

const NON_SECRET_ENV_SUFFIX_RE = /\.(?:bak|vault|diff|patch)$/i;

const ENV_SYMLINK_POINTER_RE = /^\.\.?[\\/][^\r\n]*\.env(?:\.[^\\/\r\n\s]+)?$/;

const WORKSPACE_SKIP_DIRS = new Set([
  'node_modules',
  '.git',
  'dist',
  'build',
  '.next',
]);

/**
 * Determine whether a filename or path represents a non-secret `.env` template/example
 * (e.g. `.env.example`, `.env.example-e2e`, `.env.local.example`, `.env.dist`, `.env.defaults`).
 */
export function isTemplateEnvFile(fileNameOrPath: string): boolean {
  const base = fileNameOrPath.split(/[\\/]/).pop() ?? fileNameOrPath;
  return TEMPLATE_ENV_RE.test(base);
}

/**
 * Determine whether a filename or path represents a non-secret `.env` artifact
 * (templates/examples, backups, vaults, or diff/patch files).
 */
export function isNonSecretEnvFile(fileNameOrPath: string): boolean {
  const base = fileNameOrPath.split(/[\\/]/).pop() ?? fileNameOrPath;
  return isTemplateEnvFile(base) || NON_SECRET_ENV_SUFFIX_RE.test(base);
}

function isEnvSymlinkOrPointer(fullPath: string): boolean {
  try {
    const lstat = fs.lstatSync(fullPath);
    if (lstat.isSymbolicLink()) return true;
    if (!lstat.isFile()) return true;
    if (lstat.size > 0 && lstat.size < 256) {
      const content = fs.readFileSync(fullPath, 'utf8').trim();
      if (ENV_SYMLINK_POINTER_RE.test(content)) {
        return true;
      }
    }
    return false;
  } catch {
    return true;
  }
}

interface FileConfigShape {
  envFiles?: string[];
  exampleFile?: string;
  publicPrefixes?: string[];
  allowPublicKeys?: string[];
  ignoreKeys?: string[];
  checks?: PreflightOptions['checks'];
  strict?: boolean;
  sourceDirs?: string[];
  workspaces?: boolean;
}

function readOptionalFileConfig(cwd: string): FileConfigShape {
  // 1. dotenv-guardrail.config.json
  const jsonPath = path.join(cwd, 'dotenv-guardrail.config.json');
  if (fs.existsSync(jsonPath)) {
    try {
      return JSON.parse(fs.readFileSync(jsonPath, 'utf8')) as FileConfigShape;
    } catch (err) {
      throw new Error(
        `Invalid JSON in dotenv-guardrail.config.json: ${err instanceof Error ? err.message : String(err)}`,
      );
    }
  }

  // 2. "dotenv-guardrail" field in package.json
  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        'dotenv-guardrail'?: FileConfigShape;
      };
      const pkgCfg = pkg['dotenv-guardrail'];
      if (pkgCfg && typeof pkgCfg === 'object') {
        return pkgCfg;
      }
    } catch {
      // Ignore malformed package.json during config auto-discovery
    }
  }

  return {};
}

/**
 * Inspect `vite.config.*` for custom `envPrefix` declarations so custom
 * client-exposed prefixes are automatically guarded.
 */
function detectViteCustomPrefixes(cwd: string): string[] {
  const candidates = ['vite.config.ts', 'vite.config.js', 'vite.config.mts', 'vite.config.mjs'];
  for (const name of candidates) {
    const full = path.join(cwd, name);
    if (!fs.existsSync(full)) continue;
    try {
      const text = fs.readFileSync(full, 'utf8');
      // Match envPrefix: 'APP_' or envPrefix: ['APP_', 'CLIENT_']
      const single = text.match(/envPrefix\s*:\s*['"]([A-Za-z0-9_]+)['"]/);
      if (single?.[1]) return [single[1]];
      const arr = text.match(/envPrefix\s*:\s*\[([^\]]+)\]/);
      if (arr?.[1]) {
        const items = [...arr[1].matchAll(/['"]([A-Za-z0-9_]+)['"]/g)]
          .map((m) => m[1])
          .filter((s): s is string => Boolean(s));
        if (items.length > 0) return items;
      }
    } catch {
      // Best-effort detection
    }
  }
  return [];
}

/**
 * Discover `.env*` files in the workspace root (excluding example/template files).
 */
export function discoverEnvFiles(cwd: string, exampleFile: string | null): string[] {
  let entries: string[];
  try {
    entries = fs.readdirSync(cwd);
  } catch {
    return [];
  }

  const exampleSet = new Set<string>(EXAMPLE_CANDIDATES);
  if (exampleFile) exampleSet.add(path.basename(exampleFile));

  return entries
    .filter((name) => {
      if (exampleSet.has(name)) return false;
      if (isNonSecretEnvFile(name)) return false;
      return name === '.env' || name.startsWith('.env.');
    })
    .filter((name) => !isEnvSymlinkOrPointer(path.join(cwd, name)))
    .sort();
}

/**
 * Discover an example/template env file in the workspace root.
 */
export function discoverExampleFile(cwd: string): string | null {
  for (const candidate of EXAMPLE_CANDIDATES) {
    const full = path.join(cwd, candidate);
    if (fs.existsSync(full) && fs.statSync(full).isFile()) {
      return candidate;
    }
  }
  return null;
}

/**
 * Discover existing source directories for `code-drift` scanning.
 */
function discoverSourceDirs(cwd: string): string[] {
  const found: string[] = [];
  for (const dir of DEFAULT_SOURCE_DIRS) {
    const full = path.join(cwd, dir);
    try {
      if (fs.existsSync(full) && fs.statSync(full).isDirectory()) {
        found.push(dir);
      }
    } catch {
      // Ignore unreadable entries
    }
  }
  return found;
}

/**
 * Discover monorepo workspace packages declared in `package.json` (`workspaces`)
 * or `pnpm-workspace.yaml` (`packages`). Returns sorted, deduplicated relative POSIX paths.
 */
export function discoverWorkspaces(cwd: string): string[] {
  const patterns: string[] = [];

  // 1. package.json workspaces
  const pkgPath = path.join(cwd, 'package.json');
  if (fs.existsSync(pkgPath)) {
    try {
      const pkg = JSON.parse(fs.readFileSync(pkgPath, 'utf8')) as {
        workspaces?: string[] | { packages?: string[] };
      };
      if (Array.isArray(pkg.workspaces)) {
        patterns.push(...pkg.workspaces);
      } else if (pkg.workspaces && Array.isArray(pkg.workspaces.packages)) {
        patterns.push(...pkg.workspaces.packages);
      }
    } catch {
      // Ignore malformed package.json
    }
  }

  // 2. pnpm-workspace.yaml
  const pnpmPath = path.join(cwd, 'pnpm-workspace.yaml');
  if (fs.existsSync(pnpmPath)) {
    try {
      const content = fs.readFileSync(pnpmPath, 'utf8');
      let inPackages = false;
      for (const rawLine of content.split(/\r?\n/)) {
        const trimmed = rawLine.trim();
        if (!trimmed || trimmed.startsWith('#')) continue;
        if (/^packages\s*:/.test(trimmed)) {
          inPackages = true;
          continue;
        }
        if (inPackages) {
          if (trimmed.startsWith('- ')) {
            const val = trimmed
              .slice(2)
              .trim()
              .replace(/^['"]|['"]$/g, '')
              .replace(/\/+$/, '');
            if (val) patterns.push(val);
          } else if (!rawLine.startsWith(' ') && !rawLine.startsWith('\t')) {
            inPackages = false;
          }
        }
      }
    } catch {
      // Ignore unreadable pnpm-workspace.yaml
    }
  }

  const resolved = new Set<string>();
  const resolvedRoot = path.resolve(cwd);

  const hasPackageOrEnv = (dirPath: string): boolean => {
    try {
      const items = fs.readdirSync(dirPath);
      return items.some((name) => name === 'package.json' || name === '.env' || name.startsWith('.env.'));
    } catch {
      return false;
    }
  };

  const maybeAdd = (absDir: string): void => {
    const normalized = path.resolve(absDir);
    if (normalized === resolvedRoot) return;
    try {
      if (!fs.statSync(normalized).isDirectory()) return;
    } catch {
      return;
    }
    if (!hasPackageOrEnv(normalized)) return;
    const rel = path.relative(resolvedRoot, normalized).split(path.sep).join('/');
    if (rel && !rel.startsWith('..')) {
      resolved.add(rel);
    }
  };

  for (const rawPattern of patterns) {
    const pattern = rawPattern.trim().replace(/\\/g, '/').replace(/\/+$/, '');
    if (!pattern || pattern.startsWith('!')) continue;

    if (pattern.endsWith('/**') || pattern.endsWith('/*')) {
      const baseRel = pattern.endsWith('/**') ? pattern.slice(0, -3) : pattern.slice(0, -2);
      const baseAbs = baseRel ? path.resolve(resolvedRoot, baseRel) : resolvedRoot;
      let entries: fs.Dirent[];
      try {
        entries = fs.readdirSync(baseAbs, { withFileTypes: true });
      } catch {
        continue;
      }
      for (const entry of entries) {
        if (!entry.isDirectory()) continue;
        if (WORKSPACE_SKIP_DIRS.has(entry.name)) continue;
        maybeAdd(path.join(baseAbs, entry.name));
      }
    } else {
      maybeAdd(path.resolve(resolvedRoot, pattern));
    }
  }

  return Array.from(resolved).sort();
}

/**
 * Resolve final runtime configuration by merging defaults, optional config file,
 * and programmatic/CLI options.
 */
export function resolveConfig(options: PreflightOptions = {}): ResolvedConfig {
  const cwd = path.resolve(options.cwd ?? process.cwd());
  const fileCfg = readOptionalFileConfig(cwd);

  const exampleFile =
    options.exampleFile ?? fileCfg.exampleFile ?? discoverExampleFile(cwd);

  const envFiles =
    options.envFiles && options.envFiles.length > 0
      ? options.envFiles
      : fileCfg.envFiles && fileCfg.envFiles.length > 0
        ? fileCfg.envFiles
        : discoverEnvFiles(cwd, exampleFile);

  const vitePrefixes = detectViteCustomPrefixes(cwd);
  const publicPrefixes = Array.from(
    new Set([
      ...DEFAULT_PUBLIC_PREFIXES,
      ...vitePrefixes,
      ...(fileCfg.publicPrefixes ?? []),
      ...(options.publicPrefixes ?? []),
    ]),
  );

  const allowPublicKeys = new Set<string>([
    ...(fileCfg.allowPublicKeys ?? []),
    ...(options.allowPublicKeys ?? []),
  ]);

  const ignoreKeys = new Set<string>([
    ...(fileCfg.ignoreKeys ?? []),
    ...(options.ignoreKeys ?? []),
  ]);

  const mergedChecks = {
    drift: options.checks?.drift ?? fileCfg.checks?.drift ?? true,
    publicLeak: options.checks?.publicLeak ?? fileCfg.checks?.publicLeak ?? true,
    gitGuard: options.checks?.gitGuard ?? fileCfg.checks?.gitGuard ?? true,
    secretLeak: options.checks?.secretLeak ?? fileCfg.checks?.secretLeak ?? true,
    codeDrift: options.checks?.codeDrift ?? fileCfg.checks?.codeDrift ?? true,
    aiGuard: options.checks?.aiGuard ?? fileCfg.checks?.aiGuard ?? true,
  };

  const sourceDirs =
    options.sourceDirs && options.sourceDirs.length > 0
      ? options.sourceDirs
      : fileCfg.sourceDirs && fileCfg.sourceDirs.length > 0
        ? fileCfg.sourceDirs
        : discoverSourceDirs(cwd);

  return {
    cwd,
    envFiles,
    exampleFile,
    publicPrefixes,
    allowPublicKeys,
    ignoreKeys,
    checks: mergedChecks,
    strict: options.strict ?? fileCfg.strict ?? false,
    staged: options.staged ?? false,
    fix: options.fix ?? false,
    sourceDirs,
    workspaces: options.workspaces ?? fileCfg.workspaces ?? false,
  };
}
