import type { CheckResult, RuleId, Severity } from '../types.js';

const RULE_DESCRIPTIONS: Record<RuleId, string> = {
  'env/missing-key': 'Environment variable documented in example file is missing from local .env.',
  'env/extra-key': 'Environment variable exists in .env but is undocumented in the example file.',
  'env/empty-value': 'Environment variable is defined with an empty value.',
  'env/duplicate-key': 'Environment variable is declared multiple times in the same file.',
  'env/syntax-error': 'Malformed .env syntax that may parse inconsistently across runtimes.',
  'env/public-leak': 'Secret key or live credential uses a client-exposed framework prefix.',
  'env/git-not-ignored': 'Secret .env file is not ignored by .gitignore.',
  'env/git-tracked': 'Secret .env file is actively tracked in the Git index.',
  'env/git-staged': 'Secret .env file is staged for commit.',
  'env/live-secret': 'Possible live credential detected in a tracked or example .env file.',
  'env/phantom-var': 'Environment variable referenced in source code is not defined in .env or example file.',
  'env/unused-var': 'Environment variable in example file was not found in scanned source directories.',
  'env/ai-exposed': 'AI assistant ignore file does not exclude .env files.',
  'env/mcp-secret': 'Possible live credential hardcoded in an MCP configuration file.',
};

function mapSarifLevel(severity: Severity): 'error' | 'warning' | 'note' {
  if (severity === 'error') return 'error';
  if (severity === 'warning') return 'warning';
  return 'note';
}

/**
 * Format a `CheckResult` as a SARIF 2.1.0 report for GitHub Code Scanning
 * and enterprise security dashboards.
 */
export function formatSarif(result: CheckResult, version = '0.4.0'): string {
  const triggeredRuleIds = Array.from(
    new Set(result.diagnostics.map((d) => d.rule)),
  );

  const sarif = {
    $schema: 'https://json.schemastore.org/sarif-2.1.0.json',
    version: '2.1.0',
    runs: [
      {
        tool: {
          driver: {
            name: 'dotenv-guardrail',
            version,
            informationUri: 'https://github.com/JordanCJ7/dotenv-guardrail',
            rules: triggeredRuleIds.map((id) => ({
              id,
              shortDescription: {
                text: RULE_DESCRIPTIONS[id] ?? id,
              },
            })),
          },
        },
        results: result.diagnostics.map((d) => ({
          ruleId: d.rule,
          level: mapSarifLevel(d.severity),
          message: {
            text: d.hint ? `${d.message} ${d.hint}` : d.message,
          },
          locations: [
            {
              physicalLocation: {
                artifactLocation: {
                  uri: d.file,
                },
                ...(d.line !== undefined
                  ? {
                      region: {
                        startLine: d.line,
                      },
                    }
                  : {}),
              },
            },
          ],
        })),
      },
    ],
  };

  return JSON.stringify(sarif, null, 2);
}
