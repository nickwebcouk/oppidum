# Contributing to Oppidum

Contributions are welcome from both humans and AIs working with humans — once a human has verified the issue and confirmed it is worth doing.

Please also read the [Code of Conduct](CODE_OF_CONDUCT.md). For security bugs, follow [SECURITY.md](SECURITY.md) and report privately — never open a public issue for a vulnerability.

## Where to ask or report

- **Questions, help and general ideas:** [GitHub Discussions](https://github.com/nickwebcouk/oppidum/discussions)
- **Confirmed bug or concrete feature request:** open an issue using the templates
- **Security vulnerability:** private reporting via [SECURITY.md](SECURITY.md)
- **Support expectations and docs:** [SUPPORT.md](SUPPORT.md)

## Before you start

- **Open or find an issue first.** Describe the problem or idea, steps to reproduce (for bugs), expected vs actual behaviour, and your environment (Oppidum version/commit from `/api/version`, deployment method, browser/device for UI issues).
- **Humans verify the issue.** A human should confirm the bug or approve the proposed change before implementation starts, and review AI-assisted work before it is merged.
- **For larger changes**, discuss the approach in the issue or a discussion before spending a lot of time on it.
- **Don't include secrets.** Never paste tokens, passwords, `.env` contents, `secret.key`, real family data or instance backups into issues, discussions or pull requests.

## Development setup

Requires **Node 24+**.

```bash
npm install
npm run build            # builds the PWA into apps/web/dist
OPPIDUM_DATA_DIR="$PWD/data" PORT=6774 npm run dev:server
# in another terminal, for hot-reloading UI on http://localhost:5173 (proxies /api):
npm run dev:web
```

Open `http://localhost:6774` and go to `/setup` to create a local household and admin account. The first-run setup only works until a household exists; use a disposable data directory for testing.

Before submitting a pull request, run:

```bash
npm run typecheck
npm test
```

The test suite uses Node's built-in test runner and covers the API, auth, sharing, display, demo and security behaviour. Add or update tests for behaviour changes.

## Pull requests

- **Keep them focused.** Link the issue, explain what changed and why, and avoid unrelated refactoring.
- **Include tests or typecheck results** (`npm run typecheck`, `npm test`).
- **Add screenshots** for UI changes (use synthetic data, not real household data).
- **Update docs** when behaviour, configuration or deployment changes.
- **Disclose AI assistance.** If an AI helped write the issue, code, tests or docs, say so and name the tool/model used. The human submitting the change remains responsible for verifying it.
- **Read the review feedback.** A maintainer may ask for changes or decline a change that doesn't fit the project's scope or style.

## Project layout

- `apps/server` — Fastify + SQLite API, auth/security, integrations, demo supervisor
- `apps/web` — React + Vite PWA, local IndexedDB mirror and outbox, plus the standalone Big Screen display app in `apps/server/display`
- `packages/shared` — shared Zod schemas and types
- `docs/` — deployment, calendar and display documentation
- `deploy/` — example Docker compose setup

## Licence

By contributing, you agree that your contributions are licensed under the project's licence, **AGPL-3.0-only** (see [LICENSE](LICENSE)).
