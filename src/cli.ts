import { parseArgs } from 'node:util';
import { checkEnv, formatResult, initProject } from './index.js';
import type { PreflightOptions, OutputFormat } from './types.js';

const VERSION = '0.4.0';

const HELP_TEXT = `
dotenv-guardrail v${VERSION} - Zero-config pre-flight check for .env files

Usage:
  npx dotenv-guardrail [options]
  npx dotenv-guardrail init [--config] [--force] [--cwd <dir>]

Options:
  --cwd <dir>          Working directory to inspect (default: current directory)
  --env <file>         Explicit .env file(s) to check (repeatable)
  --example <file>     Explicit example/template file (default: auto-detected)
  --format <type>      Output format: pretty | json | github | sarif (default: pretty)
  --fix                Safely append undocumented keys as empty placeholders & update .gitignore
  --config             (init) Also scaffold dotenv-guardrail.config.json
  --force              (init) Overwrite existing .env.example or config file
  --staged             Pre-commit mode: focus git checks on staged files
  --strict             Treat warnings as errors (exit code 1)
  -w, --workspaces     Scan monorepo packages from package.json / pnpm-workspace.yaml
  --no-drift           Disable drift & syntax checks
  --no-public-leak     Disable client-bundle prefix leak checks
  --no-git-guard       Disable git ignore/tracked/staged checks
  --no-secret-leak     Disable live secret scanning in templates
  --no-code-drift      Disable codebase process.env / import.meta.env audit
  --no-ai-guard        Disable AI ignore-file & MCP config checks
  -v, --version        Show version
  -h, --help           Show this help message

Exit Codes:
  0  All checks passed
  1  One or more error-level findings detected
  2  Invalid CLI arguments or configuration error

Examples:
  npx dotenv-guardrail
  npx dotenv-guardrail init --config
  npx dotenv-guardrail --fix
  npx dotenv-guardrail --staged
  npx dotenv-guardrail --workspaces
  npx dotenv-guardrail --format github --strict
  npx dotenv-guardrail --format sarif > dotenv-guardrail.sarif
`.trim();

const VALID_FORMATS = new Set<OutputFormat>(['pretty', 'json', 'github', 'sarif']);

function runCli(): void {
  let parsed: ReturnType<typeof parseArgs>;
  try {
    parsed = parseArgs({
      args: process.argv.slice(2),
      allowPositionals: true,
      strict: true,
      options: {
        cwd: { type: 'string' },
        env: { type: 'string', multiple: true },
        example: { type: 'string' },
        format: { type: 'string', default: 'pretty' },
        fix: { type: 'boolean', default: false },
        config: { type: 'boolean', default: false },
        force: { type: 'boolean', default: false },
        staged: { type: 'boolean', default: false },
        strict: { type: 'boolean', default: false },
        workspaces: { type: 'boolean', short: 'w', default: false },
        'no-drift': { type: 'boolean', default: false },
        'no-public-leak': { type: 'boolean', default: false },
        'no-git-guard': { type: 'boolean', default: false },
        'no-secret-leak': { type: 'boolean', default: false },
        'no-code-drift': { type: 'boolean', default: false },
        'no-ai-guard': { type: 'boolean', default: false },
        version: { type: 'boolean', short: 'v', default: false },
        help: { type: 'boolean', short: 'h', default: false },
      },
    });
  } catch (err) {
    process.stderr.write(
      `dotenv-guardrail: ${err instanceof Error ? err.message : String(err)}\nRun "dotenv-guardrail --help" for usage.\n`,
    );
    process.exit(2);
  }

  const values = parsed.values;

  if (values.help) {
    process.stdout.write(`${HELP_TEXT}\n`);
    process.exit(0);
  }

  if (values.version) {
    process.stdout.write(`${VERSION}\n`);
    process.exit(0);
  }

  const format = (values.format as string | undefined) ?? 'pretty';
  if (!VALID_FORMATS.has(format as OutputFormat)) {
    process.stderr.write(
      `dotenv-guardrail: Invalid --format "${format}". Expected one of: pretty, json, github, sarif.\n`,
    );
    process.exit(2);
  }

  if (parsed.positionals[0] === 'init') {
    try {
      const result = initProject({
        cwd: (values.cwd as string | undefined) ?? parsed.positionals[1],
        config: Boolean(values.config),
        force: Boolean(values.force),
      });
      for (const msg of result.messages) {
        process.stdout.write(`${msg}\n`);
      }
      process.stdout.write('Run "npx dotenv-guardrail" to verify your workspace.\n');
      process.exit(0);
    } catch (err) {
      process.stderr.write(
        `dotenv-guardrail init error: ${err instanceof Error ? err.message : String(err)}\n`,
      );
      process.exit(2);
    }
  }

  const positionalCwd = parsed.positionals[0];
  const options: PreflightOptions = {
    cwd: (values.cwd as string | undefined) ?? positionalCwd,
    envFiles: values.env as string[] | undefined,
    exampleFile: values.example as string | undefined,
    fix: Boolean(values.fix),
    staged: Boolean(values.staged),
    strict: Boolean(values.strict),
    workspaces: Boolean(values.workspaces),
    checks: {
      drift: !values['no-drift'],
      publicLeak: !values['no-public-leak'],
      gitGuard: !values['no-git-guard'],
      secretLeak: !values['no-secret-leak'],
      codeDrift: !values['no-code-drift'],
      aiGuard: !values['no-ai-guard'],
    },
  };

  try {
    const result = checkEnv(options);
    const output = formatResult(result, format as OutputFormat);
    process.stdout.write(`${output}\n`);
    process.exit(result.ok ? 0 : 1);
  } catch (err) {
    process.stderr.write(
      `dotenv-guardrail error: ${err instanceof Error ? err.message : String(err)}\n`,
    );
    process.exit(2);
  }
}

runCli();
