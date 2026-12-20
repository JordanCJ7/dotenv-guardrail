import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkEnv, formatJson, formatSarif } from '../dist/index.js';

function makeTempDir(prefix = 'dotenv-preflight-test-') {
  return fs.realpathSync(fs.mkdtempSync(path.join(os.tmpdir(), prefix)));
}

function writeFiles(root, files) {
  for (const [rel, content] of Object.entries(files)) {
    const full = path.join(root, rel);
    fs.mkdirSync(path.dirname(full), { recursive: true });
    fs.writeFileSync(full, content, 'utf8');
  }
}

test('drift check catches missing, extra, empty, and duplicate keys', () => {
  const dir = makeTempDir();
  try {
    writeFiles(dir, {
      '.env.example': 'DATABASE_URL=\nAPI_KEY=\n',
      '.env': 'DATABASE_URL=postgres://localhost/app\nEXTRA_KEY=1\nEMPTY_KEY=\nEXTRA_KEY=2\n',
    });

    const result = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });
    assert.equal(result.ok, false);

    const rules = new Set(result.diagnostics.map((d) => d.rule));
    assert.equal(rules.has('env/missing-key'), true);
    assert.equal(rules.has('env/extra-key'), true);
    assert.equal(rules.has('env/empty-value'), true);
    assert.equal(rules.has('env/duplicate-key'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('public-leak catches exposed secrets while allowing intentionally public keys', () => {
  const dir = makeTempDir();
  const fakeOpenAiKey = 'sk-proj-' + 'A1b2C3d4E5f6G7h8I9j0K1l2M3n4';
  const fakeStripePub = 'pk_live_' + '51Abcdefghijklmnopqrstuvwxyz1234';
  const fakeFirebaseKey = 'AIza' + 'SyDummyFirebaseWebKey12345678901234';

  try {
    writeFiles(dir, {
      '.env': [
        'NEXT_PUBLIC_STRIPE_SECRET_KEY=whsec_12345',
        `NEXT_PUBLIC_API_KEY=${fakeOpenAiKey}`,
        `NEXT_PUBLIC_STRIPE_PUBLISHABLE_KEY=${fakeStripePub}`,
        `NEXT_PUBLIC_FIREBASE_API_KEY=${fakeFirebaseKey}`,
        'NEXT_PUBLIC_POSTHOG_KEY=phc_abc1234567890',
        'VITE_DATABASE_URL=postgres://user:pass@db.example.io/prod',
      ].join('\n'),
    });

    const result = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });
    const leaks = result.diagnostics.filter((d) => d.rule === 'env/public-leak');
    const leakedKeys = leaks.map((d) => d.key).sort();

    assert.deepEqual(leakedKeys, [
      'NEXT_PUBLIC_API_KEY',
      'NEXT_PUBLIC_STRIPE_SECRET_KEY',
      'VITE_DATABASE_URL',
    ]);

    // Strict redaction guarantee: raw secret must NEVER appear in JSON or SARIF
    const jsonOut = formatJson(result);
    const sarifOut = formatSarif(result);
    assert.equal(jsonOut.includes(fakeOpenAiKey), false);
    assert.equal(sarifOut.includes(fakeOpenAiKey), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('secret-leak catches live credentials in .env.example and ignores placeholders', () => {
  const dir = makeTempDir();
  const fakeGhToken = 'ghp_' + '1234567890abcdefghijklmnopqrstuvwxyz';
  const fakeAwsKey = 'AKIA' + 'IOSFODNN7EXAMPLE';

  try {
    writeFiles(dir, {
      '.env.example': [
        `GITHUB_TOKEN=${fakeGhToken}`,
        `AWS_ACCESS_KEY_ID=${fakeAwsKey}`,
        'OPENAI_API_KEY=your_openai_api_key_here',
        'STRIPE_SECRET=<STRIPE_SECRET>',
        'DATABASE_URL=postgres://user:password@localhost:5432/dev',
      ].join('\n'),
    });

    const result = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });
    const secrets = result.diagnostics.filter((d) => d.rule === 'env/live-secret');
    assert.deepEqual(
      secrets.map((d) => d.key).sort(),
      ['AWS_ACCESS_KEY_ID', 'GITHUB_TOKEN'],
    );
    assert.equal(formatJson(result).includes(fakeGhToken), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('git-guard catches unignored, tracked, and staged .env files', () => {
  const dir = makeTempDir();
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });

    // Case 1: unignored .env
    writeFiles(dir, {
      '.env': 'API_KEY=123\n',
      '.env.example': 'API_KEY=\n',
    });
    let res = checkEnv({ cwd: dir, checks: { codeDrift: false } });
    assert.equal(res.diagnostics.some((d) => d.rule === 'env/git-not-ignored'), true);

    // Case 2: staged .env
    execFileSync('git', ['add', '.env'], { cwd: dir });
    res = checkEnv({ cwd: dir, staged: true });
    assert.equal(res.diagnostics.some((d) => d.rule === 'env/git-staged'), true);

    // Case 3: committed .env then added to .gitignore (still tracked!)
    execFileSync('git', ['commit', '-q', '-m', 'accidental commit'], { cwd: dir });
    writeFiles(dir, { '.gitignore': '.env\n' });
    res = checkEnv({ cwd: dir, checks: { codeDrift: false } });
    assert.equal(res.diagnostics.some((d) => d.rule === 'env/git-tracked'), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('code-drift detects phantom and unused env vars while ignoring built-ins', () => {
  const dir = makeTempDir();
  try {
    writeFiles(dir, {
      '.env.example': 'USED_KEY=\nUNUSED_KEY=\n',
      '.env': 'USED_KEY=abc\nUNUSED_KEY=def\n',
      'src/app.ts': [
        'const a = process.env.USED_KEY;',
        'const b = process.env.PHANTOM_KEY;',
        'const c = process.env.NODE_ENV;',
        'const d = import.meta.env.VITE_ALSO_PHANTOM;',
      ].join('\n'),
    });

    const res = checkEnv({ cwd: dir, checks: { gitGuard: false } });
    const phantoms = res.diagnostics.filter((d) => d.rule === 'env/phantom-var').map((d) => d.key).sort();
    const unused = res.diagnostics.filter((d) => d.rule === 'env/unused-var').map((d) => d.key);

    assert.deepEqual(phantoms, ['PHANTOM_KEY', 'VITE_ALSO_PHANTOM']);
    assert.deepEqual(unused, ['UNUSED_KEY']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ai-guard flags .cursorignore that fails to exclude .env', () => {
  const dir = makeTempDir();
  try {
    writeFiles(dir, {
      '.env': 'API_KEY=123\n',
      '.cursorignore': 'dist/\nnode_modules/\n',
    });

    let res = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });
    assert.equal(res.diagnostics.some((d) => d.rule === 'env/ai-exposed'), true);

    writeFiles(dir, { '.cursorignore': 'dist/\n.env\n' });
    res = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });
    assert.equal(res.diagnostics.some((d) => d.rule === 'env/ai-exposed'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
