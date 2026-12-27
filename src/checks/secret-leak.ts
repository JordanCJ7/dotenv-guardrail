import { isRuleIgnored } from '../parser/env-parser.js';
import type { Diagnostic, ParsedEnvFile } from '../types.js';

export interface SecretMatch {
  provider: string;
  redacted: string;
}

interface SecretPattern {
  provider: string;
  regex: RegExp;
}

/**
 * High-signal, low-false-positive patterns for real credentials.
 */
const SECRET_PATTERNS: SecretPattern[] = [
  { provider: 'OpenAI API key', regex: /\bsk-(?:proj-|svcacct-|admin-)?[A-Za-z0-9_-]{20,}\b/ },
  { provider: 'Anthropic API key', regex: /\bsk-ant-(?:api03|admin01)-[A-Za-z0-9_-]{20,}\b/ },
  { provider: 'Google / Gemini API key', regex: /\bAIza[0-9A-Za-z_-]{35}\b/ },
  { provider: 'AWS Access Key ID', regex: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/ },
  { provider: 'GitHub Personal Access Token', regex: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b/ },
  { provider: 'GitHub Fine-Grained PAT', regex: /\bgithub_pat_[A-Za-z0-9_]{22,}\b/ },
  { provider: 'Stripe Secret / Restricted Key', regex: /\b(?:sk|rk)_live_[0-9A-Za-z]{20,}\b/ },
  { provider: 'Slack Token', regex: /\bxox[baprs]-[0-9A-Za-z-]{10,}\b/ },
  { provider: 'HuggingFace Token', regex: /\bhf_[A-Za-z0-9]{24,}\b/ },
  { provider: 'SendGrid API key', regex: /\bSG\.[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{16,}\b/ },
  { provider: 'Twilio API key', regex: /\bSK[0-9a-fA-F]{32}\b/ },
  { provider: 'Discord Bot Token', regex: /\b[MN][A-Za-z\d]{23}\.[\w-]{6}\.[\w-]{27}\b/ },
  { provider: 'npm Access Token', regex: /\bnpm_[A-Za-z0-9]{36}\b/ },
  { provider: 'PyPI API Token', regex: /\bpypi-[A-Za-z0-9_-]{32,}\b/ },
  { provider: 'Resend API key', regex: /\bre_[A-Za-z0-9_]{24,}\b/ },
  { provider: 'Private Key Block', regex: /-----BEGIN (?:RSA |EC |DSA |OPENSSH |PGP )?PRIVATE KEY-----/ },
];

const PLACEHOLDER_RE =
  /^(?:your[_-]?|my[_-]?|replace[_-]?|change[_-]?me|placeholder|example|dummy|fake|test[_-]?|sample|todo|tbd|xxx+|000+|1234|<[^>]+>|\$\{[^}]+\}|\{\{[^}]+\}\}|\[[^\]]+\])/i;

const PLACEHOLDER_SUBSTR_RE =
  /(?:your[_-]?(?:api[_-]?key|secret|token|password|key|url|host)|changeme|replace[_-]?me|insert[_-]?here|example\.com|placeholder|xxxxxxx|(?:blah){2,}|<your-[^>]+>|\*{3,})/i;

const DB_URL_RE =
  /\b(?:postgres(?:ql)?|mysql|mariadb|mongodb(?:\+srv)?|redis|rediss|amqp):\/\/([^:\s/@]+):([^@\s/]+)@([^:/\s?]+)/i;

const DB_LOCAL_HOST_RE =
  /^(?:localhost|127\.0\.0\.1|0\.0\.0\.0|::1|example\.com|your[-_]host|host|db|postgres|mysql|redis|mongo|\[[^\]]+\]|<[^>]+>)$/i;

