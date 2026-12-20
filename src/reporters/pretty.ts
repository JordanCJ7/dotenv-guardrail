import type { CheckResult, Diagnostic, Severity } from '../types.js';

function useColor(): boolean {
  if (process.env.NO_COLOR !== undefined) return false;
  if (process.env.FORCE_COLOR !== undefined && process.env.FORCE_COLOR !== '0') return true;
  return Boolean(process.stdout.isTTY);
}

function makeStyler(enabled: boolean) {
  const wrap = (open: string, close = '\x1b[0m') =>
    (text: string) => (enabled ? `${open}${text}${close}` : text);

  return {
    bold: wrap('\x1b[1m'),
    dim: wrap('\x1b[2m'),
    red: wrap('\x1b[31m'),
    yellow: wrap('\x1b[33m'),
    cyan: wrap('\x1b[36m'),
    green: wrap('\x1b[32m'),
    gray: wrap('\x1b[90m'),
  };
}

function severityBadge(severity: Severity, c: ReturnType<typeof makeStyler>): string {
  switch (severity) {
    case 'error':
      return c.red(c.bold('ERROR'));
    case 'warning':
      return c.yellow(c.bold('WARN '));
    case 'info':
      return c.cyan(c.bold('INFO '));
  }
}

/**
 * Format a `CheckResult` as a concise, human-friendly terminal report.
 */
export function formatPretty(result: CheckResult, color = useColor()): string {
  const c = makeStyler(color);
  const lines: string[] = [];

  if (result.fixesApplied.length > 0) {
    lines.push(c.green(c.bold('Auto-fixes applied:')));
    for (const fix of result.fixesApplied) {
      lines.push(`  ${c.green('✓')} ${fix}`);
    }
    lines.push('');
  }

  if (result.diagnostics.length === 0) {
    const fileCount = result.filesChecked.length;
    const fileLabel = `${fileCount} file${fileCount === 1 ? '' : 's'}`;
    lines.push(
      `${c.green(c.bold('✓ dotenv-preflight passed'))} ${c.dim(`(${fileLabel} checked in ${result.durationMs}ms)`)}`,
    );
    return lines.join('\n');
  }

  // Group diagnostics by file for clean scanning
  const byFile = new Map<string, Diagnostic[]>();
  for (const d of result.diagnostics) {
    const list = byFile.get(d.file) ?? [];
    list.push(d);
    byFile.set(d.file, list);
  }

  for (const [file, items] of byFile.entries()) {
    lines.push(c.bold(file));
    for (const d of items) {
      const loc = d.line !== undefined ? c.dim(`:${d.line}`) : '';
      const badge = severityBadge(d.severity, c);
      const rule = c.gray(`[${d.rule}]`);
      lines.push(`  ${badge} ${rule} ${d.message}${loc ? ` ${c.dim(`(${file}${loc})`)}` : ''}`);
      if (d.hint) {
        lines.push(`        ${c.dim('→')} ${c.dim(d.hint)}`);
      }
    }
    lines.push('');
  }

  const { errors, warnings, info } = result.summary;
  const parts: string[] = [];
  if (errors > 0) parts.push(c.red(`${errors} error${errors === 1 ? '' : 's'}`));
  if (warnings > 0) parts.push(c.yellow(`${warnings} warning${warnings === 1 ? '' : 's'}`));
  if (info > 0) parts.push(c.cyan(`${info} info`));

  const icon = result.ok ? c.green(c.bold('✓')) : c.red(c.bold('✖'));
  const status = result.ok ? c.green(c.bold('dotenv-preflight passed')) : c.red(c.bold('dotenv-preflight failed'));
  const fileCount = result.filesChecked.length;
  const fileLabel = `${fileCount} file${fileCount === 1 ? '' : 's'}`;

  lines.push(
    `${icon} ${status}: ${parts.join(', ')} ${c.dim(`(${fileLabel} checked in ${result.durationMs}ms)`)}`,
  );

  return lines.join('\n');
}
