# Security Policy

Oppidum is a self-hosted family hub that can hold personal calendars, tasks, lists, photos and credentials for external services. If you find a security problem, please report it privately so it can be fixed before details are public.

## Reporting a vulnerability

**Please do not open a public GitHub issue, discussion or pull request for a security bug.** Public reports expose users before a fix is available.

Use GitHub's private vulnerability reporting:

1. Open the repository's **Security** tab: <https://github.com/nickwebcouk/oppidum/security>
2. Click **Report a vulnerability** and submit a GitHub Security Advisory draft.

That keeps the report private between you and the maintainer. GitHub does not provide direct messages, so if the **Report a vulnerability** button is not available, contact the maintainer through the contact link on <https://github.com/nickwebcouk> and ask for a private reporting channel — without including exploit details in a public issue.

Please include:

- the affected version or commit (`/api/version` reports the deployed commit);
- the deployment setup (Docker image, reverse proxy, whether demo mode is enabled);
- clear reproduction steps or a proof of concept;
- the impact you believe it has;
- any suggested fix or mitigation.

## What to expect

This is a volunteer-maintained hobby project, so the timelines below are best-effort targets rather than a contractual SLA.

| Stage | Target |
|---|---|
| Initial acknowledgement | within 3 working days |
| Triage and severity assessment | within 7 working days |
| Critical fix or mitigation | within 7 days of triage |
| High severity fix | within 30 days of triage |
| Medium severity fix | within 90 days of triage |
| Low severity / hardening | in a future release |

We will keep you updated if a fix takes longer, credit you in the advisory or release notes if you want, and coordinate disclosure. Please allow a reasonable period (normally up to 90 days, or until a fix is released) before publishing details.

There is **no bug bounty or paid reward** — this is a volunteer project. We also cannot guarantee confidentiality beyond the private GitHub advisory system and our own reasonable care.

## Supported versions

Only the **latest commit on `main`** and the **latest published container image** (`ghcr.io/nickwebcouk/oppidum:latest`) are supported with security fixes.

Older commits, forks and modified deployments may contain known issues and are not supported. If you run an older version, upgrade before reporting unless the issue is reproducible on the latest version.

## Scope

### In scope

- Authentication, session, device-token, API-key, passkey/TOTP and invite flows.
- Authorization bypasses or cross-member data exposure (tasks, events, lists, attachments, calendars, profiles, photos, displays and shares).
- Injection flaws (SQL, XSS, command/template injection), CSRF, open redirects and request smuggling in the Oppidum application.
- Server-side request forgery or unsafe outbound request handling in Oppidum's own integrations.
- Attachment upload/download handling, content-type or CSP bypasses, and stored XSS.
- Secrets handling, encryption-at-rest weaknesses, credential leakage in logs or API responses.
- Public share links, ICS feeds, display pairing/tokens and admin endpoints.
- The demo-mode restrictions (e.g. bypassing disabled features or escaping the reset sandbox).

### Out of scope

- **Third-party services and APIs** (Immich, CalDAV servers, Google Calendar, Microsoft 365, Open-Meteo, RSS feeds, GitHub, container registries). Report those to the relevant vendor.
- **Your infrastructure**: Docker/rootless Docker, reverse proxy configuration, TLS certificates, host firewall, OS packages and physical access.
- Pre-existing misconfiguration such as exposing port 6774 directly, missing HTTPS, weak admin passwords, permissive `/data/oppidum` permissions or a leaked `secret.key`/database backup.
- Denial of service through resource exhaustion, brute force against a deployment without its built-in rate limits, or tests that degrade a live service.
- Social engineering, phishing or attacks against other users' devices.
- Vulnerabilities in dependencies with no demonstrated impact on Oppidum (please report those upstream).
- Missing hardening headers that have no practical exploit, self-XSS, or reports generated solely by automated scanners without a reproducible impact.
- The public demo instance is reset regularly and contains no real user data; demo-only data quirks are low priority unless they allow access to the host or affect production code.

## Research guidelines

Good-faith security research is welcome. Please:

- test against **your own deployment** (or the demo instance) rather than other people's instances;
- avoid accessing, modifying or deleting data that is not yours;
- avoid denial-of-service, spam or automated high-volume scanning;
- give us reasonable time to fix the issue before disclosure.

