import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { checkEnv, formatJson, formatSarif, initProject } from '../dist/index.js';

function makeTempDir(prefix = 'dotenv-guardrail-test-') {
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

test('secret-leak ignores inline placeholder DB URLs while catching real DB credentials', () => {
  const dir = makeTempDir();
  const fakeDbPass = 'R3al' + 'S3cr3t99';
  const fakeDbUrl = `postgres://produser:${fakeDbPass}@db.prod.example.io:5432/app`;
  try {
    writeFiles(dir, {
      '.env.example': [
        'SUPABASE_URL="postgres://postgres.[USERNAME]:[PASSWORD]@aws-0-eu-central-1.pooler.supabase.com:6543/postgres?workaround=supabase-pooler.vercel"',
        'ANGLE_URL=postgres://<USER>:<PASS>@db.prod.example.io:5432/app',
        'MASKED_URL=postgresql://***',
        `LIVE_URL=${fakeDbUrl}`,
      ].join('\n'),
    });

    const result = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });
    const secrets = result.diagnostics.filter((d) => d.rule === 'env/live-secret');
    assert.deepEqual(secrets.map((d) => d.key), ['LIVE_URL']);
    assert.equal(formatJson(result).includes(fakeDbPass), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('git-guard and discovery ignore template .env variants while catching tracked .env', () => {
  const dir = makeTempDir();
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });

    writeFiles(dir, {
      'apps/web/.env.example-e2e': 'API_URL=http://localhost:3000\n',
      '.env.local.example': 'API_URL=\n',
      '.env.dist': 'API_URL=\n',
      '.env': 'SECRET=real\n',
    });

    execFileSync('git', ['add', '.'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });

    const res = checkEnv({ cwd: dir, checks: { codeDrift: false } });
    const tracked = res.diagnostics.filter((d) => d.rule === 'env/git-tracked').map((d) => d.file);
    assert.deepEqual(tracked, ['.env']);
    assert.deepEqual(res.filesChecked, ['.env']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('code-drift suppresses unused-var on dynamic env validation and ignores runner built-ins', () => {
  const dir = makeTempDir();
  try {
    writeFiles(dir, {
      '.env.example': 'PORT=\nMONGODB_URL=\nJWT_SECRET=\n',
      '.env': 'PORT=3000\nMONGODB_URL=mongodb://localhost/app\nJWT_SECRET=dev\n',
      'src/config.js': [
        'const schema = { validate: (x) => x };',
        'schema.validate(process.env);',
        'const isTest = process.env.TEST || process.env.PLAYWRIGHT || process.env.CI_PLAYWRIGHT;',
        'const missing = process.env.ACTUALLY_PHANTOM;',
      ].join('\n'),
    });

    const res = checkEnv({ cwd: dir, checks: { gitGuard: false } });
    assert.equal(res.diagnostics.some((d) => d.rule === 'env/unused-var'), false);
    const phantoms = res.diagnostics.filter((d) => d.rule === 'env/phantom-var').map((d) => d.key);
    assert.deepEqual(phantoms, ['ACTUALLY_PHANTOM']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('code-drift suppresses unused-var when iterating Object.entries(import.meta.env)', () => {
  const dir = makeTempDir();
  try {
    writeFiles(dir, {
      '.env.example': 'VITE_APP_API_URL=\nVITE_APP_MOCK=\n',
      'src/env.ts': 'export const vars = Object.entries(import.meta.env);\n',
    });

    const res = checkEnv({ cwd: dir, checks: { gitGuard: false } });
    assert.equal(res.diagnostics.some((d) => d.rule === 'env/unused-var'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('code-drift ignores Vercel built-ins and commented-out optional keys', () => {
  const dir = makeTempDir();
  try {
    writeFiles(dir, {
      '.env.example': [
        'ACTIVE_KEY=',
        '# ARCJET_KEY=',
        '# NEXT_PUBLIC_SENTRY_DSN=',
      ].join('\n'),
      '.env': 'ACTIVE_KEY=1\n',
      'src/app.ts': [
        'const a = process.env.ACTIVE_KEY;',
        'const b = process.env.ARCJET_KEY;',
        'const c = process.env.NEXT_PUBLIC_SENTRY_DSN;',
        'const d = process.env.VERCEL_PROJECT_PRODUCTION_URL;',
        'const e = process.env.VERCEL_PROJECT_ID;',
        'const f = process.env.VERCEL_AUTOMATION_BYPASS_SECRET;',
        'const g = process.env.STILL_PHANTOM;',
      ].join('\n'),
    });

    const res = checkEnv({ cwd: dir, checks: { gitGuard: false } });
    const phantoms = res.diagnostics.filter((d) => d.rule === 'env/phantom-var').map((d) => d.key);
    assert.deepEqual(phantoms, ['STILL_PHANTOM']);
    assert.equal(res.diagnostics.some((d) => d.rule === 'env/missing-key'), false);
    assert.equal(res.diagnostics.some((d) => d.rule === 'env/unused-var'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('public-leak allows boolean/empty feature flags containing PASSWORD while catching real secrets', () => {
  const dir = makeTempDir();
  try {
    writeFiles(dir, {
      '.env.example': [
        'NEXT_PUBLIC_DISABLE_EMAIL_PASSWORD_SIGNUP=',
        'NEXT_PUBLIC_DISABLE_EMAIL_PASSWORD_SIGNIN=false',
        'NEXT_PUBLIC_ALLOW_PASSWORD_LOGIN=true',
        'NEXT_PUBLIC_DB_PASSWORD=123',
      ].join('\n'),
    });

    const res = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });
    const leaks = res.diagnostics.filter((d) => d.rule === 'env/public-leak').map((d) => d.key);
    assert.deepEqual(leaks, ['NEXT_PUBLIC_DB_PASSWORD']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('git-guard and discovery ignore .diff/.patch files and .env symlink pointers', () => {
  const dir = makeTempDir();
  try {
    execFileSync('git', ['init', '-q'], { cwd: dir });
    execFileSync('git', ['config', 'user.email', 'test@example.com'], { cwd: dir });
    execFileSync('git', ['config', 'user.name', 'Test User'], { cwd: dir });

    writeFiles(dir, {
      'app_diff/.env.client.diff': '--- a/.env\n+++ b/.env\n',
      'app_diff/.env.vault.diff': '--- a/.env\n',
      '.env.patch': 'patch content\n',
      'apps/web/.env': '../../.env\n',
      '.env': 'SECRET=real\n',
    });

    execFileSync('git', ['add', 'app_diff/.env.client.diff', 'app_diff/.env.vault.diff', '.env.patch', '.env'], { cwd: dir });
    execFileSync('git', ['commit', '-q', '-m', 'init'], { cwd: dir });

    const rootRes = checkEnv({ cwd: dir, checks: { codeDrift: false } });
    const tracked = rootRes.diagnostics.filter((d) => d.rule === 'env/git-tracked').map((d) => d.file);
    assert.deepEqual(tracked, ['.env']);

    // Symlink pointer file in apps/web/.env should be ignored by discovery (no syntax-error)
    const webRes = checkEnv({ cwd: path.join(dir, 'apps/web'), checks: { gitGuard: false, codeDrift: false } });
    assert.deepEqual(webRes.filesChecked, []);
    assert.equal(webRes.diagnostics.some((d) => d.rule === 'env/syntax-error'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('secret-leak ignores single-label Docker Compose DB hostnames and code-drift ignores PaaS built-ins', () => {
  const dir = makeTempDir();
  try {
    writeFiles(dir, {
      '.env.example': 'DATABASE_URL=postgresql://postgres:typebot@typebot-db:5432/typebot\n',
      'src/server.ts': [
        'const port = process.env.PORT;',
        'const host = process.env.HOST;',
        'const render = process.env.RENDER_INTERNAL_HOSTNAME;',
        'const railway = process.env.RAILWAY_ENVIRONMENT;',
        'const fly = process.env.FLY_APP_NAME;',
      ].join('\n'),
    });

    const res = checkEnv({ cwd: dir, checks: { gitGuard: false } });
    assert.equal(res.diagnostics.some((d) => d.rule === 'env/live-secret'), false);
    assert.equal(res.diagnostics.some((d) => d.rule === 'env/phantom-var'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('code-drift skips commented-out lines and ignores SKIP_ENV_VALIDATION / PRIMARY_REGION', () => {
  const dir = makeTempDir();
  try {
    writeFiles(dir, {
      '.env.example': 'REAL_KEY=\n',
      'src/env.ts': [
        '// NEXT_PUBLIC_CLIENTVAR: process.env.NEXT_PUBLIC_CLIENTVAR,',
        ' * Example: process.env.DOC_ONLY_VAR',
        'const skip = !!process.env.SKIP_ENV_VALIDATION;',
        'const region = process.env.PRIMARY_REGION;',
        'const real = process.env.REAL_KEY;',
        'const missing = process.env.ACTUALLY_MISSING;',
      ].join('\n'),
    });

    const res = checkEnv({ cwd: dir, checks: { gitGuard: false } });
    const phantoms = res.diagnostics.filter((d) => d.rule === 'env/phantom-var').map((d) => d.key);
    assert.deepEqual(phantoms, ['ACTUALLY_MISSING']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('secret-leak ignores repeating blah placeholders matching provider key prefixes', () => {
  const dir = makeTempDir();
  try {
    writeFiles(dir, {
      '.env.example': 'RESEND_API_KEY="re_blAh_blaHBlaHblahBLAhBlAh"\n',
    });

    const res = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });
    assert.equal(res.diagnostics.some((d) => d.rule === 'env/live-secret'), false);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('secret-leak ignores Firebase web keys, all-zero dummy suffixes, and PEM placeholders', () => {
  const dir = makeTempDir();
  const fakeFirebaseKey = 'AIza' + 'SyDummyFirebaseWebKey12345678901234';
  const fakeTwilioDummy = 'SK' + '0'.repeat(32);
  const fakeGeminiKey = 'AIza' + 'SyRealGeminiServerKey12345678901234';
  try {
    writeFiles(dir, {
      '.env.example': [
        `VITE_APP_FIREBASE_CONFIG='{"apiKey":"${fakeFirebaseKey}"}'`,
        `TWILIO_API_KEY_SID=${fakeTwilioDummy}`,
        'PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----\\n<your-rsa-private-key-here>\\n-----END RSA PRIVATE KEY-----\\n"',
        `GEMINI_API_KEY=${fakeGeminiKey}`,
      ].join('\n'),
    });

    const res = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });
    const secrets = res.diagnostics.filter((d) => d.rule === 'env/live-secret').map((d) => d.key);
    assert.deepEqual(secrets, ['GEMINI_API_KEY']);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('ai-guard flags expanded AI ignore files missing .env exclusion', () => {
  const ignoreFiles = [
    '.windsurfignore',
    '.clineignore',
    '.rooignore',
    '.aiderignore',
    '.copilotignore',
  ];

  for (const ignoreFile of ignoreFiles) {
    const dir = makeTempDir();
    try {
      writeFiles(dir, {
        '.env': 'API_KEY=123\n',
        [ignoreFile]: 'node_modules/\n',
      });

      const res = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });
      assert.equal(
        res.diagnostics.some((d) => d.rule === 'env/ai-exposed' && d.file === ignoreFile),
        true,
        `expected env/ai-exposed for ${ignoreFile}`,
      );

      writeFiles(dir, { [ignoreFile]: 'node_modules/\n.env\n' });
      const clean = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });
      assert.equal(
        clean.diagnostics.some((d) => d.rule === 'env/ai-exposed' && d.file === ignoreFile),
        false,
        `expected no env/ai-exposed once .env excluded in ${ignoreFile}`,
      );
    } finally {
      fs.rmSync(dir, { recursive: true, force: true });
    }
  }
});

test('ai-guard detects hardcoded live secrets in MCP configs and ignores env templates', () => {
  const dir = makeTempDir();
  const fakeGhToken = 'ghp_' + 'AbCdEf1234567890GhIjKlMnOpQrStUvWxYz';
  const fakeOpenAiKey = 'sk-proj-' + 'Z9y8X7w6V5u4T3s2R1q0P9o8N7m6';
  const fakeAnthropicKey = 'sk-ant-api03-' + 'AaBbCcDdEeFfGgHhIiJjKkLlMmNnOo';

  try {
    // No .env file present: MCP scanning should still run
    writeFiles(dir, {
      '.mcp.json': JSON.stringify(
        {
          mcpServers: {
            github: {
              command: 'npx',
              args: ['-y', '@modelcontextprotocol/server-github'],
              env: {
                GITHUB_PERSONAL_ACCESS_TOKEN: fakeGhToken,
                SAFE_TOKEN: '${env:GITHUB_TOKEN}',
              },
            },
          },
        },
        null,
        2,
      ),
      '.cursor/mcp.json': JSON.stringify(
        {
          mcpServers: {
            openai: {
              url: 'https://mcp.example.com',
              headers: {
                Authorization: `Bearer ${fakeOpenAiKey}`,
                'X-Safe-Auth': 'Bearer ${env:OPENAI_API_KEY}',
              },
            },
          },
        },
        null,
        2,
      ),
      '.vscode/mcp.json': JSON.stringify(
        {
          servers: {
            anthropic: {
              env: {
                ANTHROPIC_API_KEY: fakeAnthropicKey,
                INPUT_TOKEN: '${input:anthropicKey}',
              },
            },
          },
        },
        null,
        2,
      ),
    });

    const res = checkEnv({ cwd: dir, checks: { gitGuard: false, codeDrift: false } });
    const mcpFindings = res.diagnostics.filter((d) => d.rule === 'env/mcp-secret');
    assert.equal(mcpFindings.length, 3);
    assert.deepEqual(
      mcpFindings.map((d) => d.file).sort(),
      ['.cursor/mcp.json', '.mcp.json', '.vscode/mcp.json'],
    );
    for (const d of mcpFindings) {
      assert.equal(d.severity, 'error');
      assert.equal(typeof d.line, 'number');
      assert.ok(d.line > 0);
    }

    const jsonOut = formatJson(res);
    const sarifOut = formatSarif(res);
    for (const secret of [fakeGhToken, fakeOpenAiKey, fakeAnthropicKey]) {
      assert.equal(jsonOut.includes(secret), false);
      assert.equal(sarifOut.includes(secret), false);
    }
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('initProject strips single-line and multiline secrets, respects force, and scaffolds config', () => {
  const dir = makeTempDir();
  const fakeSecret = 'sk-proj-' + 'SecretValue1234567890abcdef';
  const fakePemBody = 'MIIEowIBAAKCAQEA' + 'syntheticPemBodyLine';
  try {
    writeFiles(dir, {
      '.env': [
        `OPENAI_API_KEY=${fakeSecret}`,
        `PRIVATE_KEY="-----BEGIN RSA PRIVATE KEY-----`,
        fakePemBody,
        `-----END RSA PRIVATE KEY-----"`,
        'OPENAI_API_KEY=duplicate_should_dedupe',
      ].join('\n'),
    });

    const first = initProject({ cwd: dir, config: true });
    assert.deepEqual(first.created, ['.env.example', 'dotenv-guardrail.config.json']);
    assert.deepEqual(first.skipped, []);

    const exampleContent = fs.readFileSync(path.join(dir, '.env.example'), 'utf8');
    assert.equal(exampleContent.includes(fakeSecret), false);
    assert.equal(exampleContent.includes(fakePemBody), false);
    assert.equal(exampleContent.includes('OPENAI_API_KEY=\n'), true);
    assert.equal(exampleContent.includes('PRIVATE_KEY=\n'), true);
    assert.equal(exampleContent.match(/^OPENAI_API_KEY=/gm)?.length, 1);

    const cfg = JSON.parse(fs.readFileSync(path.join(dir, 'dotenv-guardrail.config.json'), 'utf8'));
    assert.equal(cfg.checks.aiGuard, true);

    // Without force, existing files are skipped
    const second = initProject({ cwd: dir, config: true });
    assert.deepEqual(second.created, []);
    assert.deepEqual(second.skipped, ['.env.example', 'dotenv-guardrail.config.json']);

    // With force, existing files are overwritten
    const third = initProject({ cwd: dir, config: true, force: true });
    assert.deepEqual(third.created, ['.env.example', 'dotenv-guardrail.config.json']);
    assert.deepEqual(third.skipped, []);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('CLI init subcommand creates .env.example and config and exits 0', () => {
  const dir = makeTempDir();
  const cliPath = path.resolve(process.cwd(), 'dist', 'cli.js');
  const fakeToken = 'ghp_' + 'FakeCliInitToken1234567890abcdef';
  try {
    writeFiles(dir, { '.env': `GITHUB_TOKEN=${fakeToken}\n` });

    const out = execFileSync(process.execPath, [cliPath, 'init', '--cwd', dir, '--config'], {
      encoding: 'utf8',
    });
    assert.match(out, /Created \.env\.example/);
    assert.match(out, /Created dotenv-guardrail\.config\.json/);

    const exampleContent = fs.readFileSync(path.join(dir, '.env.example'), 'utf8');
    assert.equal(exampleContent.includes(fakeToken), false);
    assert.equal(exampleContent.includes('GITHUB_TOKEN=\n'), true);
    assert.equal(fs.existsSync(path.join(dir, 'dotenv-guardrail.config.json')), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
