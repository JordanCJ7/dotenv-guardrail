# Security Policy

## Supported Versions

Security fixes are applied to the latest published minor/major release on npm.

| Version | Supported |
| --- | --- |
| `0.2.x` (latest) | Yes |
| `< 0.2.0` | No |

## Reporting a Vulnerability

**Please do not report security vulnerabilities through public GitHub issues.**

Instead, use GitHub's private reporting channel:
- Open a private advisory at **https://github.com/JordanCJ7/dotenv-guardrail/security/advisories/new**

Please include:
- A clear description of the issue and its potential impact
- Steps to reproduce (using synthetic/dummy values—never real credentials)
- Affected version(s) and Node.js / OS environment

### What Counts as a Security Issue Here?

Examples include:
- Raw secret values leaking into stdout, stderr, JSON, GitHub Actions, or SARIF output instead of being redacted
- `--fix` writing secret values into `.env.example` or unintended files
- Command injection or path traversal when handling filenames, `.env` paths, or `git` invocations
- Bypassing `env/public-leak` or `env/git-tracked` checks in a way that silently misses exposed secrets

## Response Timeline

- **Acknowledgment:** Within 48 hours
- **Fix & Advisory:** Coordinated privately before publishing a patched release and public advisory
