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

interface FileConfigShape {
  envFiles?: string[];
  exampleFile?: string;
  publicPrefixes?: string[];
  allowPublicKeys?: string[];
  ignoreKeys?: string[];
  checks?: PreflightOptions['checks'];
  strict?: boolean;
  sourceDirs?: string[];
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
      if (name === '.env') return true;
      if (name.startsWith('.env.')) {
        // Ignore common backup or schema files
        if (name.endsWith('.bak') || name.endsWith('.schema') || name.endsWith('.vault')) {
          return false;
        }
        return true;
      }
      return false;
    })
    .filter((name) => {
      try {
        return fs.statSync(path.join(cwd, name)).isFile();
      } catch {
        return false;
      }
    })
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
  };
}
