import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync, spawnSync } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import { checkEnv, formatGitHub, formatPretty, formatSarif } from '../dist/index.js';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const CLI_PATH = path.resolve(__dirname, '../dist/cli.js');

function makeTempDir() {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), 'dotenv-guardrail-cli-')));
}

test('--fix safely appends undocumented keys as empty placeholders without copying secrets', () => {
  const dir = makeTempDir();
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    fs.writeFileSync(path.join(dir, '.env.example'), 'EXISTING=\n', 'utf8');
    fs.writeFileSync(
      path.join(dir, '.env'),
      'EXISTING=ok\nNEW_SECRET=super_sensitive_value_999\n',
      'utf8',
    );

    const result = checkEnv({ cwd: dir, fix: true, checks: { codeDrift: false } });
    assert.equal(result.ok, true);
    assert.equal(result.fixesApplied.length, 2);

    const exampleAfter = fs.readFileSync(path.join(dir, '.env.example'), 'utf8');
    assert.equal(exampleAfter.includes('NEW_SECRET='), true);
    assert.equal(exampleAfter.includes('super_sensitive_value_999'), false);

    const gitignoreAfter = fs.readFileSync(path.join(dir, '.gitignore'), 'utf8');
    assert.equal(gitignoreAfter.includes('.env'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('reporters emit valid pretty, github, and SARIF 2.1.0 output', () => {
  const dir = makeTempDir();
  try {
    fs.writeFileSync(path.join(dir, '.env'), 'NEXT_PUBLIC_SECRET_KEY=abc\n', 'utf8');
    const result = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });

    const pretty = formatPretty(result, false);
    assert.equal(pretty.includes('env/public-leak'), true);
    assert.equal(pretty.includes('dotenv-guardrail failed'), true);

    const github = formatGitHub(result);
    assert.equal(github.startsWith('::error file=.env,title=env/public-leak,line=1::'), true);

    const sarif = JSON.parse(formatSarif(result));
    assert.equal(sarif.version, '2.1.0');
    assert.equal(sarif.runs[0].tool.driver.name, 'dotenv-guardrail');
    assert.equal(sarif.runs[0].results[0].ruleId, 'env/public-leak');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI exits with 0 on clean repo, 1 on errors, and 2 on invalid args', () => {
  const dir = makeTempDir();
  try {
    fs.writeFileSync(path.join(dir, '.env.example'), 'APP_NAME=\n', 'utf8');
    fs.writeFileSync(path.join(dir, '.env'), 'APP_NAME=demo\n', 'utf8');

    const passRun = spawnSync(process.execPath, [CLI_PATH, '--cwd', dir, '--no-git-guard', '--no-code-drift'], {
      encoding: 'utf8',
    });
    assert.equal(passRun.status, 0);
    assert.equal(passRun.stdout.includes('dotenv-guardrail passed'), true);

    fs.writeFileSync(path.join(dir, '.env'), 'NEXT_PUBLIC_DB_PASSWORD=secret\n', 'utf8');
    const failRun = spawnSync(process.execPath, [CLI_PATH, '--cwd', dir, '--no-git-guard', '--no-code-drift', '--format', 'json'], {
      encoding: 'utf8',
    });
    assert.equal(failRun.status, 1);
    const parsed = JSON.parse(failRun.stdout);
    assert.equal(parsed.ok, false);

    const badArgRun = spawnSync(process.execPath, [CLI_PATH, '--format', 'xml'], {
      encoding: 'utf8',
    });
    assert.equal(badArgRun.status, 2);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('--workspaces discovers and checks package.json and pnpm-workspace.yaml packages', () => {
  const dir = makeTempDir();
  try {
    fs.mkdirSync(path.join(dir, 'apps/web'), { recursive: true });
    fs.mkdirSync(path.join(dir, 'packages/api'), { recursive: true });

    fs.writeFileSync(
      path.join(dir, 'package.json'),
      JSON.stringify({ name: 'mono', workspaces: ['apps/*'] }),
      'utf8',
    );
    fs.writeFileSync(
      path.join(dir, 'pnpm-workspace.yaml'),
      'packages:\n  - "packages/*"\n',
      'utf8',
    );
    fs.writeFileSync(path.join(dir, 'apps/web/.env'), 'NEXT_PUBLIC_DB_PASSWORD=nope\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'packages/api/.env.example'), 'API_KEY=\n', 'utf8');
    fs.writeFileSync(path.join(dir, 'packages/api/.env'), 'OTHER=1\n', 'utf8');

    const run = spawnSync(
      process.execPath,
      [CLI_PATH, '--cwd', dir, '--workspaces', '--no-git-guard', '--no-code-drift', '--format', 'json'],
      { encoding: 'utf8' },
    );
    assert.equal(run.status, 1);

    const parsed = JSON.parse(run.stdout);
    assert.equal(parsed.ok, false);
    assert.equal(parsed.filesChecked.includes('apps/web/.env'), true);
    assert.equal(parsed.filesChecked.includes('packages/api/.env'), true);
    assert.equal(parsed.filesChecked.includes('packages/api/.env.example'), true);

    const webLeak = parsed.diagnostics.find((d) => d.rule === 'env/public-leak');
    assert.equal(webLeak?.file, 'apps/web/.env');

    const apiMissing = parsed.diagnostics.find((d) => d.rule === 'env/missing-key');
    assert.equal(apiMissing?.file, 'packages/api/.env');
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
