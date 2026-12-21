# Deploying Oppidum

## Layout

| Path | Purpose |
|---|---|
| `/opt/oppidum/` | compose project root (`docker-compose.yml`, `.env`) |
| `/data/oppidum/` | persistent data: `oppidum.sqlite` (+ WAL), `uploads/`, `backups/`, `photo-cache/` (re-fetchable Immich album thumbnails), `secret.key` |

Port **6774** on loopback (`127.0.0.1:6774:6774`). Put an HTTPS reverse proxy (Caddy, nginx, Traefik, etc.) in front of it and set `APP_URL` to the public HTTPS URL.

## First-time setup

Oppidum is deployed from a prebuilt image; building from source on the server is not required.

The included GitHub Actions workflow (`.github/workflows/docker-publish.yml`) runs typecheck and tests on every push to `main` and every `v*` tag, then builds `linux/amd64` + `linux/arm64` images and pushes them to:

```text
ghcr.io/nickwebcouk/oppidum
```

Tags: `latest` (default branch), branch name, `v*` tag / semver tags, and `sha-<short>` for every commit. Docs-only changes (`README.md`, `docs/**`, `deploy/**`, `.env.example`, etc.) are skipped via `paths-ignore` so they don't trigger a new image build. It uses the built-in `GITHUB_TOKEN`, so no extra secrets are needed; the workflow requests `packages: write`.

- If the repository is public, make the package public in the GitHub repo's package settings so the server can pull without logging in.
- If the package is private, run `docker login ghcr.io` on the server with a token that has `read:packages`.

```bash
sudo mkdir -p /opt/oppidum /data/oppidum
sudo chown 1000:1000 /data/oppidum
sudo install -d -o "$(id -u)" -g "$(id -g)" /opt/oppidum

cd /opt/oppidum
# grab the example compose file and env, or copy them from a source checkout
curl -fsSLO https://raw.githubusercontent.com/nickwebcouk/oppidum/main/deploy/docker-compose.yml
curl -fsSLO https://raw.githubusercontent.com/nickwebcouk/oppidum/main/.env.example
mv .env.example .env
chmod 600 .env
```

`docker-compose.yml` already defaults to the published image `ghcr.io/nickwebcouk/oppidum:latest` (the compose `image:` field is the source of truth):

```yaml
image: ghcr.io/nickwebcouk/oppidum:latest
```

Then edit `.env` with your public URL:

```dotenv
APP_URL=https://oppidum.example.com
```

`OPPIDUM_IMAGE` is **optional** — it is only an environment override for the compose `image:` field. You do not need to set it in `.env`; set it only if you want to override the compose image without editing the file:

```dotenv
# optional override
OPPIDUM_IMAGE=ghcr.io/nickwebcouk/oppidum:sha-<commit>
```

For reproducible deploys, pin a `sha-<commit>` (or version) tag instead of `latest` — either directly in `docker-compose.yml` or as an `OPPIDUM_IMAGE` override in `.env`.

```bash
cd /opt/oppidum
docker compose pull
docker compose up -d
```

The `/api/version` endpoint reports the deployed commit.

### Rootless Docker

Rootless Docker maps the container's `root` user to your host user, while the image's default `node` user (UID 1000) maps to an unprivileged subuid. That subuid cannot write a host directory owned by you, so startup fails with `EACCES: permission denied, mkdir '/data/uploads'`.

If you run Docker in rootless mode, add `user: "0:0"` to the `oppidum` service in `docker-compose.yml`. This is container root mapped into your own user namespace — not host root — and makes `/data/oppidum` writable:

```yaml
services:
  oppidum:
    image: ghcr.io/nickwebcouk/oppidum:latest
    user: "0:0"
```

Alternatively, keep the default `node` user and `chown` `/data/oppidum` to the host subuid mapped to container UID 1000 (visible with `docker compose run --rm --entrypoint id oppidum` plus `/etc/subuid`). The `user: "0:0"` line is simpler for rootless hosts.

### HTTPS reverse proxy

Minimal Caddy example (automatic HTTPS):

```caddyfile
oppidum.example.com {
  reverse_proxy 127.0.0.1:6774
}
```

Point DNS at the host and set `APP_URL=https://oppidum.example.com` in `.env` first. The first request should redirect to `/setup` until the household is created. Create the admin account there, then create an invite from **Admin → Members → Invites**; the invited person registers their own login (no open registration). Every member signs in with email + password on every device they install Oppidum on.

## Updating

```bash
cd /opt/oppidum
docker compose pull
docker compose up -d
```

For automatic updates, run those commands from a cron or systemd timer.

## Backups

