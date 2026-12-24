import { isRuleIgnored } from '../parser/env-parser.js';
import type { Diagnostic, ParsedEnvFile, ResolvedConfig } from '../types.js';
import { detectLiveSecret, redactSecret } from './secret-leak.js';

/**
 * Key-name patterns that indicate a server-only secret which should NEVER be
 * exposed to browser/mobile client bundles.
 */
const SENSITIVE_KEY_PATTERNS: Array<{ label: string; regex: RegExp }> = [
  { label: 'secret', regex: /(?:^|_)SECRET(?:S)?(?:_|$)/i },
  { label: 'private key', regex: /(?:^|_)PRIVATE(?:_KEY)?(?:_|$)/i },
  { label: 'password', regex: /(?:^|_)(?:PASSWORD|PASSWD|PWD)(?:_|$)/i },
  { label: 'database connection string', regex: /(?:^|_)(?:DATABASE_URL|DB_URL|DB_PASS|DB_PASSWORD|MONGO_URI|MONGODB_URI|REDIS_URL|POSTGRES_URL)(?:_|$)/i },
  { label: 'service role key', regex: /(?:^|_)SERVICE_ROLE(?:_KEY)?(?:_|$)/i },
  { label: 'AI provider API key', regex: /(?:^|_)(?:OPENAI|ANTHROPIC|CLAUDE|GEMINI|GOOGLE_AI|MISTRAL|COHERE|GROQ|DEEPSEEK|PERPLEXITY|REPLICATE|HUGGINGFACE|HF)_(?:API_)?KEY(?:_|$)/i },
  { label: 'cloud credential', regex: /(?:^|_)(?:AWS_SECRET|AWS_ACCESS_KEY|GCP_PRIVATE|AZURE_CLIENT_SECRET|CLOUDFLARE_API_TOKEN|VERCEL_TOKEN|GITHUB_TOKEN|GH_TOKEN|NPM_TOKEN)(?:_|$)/i },
  { label: 'signing / encryption key', regex: /(?:^|_)(?:JWT_SECRET|AUTH_SECRET|SESSION_SECRET|SIGNING_KEY|ENCRYPTION_KEY|WEBHOOK_SECRET|HMAC_SECRET|NEXTAUTH_SECRET)(?:_|$)/i },
  { label: 'payment secret', regex: /(?:^|_)(?:STRIPE_SECRET|STRIPE_WEBHOOK|PAYPAL_SECRET|RAZORPAY_SECRET)(?:_|$)/i },
  { label: 'admin / master token', regex: /(?:^|_)(?:ADMIN_KEY|ADMIN_TOKEN|MASTER_KEY|ROOT_PASSWORD|API_SECRET|CLIENT_SECRET|ACCESS_TOKEN|REFRESH_TOKEN|BEARER_TOKEN)(?:_|$)/i },
];

/**
 * Smart allowlist of intentionally client-safe keys & value prefixes so
 * false positives stay near zero.
 */
const KNOWN_PUBLIC_SAFE_KEY_RE =
  /(?:PUBLISHABLE_KEY|PUBLIC_KEY|ANON_KEY|CLIENT_ID|APP_ID|PROJECT_ID|MEASUREMENT_ID|DSN|SITE_KEY|RECAPTCHA_SITE_KEY|TURNSTILE_SITE_KEY|GA_ID|GTM_ID|POSTHOG_KEY|POSTHOG_HOST|FIREBASE_API_KEY|MAPBOX_TOKEN|MAPBOX_ACCESS_TOKEN|ALGOLIA_SEARCH_KEY|CLERK_PUBLISHABLE_KEY|STRIPE_PUBLISHABLE_KEY)$/i;

const KNOWN_PUBLIC_SAFE_VALUE_RE =
  /^(?:pk_(?:live|test)_|phc_|https:\/\/[a-f0-9]+@[^/]*sentry\.io\/\d+)/i;

