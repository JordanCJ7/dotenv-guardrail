import type { CheckResult, Severity } from '../types.js';

function escapeGitHubData(value: string): string {
  return value
    .replace(/%/g, '%25')
    .replace(/\r/g, '%0D')
    .replace(/\n/g, '%0A');
}

function escapeGitHubProperty(value: string): string {
  return escapeGitHubData(value)
    .replace(/:/g, '%3A')
    .replace(/,/g, '%2C');
}

function mapSeverity(severity: Severity): 'error' | 'warning' | 'notice' {
  if (severity === 'error') return 'error';
  if (severity === 'warning') return 'warning';
  return 'notice';
}

/**
 * Format a `CheckResult` as native GitHub Actions workflow commands
 * so diagnostics appear as inline annotations on Pull Request diffs.
 */
export function formatGitHub(result: CheckResult): string {
  if (result.diagnostics.length === 0) {
    return `::notice title=dotenv-preflight::All checks passed (${result.filesChecked.length} files checked in ${result.durationMs}ms).`;
  }

  return result.diagnostics
    .map((d) => {
      const cmd = mapSeverity(d.severity);
      const props: string[] = [
        `file=${escapeGitHubProperty(d.file)}`,
        `title=${escapeGitHubProperty(d.rule)}`,
      ];
      if (d.line !== undefined) {
        props.push(`line=${d.line}`);
      }
      const body = d.hint ? `${d.message} Fix: ${d.hint}` : d.message;
      return `::${cmd} ${props.join(',')}::${escapeGitHubData(body)}`;
    })
    .join('\n');
}