- Automatic daily SQLite snapshot after 02:00 household time in `/data/oppidum/backups`, keeping the 14 newest files. Trigger immediately from **Admin → Household & backups → Back up now**.
- Uploaded photos/files are in `/data/oppidum/uploads`; it is not in the SQLite backup — include it in host backups. Immich album thumbnails in `/data/oppidum/photo-cache` are a disposable cache and are re-fetched from Immich when needed.
- Restore: stop the container, replace `/data/oppidum/oppidum.sqlite` with a backup, keep `/data/oppidum/secret.key` (needed to decrypt saved CalDAV credentials), and start.

## Forgot admin password

```bash
cd /opt/oppidum
# password via stdin (recommended; not shown in `ps` or shell history)
printf '%s' 'a-new-long-password' | docker compose exec -T oppidum node_modules/.bin/tsx apps/server/src/cli/admin-reset.ts admin@example.com
# or via env for this command only:
docker compose exec -e ADMIN_NEW_PASSWORD='a-new-long-password' oppidum node_modules/.bin/tsx apps/server/src/cli/admin-reset.ts admin@example.com
```

## Immich photo albums (Big Screen Photos widget)

Admin → Displays → Photo albums connects an Immich server URL + API key. Oppidum calls only these Immich endpoints:

- `GET /api/albums` and `GET /api/albums/:id` — requires **`album.read`**
- `POST /api/search/metadata` (filtered by `albumIds`) — requires **`asset.read`**. Immich v4 no longer returns album assets from `GET /api/albums/:id`, so Oppidum uses metadata search to list the photos in the selected album.
- `GET /api/assets/:id/thumbnail?size=preview` — requires **`asset.view`**

Create the key in Immich → Account settings → API keys with **`album.read`**, **`asset.read`** and **`asset.view`**. Do not substitute `asset.read` for `asset.view`: Immich treats viewing thumbnails as a separate permission (`asset.read` is for metadata, `asset.download` is for originals). `user.read` is not required by Oppidum. If the key lacks `asset.read`, the album list loads but listing photos fails with a permission error; if it lacks `asset.view`, thumbnails fail and the widget/cache reports an Immich permission error.

## Security notes

- **Headers:** the server sends HSTS (when `APP_URL` is https), CSP, `X-Frame-Options: DENY` (sandboxed display-asset responses override this to `SAMEORIGIN` so `/display` can frame them), `X-Content-Type-Options: nosniff`, `Referrer-Policy: no-referrer` and a restrictive `Permissions-Policy` on every response.
- **Reverse proxy:** compose binds the app to `127.0.0.1` and Fastify trusts only that loopback proxy hop (`trustProxy: '127.0.0.1'`); don't expose port 6774 directly.
- **Sessions:** app sign-outs call `POST /api/auth/logout` to revoke the device on the server; password changes revoke other devices/sessions. Admin console sessions last 12h.
- **API keys:** personal and admin keys are stored hashed, shown once, and revocable in Settings or Admin → Members (Devices & keys); they are never accepted in URLs. Deactivation/deletion, admin password resets and security resets revoke them, and admin keys die on demotion.
- **Attachments** are always downloaded with a safe content type and sandbox CSP; uploads are never rendered inline as active content on the app origin.
- **Data permissions:** `/data/oppidum` should be mode `700`, `secret.key` mode `600`. Tighten the database files too: `chmod 600 /data/oppidum/oppidum.sqlite*`.
- **Backups** contain password hashes, encrypted CalDAV/TOTP secrets, API-key hashes and VAPID keys — treat them as sensitive and keep them off shared storage.

## Logs and health

```bash
cd /opt/oppidum
docker compose ps
docker compose logs -f --tail=100 oppidum
curl -s http://127.0.0.1:6774/api/version
curl -s https://oppidum.example.com/api/version
```

## Environment variables

| Variable | Default | Notes |
|---|---|---|
| `APP_URL` | `http://localhost:6774` | Public base URL used in invite/register links, ICS feeds, share links, and WebAuthn RP ID/origin; must be `https://…` for Secure cookies, PWA push and passkeys |
| `PORT` | `6774` | Container listen port (compose binds to loopback only) |
| `OPPIDUM_DATA_DIR` | `./data` dev / `/data` container | SQLite, uploads, backups, secret key |
| `CALDAV_SYNC_INTERVAL_MS` | `60000` | CalDAV poll interval (minimum 15s) |
| `MAX_UPLOAD_BYTES` | `20971520` | Per-attachment cap (20 MB) |
| `LOG_LEVEL` | `warn` | Fastify logger level |
| `WEATHER_FORECAST_URL` | Open-Meteo forecast URL | Optional override for the weather provider (no API key needed) |
| `WEATHER_GEOCODE_URL` | Open-Meteo geocoding URL | Optional override for place lookup |
