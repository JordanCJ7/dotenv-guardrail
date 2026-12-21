import fs from 'node:fs';
import path from 'node:path';
import type { ParsedEnvEntry, ParsedEnvFile } from '../types.js';

const IGNORE_DIRECTIVE_RE = /dotenv-guardrail-ignore(?:-next-line)?(?:\s+([a-z0-9/_,\s-]+))?/i;
const IGNORE_FILE_RE = /dotenv-guardrail-ignore-file(?:\s+([a-z0-9/_,\s-]+))?/i;
const VALID_KEY_RE = /^[A-Za-z_][A-Za-z0-9_]*$/;
const COMMENTED_KEY_RE = /^#\s*(?:export\s+)?([A-Z_][A-Z0-9_]+)\s*=/;

/**
 * Normalize a file path to workspace-relative POSIX slashes.
 */
export function toPosixRelative(cwd: string, filePath: string): string {
  const rel = path.relative(cwd, filePath);
  return rel.split(path.sep).join('/') || path.basename(filePath);
}

/**
 * Parse rule tokens from an ignore directive comment.
 * Empty token list means "ignore all rules" (`*`).
 */
function parseRuleTokens(raw?: string): string[] {
  if (!raw || !raw.trim()) return ['*'];
  return raw
    .split(/[\s,]+/)
    .map((s) => s.trim().toLowerCase())
    .filter(Boolean)
    .map((token) => (token.startsWith('env/') ? token : `env/${token}`));
}

/**
 * Check whether a rule ID is suppressed by a set of ignore tokens.
 */
export function isRuleIgnored(ignored: Set<string>, ruleId: string): boolean {
  return ignored.has('*') || ignored.has(ruleId.toLowerCase());
}

/**
 * Parse a `.env` file's text content with accurate 1-based line numbers,
 * preserving duplicate keys, syntax errors, and inline ignore directives.
 */
