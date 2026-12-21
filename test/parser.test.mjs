import test from 'node:test';
import assert from 'node:assert/strict';
import { parseEnvContent } from '../dist/index.js';

test('parses standard, quoted, exported, and multiline values with accurate lines', () => {
  const raw = [
    '# Header comment',
    'SIMPLE=hello',
    'export EXPORTED_KEY="world\\nnext"',
    "SINGLE='literal\\nval'",
    'INLINE=value # trailing comment',
    'MULTILINE="line1',
    'line2"',
    'EMPTY=',
  ].join('\n');

  const parsed = parseEnvContent(raw, '.env');
  assert.equal(parsed.syntaxIssues.length, 0);
  assert.equal(parsed.entries.length, 6);

  assert.equal(parsed.byKey.get('SIMPLE')[0].value, 'hello');
  assert.equal(parsed.byKey.get('SIMPLE')[0].line, 2);

  assert.equal(parsed.byKey.get('EXPORTED_KEY')[0].hasExport, true);
  assert.equal(parsed.byKey.get('EXPORTED_KEY')[0].value, 'world\nnext');

  assert.equal(parsed.byKey.get('SINGLE')[0].value, 'literal\\nval');
  assert.equal(parsed.byKey.get('INLINE')[0].value, 'value');
  assert.equal(parsed.byKey.get('MULTILINE')[0].value, 'line1\nline2');
  assert.equal(parsed.byKey.get('MULTILINE')[0].line, 6);
  assert.equal(parsed.byKey.get('EMPTY')[0].value, '');
});

test('tracks duplicate keys and syntax issues', () => {
  const raw = [
    'FOO=1',
    'FOO=2',
    'BAD LINE WITHOUT EQUALS',
    'UNQUOTED_SPACE=hello world',
    'UNCLOSED="abc',
  ].join('\n');

  const parsed = parseEnvContent(raw, '.env');
  assert.equal(parsed.byKey.get('FOO').length, 2);
  assert.equal(parsed.byKey.get('FOO')[0].line, 1);
  assert.equal(parsed.byKey.get('FOO')[1].line, 2);
  assert.equal(parsed.syntaxIssues.length, 3);
});

test('supports inline, next-line, and file-level ignore directives', () => {
  const raw = [
    '# dotenv-guardrail-ignore-file unused-var',
    '# dotenv-guardrail-ignore public-leak',
    'NEXT_PUBLIC_SECRET=abc',
    'EMPTY_OK= # dotenv-guardrail-ignore empty-value',
  ].join('\n');

  const parsed = parseEnvContent(raw, '.env');
  assert.equal(parsed.fileIgnoredRules.has('env/unused-var'), true);
  assert.equal(parsed.byKey.get('NEXT_PUBLIC_SECRET')[0].ignoredRules.has('env/public-leak'), true);
  assert.equal(parsed.byKey.get('EMPTY_OK')[0].ignoredRules.has('env/empty-value'), true);
});

test('records commented-out uppercase env keys without treating prose comments as keys', () => {
  const raw = [
    '# OPTIONAL_KEY=',
    '# export OTHER_KEY=value',
    '# a=1',
    '# example: foo=bar',
    'REAL_KEY=123',
  ].join('\n');

  const parsed = parseEnvContent(raw, '.env.example');
  assert.deepEqual(Array.from(parsed.commentedKeys).sort(), ['OPTIONAL_KEY', 'OTHER_KEY']);
  assert.deepEqual(Array.from(parsed.byKey.keys()), ['REAL_KEY']);
});
