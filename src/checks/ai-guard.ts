import fs from 'node:fs';
import path from 'node:path';
import { detectLiveSecret } from './secret-leak.js';
import type { Diagnostic, ResolvedConfig } from '../types.js';

const AI_IGNORE_FILES = [
  '.cursorignore',
  '.aiignore',
  '.claudeignore',
  '.codeiumignore',
  '.windsurfignore',
  '.clineignore',
  '.rooignore',
  '.aiderignore',
  '.copilotignore',
] as const;

const MCP_CONFIG_FILES = [
  '.mcp.json',
  '.cursor/mcp.json',
  '.vscode/mcp.json',
  '.windsurf/mcp.json',
  '.roo/mcp.json',
] as const;

const ENV_IGNORE_LINE_RE = /^\s*(?:\*\*\/)?\.env(?:\*|\.\*|\.\w+)?\s*$/;
const INTERPOLATION_RE = /\$\{[^}]+\}|\{\{[^}]+\}\}/;
const AUTH_SCHEME_RE = /^(?:Bearer|Token|Basic)\s+/i;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function findLineNumber(content: string, serverName: string, key: string): number | undefined {
  const lines = content.split(/\r?\n/);
  const keyToken = `"${key}"`;
  const serverToken = `"${serverName}"`;

  const serverLineIdx = lines.findIndex((line) => line.includes(serverToken));
  if (serverLineIdx !== -1) {
    for (let i = serverLineIdx; i < lines.length; i++) {
      if (lines[i]?.includes(keyToken)) return i + 1;
    }
  }

  const fallbackIdx = lines.findIndex((line) => line.includes(keyToken));
  return fallbackIdx === -1 ? undefined : fallbackIdx + 1;
}

function scanMcpConfigFile(cwd: string, relPath: string): Diagnostic[] {
  const fullPath = path.join(cwd, relPath);
  if (!fs.existsSync(fullPath)) return [];

  let stat: fs.Stats;
  try {
    stat = fs.statSync(fullPath);
  } catch {
    return [];
  }
  if (!stat.isFile()) return [];

  let raw: string;
  try {
    raw = fs.readFileSync(fullPath, 'utf8');
  } catch {
    return [];
  }

  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return [];
  }

  if (!isRecord(parsed)) return [];

  const diagnostics: Diagnostic[] = [];
  const serverMaps: unknown[] = [parsed.mcpServers, parsed.servers];

  for (const serverMap of serverMaps) {
    if (!isRecord(serverMap)) continue;

    for (const [serverName, serverDef] of Object.entries(serverMap)) {
      if (!isRecord(serverDef)) continue;

      const sections: Array<{ data: unknown; isHeader: boolean }> = [
        { data: serverDef.env, isHeader: false },
        { data: serverDef.headers, isHeader: true },
      ];

      for (const section of sections) {
        if (!isRecord(section.data)) continue;

        for (const [key, value] of Object.entries(section.data)) {
          if (typeof value !== 'string') continue;
          const trimmed = value.trim();
          if (!trimmed || INTERPOLATION_RE.test(trimmed)) continue;

          const candidate = section.isHeader
            ? trimmed.replace(AUTH_SCHEME_RE, '').trim()
            : trimmed;
          if (!candidate) continue;

          const match = detectLiveSecret(key, candidate);
          if (!match) continue;

          diagnostics.push({
            rule: 'env/mcp-secret',
            severity: 'error',
            file: relPath,
            line: findLineNumber(raw, serverName, key),
            key,
            redactedPreview: match.redacted,
            message: `Possible live ${match.provider} hardcoded in MCP config "${relPath}" (server "${serverName}", key "${key}") (${match.redacted}).`,
            hint: `Replace with an environment variable reference (e.g. "\${env:${key}}") instead of hardcoding credentials in ${relPath}.`,
          });
        }
      }
    }
  }

  return diagnostics;
}

/**
 * Advisory and security check for AI coding tools:
 * 1. If the repository uses AI ignore files (e.g. `.cursorignore`, `.claudeignore`,
 *    `.windsurfignore`, `.clineignore`, `.rooignore`, `.aiderignore`, `.copilotignore`),
 *    verify that `.env` files are excluded so secrets are not ingested into AI context.
 * 2. Scan MCP configuration files (`.mcp.json`, `.cursor/mcp.json`, `.vscode/mcp.json`,
 *    `.windsurf/mcp.json`, `.roo/mcp.json`) for hardcoded live credentials.
 */
export function runAiGuardCheck(config: ResolvedConfig): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  if (config.envFiles.length > 0) {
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
          message: `"${ignoreName}" does not exclude ".env" files - AI coding tools may read local secrets into context.`,
          hint: `Add ".env" and ".env.*" (with "!.env.example") to ${ignoreName}.`,
        });
      }
    }
  }

  for (const relPath of MCP_CONFIG_FILES) {
    diagnostics.push(...scanMcpConfigFile(config.cwd, relPath));
  }

  return diagnostics;
}