We will not pursue action against researchers who follow this policy and act in good faith.

## Security architecture summary

Oppidum is a single self-hosted Node.js/Fastify server with a SQLite database, served behind your own HTTPS reverse proxy. There is no hosted multi-tenant service, and authorization is enforced in the application layer rather than database row-level security.

### Authentication

- **Households are invite-only.** First-run setup is only available until the household is created; afterwards members register with a one-time invite code. There is no open sign-up.
- **Members** sign in with email and password. Passwords are hashed with **Argon2id**; unknown-email login attempts perform a dummy hash to reduce timing-based account enumeration.
- **Multi-factor:** optional TOTP (RFC 6238, with replay protection) and recovery codes, plus passkey/WebAuthn sign-in and registration.
- **Device sessions** use random bearer tokens sent via `x-device-token` or `Authorization: Device <token>`. Tokens are stored as SHA-256 hashes, expire (default 90 days) and are revoked on sign-out, password change and security resets. Long-lived tokens are never accepted in URLs; `EventSource` uses short-lived one-time SSE tickets.
- **Admin console sessions** use an `HttpOnly`, `SameSite=Lax` (and `Secure` when `APP_URL` is HTTPS) cookie with a 12-hour lifetime. State-changing admin requests also require a matching CSRF cookie/header pair and same-origin `Origin`/`Sec-Fetch-Site` checks.
- **API keys** are `Authorization: Bearer` or `X-API-Key` tokens with user or admin scope. They are stored with scrypt, shown once, never accepted in URLs, revocable and bound to the owning member; admin keys stop working if the member is demoted or deactivated.
- **Big Screen displays** receive read-only tokens scoped to one display/profile and are revocable. Shared calendar feeds, guest links and display pairing use random secret tokens that can be revoked.
- Login, registration, passkey, TOTP and demo endpoints have stricter rate limits than the global baseline, with an in-memory limiter keyed by client and account.

### Access controls

- Roles are **admin** and **member**; children are profiles without login accounts.
- Tasks and events have `all` or `selected` visibility. Every read and write checks membership, owner and the visible-member list; admins can see everything. Attachment access, calendar feeds, guest RSVPs, search and sync all go through the same visibility checks.
- Ordinary API keys act with the member's non-admin visibility. Admin-scoped keys are only valid while the owner is an active admin.
- Profile responses strip sensitive fields (password hashes, TOTP secrets, emails and other members' exact location) unless the caller is allowed to see them.
- The Big Screen runs in a sandboxed iframe with an opaque origin, and its read-only API is token-scoped. Attachments are always served as downloads with `Content-Disposition: attachment`, `X-Content-Type-Options: nosniff` and a sandboxed CSP; only safe raster image types keep an image MIME type. Uploads are capped (20 MB by default).
- Demo mode disables uploads, external providers, RSS, pairing and admin changes, and periodically resets its data.

### Secret handling and data at rest

- A random 256-bit master key lives at `/data/oppidum/secret.key` (created with mode `0600`). It encrypts sensitive stored values with **AES-256-GCM**: CalDAV credentials, OAuth access/refresh tokens and client secrets, TOTP secrets, Immich API keys, VAPID private keys and interim display tokens.
- Passwords use Argon2id, API keys use scrypt, recovery codes use a keyed HMAC, and high-entropy session/device/share tokens are stored as SHA-256 hashes.
- External provider credentials and API keys are used server-side and are not sent to browsers or display clients. The Immich key stays on the server.
- `.env` contains no secrets by default (only configuration such as `APP_URL`), and should be mode `600`. Database files, uploads, backups and `secret.key` should be kept private to the service account (`/data/oppidum` mode `700`).
- Backups contain password hashes, encrypted secrets, API-key hashes and VAPID keys; treat them as sensitive and store them off shared storage. Keep `secret.key` separate from database backups where practical.
- Responses carry HSTS (when `APP_URL` is HTTPS), a restrictive CSP, `X-Frame-Options: DENY` (except sandboxed display assets), `nosniff`, `Referrer-Policy: no-referrer`, `Permissions-Policy` and COOP headers. Demo responses are `no-store` and noindexed.
- Outbound provider URLs are normalized to plain `http(s)` URLs without embedded credentials; outbound integrations are configured by admins and are outside the default trust boundary of an unconfigured instance.