const FEATURE_FLAG_KEY_RE =
  /(?:^|_)(?:DISABLE|ENABLE|ALLOW|SHOW|HIDE|HAS|IS|USE)_|_(?:ENABLED|DISABLED|SIGNUP|SIGNIN|LOGIN|AUTH_MODE|FEATURE|FLAG)$/i;

const BOOLEAN_OR_EMPTY_VALUE_RE = /^(?:|true|false|0|1|yes|no|on|off)$/i;

function matchPublicPrefix(key: string, prefixes: string[]): string | null {
  for (const prefix of prefixes) {
    if (key.startsWith(prefix)) return prefix;
  }
  return null;
}

/**
 * Detect secrets accidentally exposed to frontend/mobile bundles via public
 * framework prefixes (`NEXT_PUBLIC_`, `VITE_`, `EXPO_PUBLIC_`, `PUBLIC_`, etc.).
 */
export function runPublicLeakCheck(
  files: ParsedEnvFile[],
  config: ResolvedConfig,
): Diagnostic[] {
  const diagnostics: Diagnostic[] = [];

  for (const file of files) {
    if (isRuleIgnored(file.fileIgnoredRules, 'env/public-leak')) continue;

    for (const entry of file.entries) {
      if (isRuleIgnored(entry.ignoredRules, 'env/public-leak')) continue;
      if (config.allowPublicKeys.has(entry.key)) continue;

      const prefix = matchPublicPrefix(entry.key, config.publicPrefixes);
      if (!prefix) continue;

      // Signal 1: Live-secret value under a public prefix (highest confidence —
      // catches even innocent names like NEXT_PUBLIC_API_KEY=sk-proj-...)
      const valueSecret =
        !KNOWN_PUBLIC_SAFE_VALUE_RE.test(entry.value)
          ? detectLiveSecret(entry.key, entry.value)
          : null;

      // Allow Firebase web API keys (AIza...) ONLY when key explicitly says FIREBASE
      const isFirebaseWebKey =
        valueSecret?.provider === 'Google / Gemini API key' &&
        /FIREBASE/i.test(entry.key);

      if (valueSecret && !isFirebaseWebKey) {
        const unprefixed = entry.key.slice(prefix.length);
        diagnostics.push({
          rule: 'env/public-leak',
          severity: 'error',
          file: file.relativePath,
          line: entry.line,
          key: entry.key,
          redactedPreview: valueSecret.redacted,
          message: `Client-exposed variable "${entry.key}" contains a live ${valueSecret.provider} (${valueSecret.redacted}). Variables with prefix "${prefix}" are bundled into public client code.`,
          hint: `Rename "${entry.key}" to "${unprefixed}" (server-only) and move calls to a backend route/Server Action.`,
        });
        continue;
      }

      // Signal 2: Sensitive key name under a public prefix
      if (KNOWN_PUBLIC_SAFE_KEY_RE.test(entry.key)) continue;
      if (KNOWN_PUBLIC_SAFE_VALUE_RE.test(entry.value)) continue;

      const remainder = entry.key.slice(prefix.length);
      if (
        FEATURE_FLAG_KEY_RE.test(remainder) &&
        BOOLEAN_OR_EMPTY_VALUE_RE.test(entry.value.trim())
      ) {
        continue;
      }

      const matchedPattern = SENSITIVE_KEY_PATTERNS.find((p) =>
        p.regex.test(remainder),
      );

      if (matchedPattern) {
        diagnostics.push({
          rule: 'env/public-leak',
          severity: 'error',
          file: file.relativePath,
          line: entry.line,
          key: entry.key,
          redactedPreview: entry.value ? redactSecret(entry.value) : undefined,
          message: `Sensitive ${matchedPattern.label} "${entry.key}" uses client-exposed prefix "${prefix}" — this will leak into the browser bundle.`,
          hint: `Rename to "${remainder}" (server-only), or if intentionally public, add "${entry.key}" to allowPublicKeys or append "# dotenv-guardrail-ignore public-leak".`,
        });
      }
    }
  }

  return diagnostics;
}