export function parseEnvContent(
  content: string,
  filePath = '.env',
  cwd = process.cwd(),
): ParsedEnvFile {
  const entries: ParsedEnvEntry[] = [];
  const byKey = new Map<string, ParsedEnvEntry[]>();
  const syntaxIssues: ParsedEnvFile['syntaxIssues'] = [];
  const commentedKeys = new Set<string>();
  const fileIgnoredRules = new Set<string>();

  const lines = content.split(/\r?\n/);
  let pendingNextLineIgnores = new Set<string>();

  let i = 0;
  while (i < lines.length) {
    const lineNum = i + 1;
    const rawLine = lines[i] ?? '';
    const trimmed = rawLine.trim();

    if (trimmed === '') {
      pendingNextLineIgnores = new Set<string>();
      i += 1;
      continue;
    }

    if (trimmed.startsWith('#')) {
      const fileMatch = trimmed.match(IGNORE_FILE_RE);
      if (fileMatch) {
        for (const r of parseRuleTokens(fileMatch[1])) {
          fileIgnoredRules.add(r);
        }
      } else {
        const lineMatch = trimmed.match(IGNORE_DIRECTIVE_RE);
        if (lineMatch) {
          for (const r of parseRuleTokens(lineMatch[1])) {
            pendingNextLineIgnores.add(r);
          }
        } else {
          const commentedMatch = COMMENTED_KEY_RE.exec(trimmed);
          if (commentedMatch?.[1]) {
            commentedKeys.add(commentedMatch[1]);
          }
        }
      }
      i += 1;
      continue;
    }

    const eqIndex = rawLine.indexOf('=');
    if (eqIndex === -1) {
      syntaxIssues.push({
        line: lineNum,
        message: `Malformed line without '=' assignment.`,
        hint: `Use KEY=value format or prefix comments with '#'.`,
      });
      pendingNextLineIgnores = new Set<string>();
      i += 1;
      continue;
    }

    let keyPart = rawLine.slice(0, eqIndex).trim();
    let hasExport = false;
    if (/^export\s+/.test(keyPart)) {
      hasExport = true;
      keyPart = keyPart.replace(/^export\s+/, '').trim();
    }

    if (!VALID_KEY_RE.test(keyPart)) {
      syntaxIssues.push({
        line: lineNum,
        message: `Invalid environment variable key "${keyPart}".`,
        hint: `Keys must match /^[A-Za-z_][A-Za-z0-9_]*$/ with no spaces or hyphens.`,
      });
      pendingNextLineIgnores = new Set<string>();
      i += 1;
      continue;
    }

    const rawAfterEq = rawLine.slice(eqIndex + 1);
    const trimmedStart = rawAfterEq.trimStart();
    const ignoredRules = new Set<string>([
      ...fileIgnoredRules,
      ...pendingNextLineIgnores,
    ]);
    pendingNextLineIgnores = new Set<string>();

    let value = '';
    let quoted: ParsedEnvEntry['quoted'] = 'none';

    const firstChar = trimmedStart[0];
    if (firstChar === '"' || firstChar === "'" || firstChar === '`') {
      quoted =
        firstChar === '"'
          ? 'double'
          : firstChar === "'"
            ? 'single'
            : 'backtick';

      // Scan for matching closing quote (supports multiline quoted values)
      let acc = '';
      let closed = false;
      let cursorLine = trimmedStart.slice(1);
      let currentIdx = i;

      while (true) {
        let escaped = false;
        let foundAt = -1;
        for (let c = 0; c < cursorLine.length; c += 1) {
          const ch = cursorLine[c]!;
          if (escaped) {
            escaped = false;
            continue;
          }
          if (ch === '\\' && quoted === 'double') {
            escaped = true;
            continue;
          }
          if (ch === firstChar) {
            foundAt = c;
            break;
          }
        }

        if (foundAt !== -1) {
          acc += cursorLine.slice(0, foundAt);
          const trailing = cursorLine.slice(foundAt + 1).trim();
          if (trailing.startsWith('#')) {
            const inlineIgnore = trailing.match(IGNORE_DIRECTIVE_RE);
            if (inlineIgnore) {
              for (const r of parseRuleTokens(inlineIgnore[1])) {
                ignoredRules.add(r);
              }
            }
          }
          closed = true;
          i = currentIdx;
          break;
        }

        acc += cursorLine + '\n';
        currentIdx += 1;
        if (currentIdx >= lines.length) {
          break;
        }
        cursorLine = lines[currentIdx] ?? '';
      }

      if (!closed) {
        syntaxIssues.push({
          line: lineNum,
          message: `Unclosed ${quoted} quote for key "${keyPart}".`,
          hint: `Add the closing ${firstChar} quote on line ${lineNum}.`,
        });
      }

      value =
        quoted === 'double'
          ? acc
              .replace(/\\n/g, '\n')
              .replace(/\\r/g, '\r')
              .replace(/\\t/g, '\t')
              .replace(/\\"/g, '"')
              .replace(/\\\\/g, '\\')
          : acc;
    } else {
      // Unquoted value: strip inline comment (` # ...`), capture inline ignore directives
      const commentIdx = rawAfterEq.search(/\s+#/);
      let unquotedPart = rawAfterEq;
      if (commentIdx !== -1) {
        const commentText = rawAfterEq.slice(commentIdx).trim();
        const inlineIgnore = commentText.match(IGNORE_DIRECTIVE_RE);
        if (inlineIgnore) {
          for (const r of parseRuleTokens(inlineIgnore[1])) {
            ignoredRules.add(r);
          }
        }
        unquotedPart = rawAfterEq.slice(0, commentIdx);
      }

      value = unquotedPart.trim();

      // Flag unquoted values containing spaces (common cross-parser pitfall)
      if (/\s/.test(value)) {
        syntaxIssues.push({
          line: lineNum,
          message: `Unquoted value for "${keyPart}" contains whitespace.`,
          hint: `Wrap the value in double quotes: ${keyPart}="..."`,
        });
      }
    }

    const entry: ParsedEnvEntry = {
      key: keyPart,
      value,
      rawValue: rawAfterEq.trim(),
      line: lineNum,
      quoted,
      hasExport,
      ignoredRules,
    };

    entries.push(entry);
    const list = byKey.get(keyPart) ?? [];
    list.push(entry);
    byKey.set(keyPart, list);

    i += 1;
  }

  return {
    filePath: path.resolve(cwd, filePath),
    relativePath: toPosixRelative(cwd, path.resolve(cwd, filePath)),
    entries,
    byKey,
    syntaxIssues,
    commentedKeys,
    fileIgnoredRules,
  };
}

/**
 * Read and parse a `.env` file from disk.
 */
export function parseEnvFile(filePath: string, cwd = process.cwd()): ParsedEnvFile {
  const abs = path.resolve(cwd, filePath);
  const content = fs.readFileSync(abs, 'utf8');
  return parseEnvContent(content, abs, cwd);
}