const DB_TEMPLATE_TOKEN_RE = /[\[\]<>]|\$\{|\{\{|\*{2,}/;

const DB_DUMMY_PASSWORD_RE =
  /^(?:password|passwd|secret|changeme|postgres|mysql|admin|root|test|dev)$/i;

/**
 * Strictly redact a secret value so raw credentials are never emitted to
 * terminal output, JSON logs, or SARIF reports.
 */
export function redactSecret(value: string): string {
  const trimmed = value.trim();
  if (trimmed.length <= 8) return '********';
  const head = trimmed.slice(0, 4);
  const tail = trimmed.slice(-4);
  return `${head}...${tail}`;
}

/**
 * Determine if a value looks like an obvious template placeholder rather than a real secret.
 */
export function isPlaceholderValue(value: string): boolean {
  const v = value.trim();
  if (v === '') return true;
  if (PLACEHOLDER_RE.test(v)) return true;
  if (PLACEHOLDER_SUBSTR_RE.test(v)) return true;
  // Repeated single character (e.g. "aaaaaaaaaaaa") or long repeated dummy suffix (e.g. "SK0000000000...")
  if (/^(.)\1{5,}$/.test(v) || /(.)\1{9,}/.test(v)) return true;
  return false;
}

/**
 * Compute Shannon entropy (bits per character) for high-entropy secret heuristics.
 */
export function shannonEntropy(str: string): number {
  if (!str) return 0;
  const counts = new Map<string, number>();
  for (const ch of str) {
    counts.set(ch, (counts.get(ch) ?? 0) + 1);
  }
  let entropy = 0;
  const len = str.length;
  for (const count of counts.values()) {
    const p = count / len;
    entropy -= p * Math.log2(p);
  }
  return entropy;
}

function detectDatabaseUrlSecret(value: string): SecretMatch | null {
  const match = DB_URL_RE.exec(value);
  if (!match) return null;

  const pass = match[2] ?? '';
  const host = match[3] ?? '';

  if (DB_LOCAL_HOST_RE.test(host)) return null;
  // Single-label hostnames without a dot (e.g. "typebot-db", "postgres-dev") are
  // local / Docker Compose service names rather than live external databases.
  if (!host.includes('.') && !host.includes(':')) return null;
  if (pass.length < 6) return null;
  if (
    isPlaceholderValue(pass) ||
    DB_TEMPLATE_TOKEN_RE.test(pass) ||
    DB_DUMMY_PASSWORD_RE.test(pass)
  ) {
    return null;
  }

  return {
    provider: 'Database URL with embedded credentials',
    redacted: redactSecret(value),
  };
}

/**
 * Inspect a single value for known live-secret patterns (and optionally high-entropy
 * secrets on sensitive-sounding keys).
 */
export function detectLiveSecret(key: string, value: string): SecretMatch | null {
  const trimmed = value.trim();
  if (!trimmed || isPlaceholderValue(trimmed)) return null;

  for (const pattern of SECRET_PATTERNS) {
    if (pattern.regex.test(trimmed)) {
      // Firebase web API keys (AIza...) are intentionally public client identifiers
      if (pattern.provider === 'Google / Gemini API key' && /FIREBASE/i.test(key)) {
        return null;
      }
      return {
        provider: pattern.provider,
        redacted: redactSecret(trimmed),
      };
    }
  }

  const dbMatch = detectDatabaseUrlSecret(trimmed);
  if (dbMatch) return dbMatch;

  // JWT token detection on sensitive keys (e.g., Supabase service role, auth secrets)
  if (
    /^eyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}$/.test(trimmed) &&
    /(?:SECRET|SERVICE_ROLE|PRIVATE|ADMIN|TOKEN|KEY)/i.test(key)
  ) {
    return {
      provider: 'JWT credential',
      redacted: redactSecret(trimmed),
    };
  }

  // High-entropy fallback ONLY when the key name clearly indicates a secret
  // and the value is not a URL or file path.
  if (
    trimmed.length >= 28 &&
    !/\s/.test(trimmed) &&
    !/^https?:\/\//i.test(trimmed) &&
    !trimmed.includes('/') &&
    /(?:SECRET|PRIVATE_KEY|API_KEY|AUTH_TOKEN|ACCESS_TOKEN|PASSWORD|PASSWD|SIGNING_KEY|ENCRYPTION_KEY|CLIENT_SECRET)/i.test(
      key,
    )
  ) {
    const entropy = shannonEntropy(trimmed);
    const hasMixedClasses =
      /[a-z]/.test(trimmed) && /[A-Z]/.test(trimmed) && /[0-9]/.test(trimmed);
    if (entropy >= 4.2 && hasMixedClasses) {
      return {
        provider: 'High-entropy secret',
        redacted: redactSecret(trimmed),
      };
    }
  }

  return null;
}

/**
 * Scan example/template files (and any tracked env files) for live credentials.
 */
export function runSecretLeakCheck(filesToScan: ParsedEnvFile[]): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const file of filesToScan) {
    if (isRuleIgnored(file.fileIgnoredRules, 'env/live-secret')) continue;

    for (const entry of file.entries) {
      if (isRuleIgnored(entry.ignoredRules, 'env/live-secret')) continue;

      const match = detectLiveSecret(entry.key, entry.value);
      if (match) {
        diagnostics.push({
          rule: 'env/live-secret',
          severity: 'error',
          file: file.relativePath,
          line: entry.line,
          key: entry.key,
          redactedPreview: match.redacted,
          message: `Possible live ${match.provider} found in "${file.relativePath}" for key "${entry.key}" (${match.redacted}).`,
          hint: `Replace the value with an empty placeholder (${entry.key}=) and rotate the credential if it was committed.`,
        });
      }
    }
  }

  return diagnostics;
}
