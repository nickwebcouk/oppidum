# Oppidum

> Have you ever used Jira and thought, *"I could use this with my family"*?
>
> ...No? Me neither. But if you're the kind of person who has ever tried to convince their household that what the kitchen really needs is a sprint board — this is the healthy middle ground.

**Oppidum is a self-hosted family hub: Today, Tasks, Calendar and Lists in one warm, offline-first PWA.** It is also a genuinely tidy little IT ticket queue for the home lab. It is definitely not Jira, and that is the whole point.

Self-hosted · one Docker container · SQLite · installable PWA · invites, not sign-ups

> [!TIP]
> **Take it for a test drive:** try the live demo at **[demo.oppidum.uk](https://demo.oppidum.uk)** — no sign-up or password needed, with sample data that resets every 10 minutes. There's also a pre-paired Big Screen display to try at **[demo.oppidum.uk/display](https://demo.oppidum.uk/display)** — rearrange its boards, change text sizes and themes under Admin → Displays → Edit board (RSS widgets are disabled). Uploads, sharing, calendar feeds, display pairing and admin changes are disabled in the demo.

![Oppidum's Today page on a laptop, with events, tasks and lists for a made-up family](docs/images/today-desktop.png?v=3)

## 🤖 AI Disclosure

> [!NOTE]
> This project was pair-programmed with an AI. It provided the speed, confidence, and intricate knowledge of various web technologies; I provided the prompts, the debugging, and the panic when things didn't work or look right.

## Why?

I've had a centrally organised family iCal calendar for years — each device syncs to it, and it helps plan a busy life with family. To make it easy, everyone logs in to the same calendar with the same details, and we just add our name at the end if an entry is ambiguous (dentist appointment, doctor appointment, etc.). I also have my own tasks, but I wanted tasks to be assignable to me, as I have a habit of forgetting about things unless they're tagged for me — so I started looking at systems I could use. None fit the bill quite right.

I've been using AI to pair-program for a good few months and thought this might be the perfect time to try the new model of "If you can't find it, build it". So I did. And I think it's pretty good, so I figured why not share it?

Building software for yourself isn't the same as building it for others — so I stripped it back to basics, removed my own way of working to make it generic, then added a way to make it your own.

Some features I'm proud of (all detailed below) include not changing the way you work — it fits around you; you don't have to conform to it.

If you want to start fresh, use the built-in calendar. It even provides read-only iCal links so you can keep a calendar on your phone for a quick glance. Adding and editing is all done via the PWA.

If you already have a calendar set up, just attach it. If it's iCal (or CalDAV), Oppidum will read all the entries, then ask whether to import them into Oppidum (all at once, one at a time, or reject them in bulk so you don't have 400 items looming over you forever). Importing simply adds an Oppidum metadata block to the end of each entry on the original calendar (again, explained further down).

There's support for Google Calendar and Microsoft calendars too, though I haven't had a chance to fully test these routes yet as they require more in-depth integration.

You can add kids so they can be assigned tasks. As it stands, they don't have accounts, so adults still need to mark their tasks as done.

The API is phenomenal. Want to use some or all of this data elsewhere? Fire away! Every action has an endpoint, and you can get all the data you need for custom Home Assistant integrations. API keys can be set per user or for the whole family.

And finally, for those who always wanted one of those expensive digital family calendars — this has it built in! You choose the boards, the widgets, the sizes. Want just the clock, weather and tasks? Fine. Want a full-page calendar? No worries! Want to cycle through images from an Immich album? Oppidum has got your back. Want all three? Big Screen even lets you configure multiple boards and cycle through them automatically.

There's more to explore, including custom themes and automatic day/night mode for the display — just go have a look!

Deploy with Docker (it's two files), or build from source on any always-on computer (a Raspberry Pi Zero 2 W will handle this with ease — and if you hook it up to a display, you also have the family calendar running!).

If you use this, please let me know if it's helpful, ask questions in [GitHub Discussions](https://github.com/nickwebcouk/oppidum/discussions), and raise confirmed bugs or feature requests on [GitHub Issues](https://github.com/nickwebcouk/oppidum/issues). There's no tracking or analytics — I have no idea if it's 0 or 1,000 people using it — so feedback really helps me develop!

Please report security vulnerabilities privately as described in [SECURITY.md](SECURITY.md) — never in a public issue.

## 🚀 Quick Setup via docker compose

Copy `deploy/docker-compose.yml` and `.env.example` (save it as `.env`) from this repo:

`docker-compose.yml`:

```yaml
services:
  oppidum:
    image: ghcr.io/nickwebcouk/oppidum:latest
    container_name: oppidum
    restart: unless-stopped
    # Rootless Docker: uncomment to run as UID/GID 0 inside the container so /data/oppidum is writable. This is container root mapped into your user namespace, not host root.
    # user: "0:0"
    env_file:
      - .env
    ports:
      - "127.0.0.1:6774:6774"
    volumes:
      - /data/oppidum:/data
    security_opt:
      - no-new-privileges:true
    cap_drop:
      - ALL
    pids_limit: 256
```

`.env`:

```dotenv
APP_URL=https://oppidum.example.com
CALDAV_SYNC_INTERVAL_MS=60000
LOG_LEVEL=warn
```

Edit the defaults: use `127.0.0.1:6774:6774` for local machine access only or `0.0.0.0:6774:6774` for network-wide access. Also set `APP_URL` in `.env` to your instance URL.

> Running rootless Docker? Uncomment `user: "0:0"` in `docker-compose.yml` so the container can write to `/data/oppidum` — this maps container root (UID/GID 0) into your user namespace, not host root.

Then run `docker compose up -d`, head to `http://<IP>:6774`, and follow the instructions.

> [!WARNING]
> Prior to a live deployment, please consider this local-network only with suitable firewall rules in place, or if external access is required, use [Tailscale Services](https://tailscale.com/kb/1552/tailscale-services).

---

## Tickets, but make it "put the bins out"

Your family does not need story points. They need to know it's their turn to put the bins out, that swimming club is at five, and that the Christmas shopping list now has sellotape on it.

Oppidum gives that ordinary chaos a place to live:

- **Today** — a warm little dashboard: weather, today's events, tasks due or overdue grouped by person, a peek at the lists, and the next seven days.
- **Tasks** — a shared board with real statuses (*To do*, *In progress*, *Blocked*, *Done*), categories/work streams, labels, assignees (including child profiles), priorities, due dates, notes, subtasks, comments, photo attachments and simple recurrence. Add your own statuses and you can shape it into whatever your household calls work.
- **Calendar** — native calendars plus two-way CalDAV (Radicale, Nextcloud, Fastmail, iCloud) and optional Google Calendar / Microsoft 365. One shared calendar can show each adult only the events meant for them.
- **Lists** — reusable checklists with quantities, notes, categories and a **promote to task** button for when "buy batteries" turns into a proper job.
- **Big Screen** — an optional TV board with a clock, up next, month calendar, tasks, lists, weather, an Immich photo album slideshow and RSS/Atom news feeds.

Everyone signs in on their own device with email and password (passkeys and authenticator 2FA are optional extras). Kids are profiles, not accounts. And if the Wi-Fi drops, the app keeps working and syncs later.

---

## The family board that thinks it's a helpdesk

Some of us run a homelab, a small IT pile, or just the Wi-Fi for a household of five. The same task board already has everything a ticket queue needs:

![The task board with custom statuses and labels](docs/images/tasks-board.png?v=3)

![A task open in the detail drawer: status, priority, category, assignees, due date and labels](docs/images/task-detail.png?v=3)

- **Statuses** — *To do → In progress → Blocked → Done*, or rename and add your own.
- **Categories / work streams** — *Kitchen*, *DIY*, *Homelab*, *Devices*, *School*; shared across tasks and lists.
- **Labels** — *urgent*, *weekend*, *school*, whatever helps you filter.
- **Comments and attachments** — add what you tried and a screenshot of the error message, so future-you has context.
- **Priority, due dates, reminders, subtasks, recurring tasks** — for the *"fix before the weekend"* kind of job.
- **Assignees** — multiple people per task, including the kids.
- **Per-task visibility** — keep a task between selected people; admins can see everything.
- **API keys and a sync API** — personal *user* keys or household-wide *admin* keys (`Authorization: Bearer opp_…`), plus `GET /api/sync/pull?since=0` and `POST /api/sync/push` for scripts and integrations.

So yes, you can run it as the household's IT helpdesk — *"the printer is offline again"* goes in **Blocked**, labelled *urgent*, with a photo of the blinking light. It is not an ITSM suite: no SLA timers, no email-to-ticket, no multi-tenant workspaces. But it is a ticket queue your family will actually open.

---

## "Can we just use Jira for this?"

A fair question. Here is the honest comparison for a *household*:

| | Jira (or friends) | Oppidum |
|---|---|---|
| Where it runs | Someone else's cloud, priced per user | Your box, one Docker container, SQLite file |
| Who gets an account | Everyone, with all the per-seat ceremony | Adults get their own login by invite; children are profiles without logins |
| What a ticket looks like | Fields, workflows, boards, dashboards | "Put the bins out", due Sunday, assigned to Theo |
| Calendar | Another app | Built in, with per-person privacy |
| Kitchen TV | No | Big Screen board, optional and built in |
| Offline | Mostly not | Full local mirror + outbox; edit on the train, sync later |
| What the family says | "Why do I have to log into *this*?" | "Oh, it's just there." |
| Cost | Per seat, per month | No per-seat bill; runs on your own hardware |

*Jira is a trademark of Atlassian; Oppidum isn't affiliated with them, just mildly teasing them.*

---

## The calendar trick: one shared calendar, many views

This is the part homelabbers tend to like. You keep your existing Radicale (or Nextcloud, Fastmail, iCloud) shared calendar. Oppidum syncs with it two-way and writes a small metadata block at the end of the event notes:

```text
Bring the packed lunch.

---
owner: john
visible: john, deborah
tags: school, medical
```

- `owner` — one member; `visible` — specific people or `all`; `tags` — free-form filters.
- Only events with an `owner:` or `visible:` line show up. Everything else stays hidden, so joining a shared family calendar is safe.
- Admins can bring in legacy events one by one through an **Import queue**, and deletions leave tombstones instead of clobbering events created outside Oppidum.

Spring clean your calendar clutter: **one shared family calendar, viewed through a humane lens.**

You can also publish secret read-only ICS links scoped to one member's view for Apple Calendar, Google or Outlook, share individual events with guests (off by default, admin-gated), and send RSVPs from inside Oppidum.

![The family calendar in month view, colour-coded by calendar](docs/images/calendar-month.png?v=3)

---

## Lists, and the kitchen TV

**Lists** are shared checklists with quantities, notes and optional categories — one shopping list can split *Christmas dinner* from *Normal shopping* without losing its mind, and any item can be promoted into a task that carries its category with it.

![The Lists page with grouped shopping items](docs/images/lists.png?v=3)

**Big Screen** is a built-in TV dashboard. Pair a TV, tablet, kiosk browser or Raspberry Pi from **Admin → Displays** and pick from clock, up next, month calendar, tasks, lists, weather, an Immich photo album slideshow and RSS/Atom news feeds. Displays can be renamed and given a slug so another screen can join the same board set from `/display/<slug>` (display links always start with `/display/`). Drag widgets onto a 12×8 landscape or 8×12 portrait grid, name up to 12 boards per display, rotate them on a schedule, customise colours, per-board text size (60–140%, default 100% with roomy TV-first typography) and scrolling long-text titles (with a per-board switch), and turn on automatic day/night themes that follow sunrise and sunset for your location. See [docs/DISPLAY.md](docs/DISPLAY.md) for the full board-building guide.

The GIF below shows two of the three boards on the demo display: the Family board for 5 seconds, then the Photos board for 5 seconds (with the bundled demo album and one pelican on a bike).

![Oppidum Big Screen switching between the Family board and the Photos board every 5 seconds](docs/images/bigscreen-boards.gif)

The display gets a read-only token scoped to one view (household, or one adult). The Immich key stays on the server, the display runs in a sandboxed iframe, and revoking the display in admin stops it immediately.

To use the Photos widget, connect your Immich server under **Admin → Displays → External Providers → Immich**. You'll need an Immich album with photos added to it first — the widget slideshow cycles through the chosen album. Create the API key in Immich with `album.read`, `asset.read` and `asset.view` — Immich v4 lists album photos through metadata search (`asset.read`) and requires `asset.view` as an extra permission for thumbnails. See [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md#immich-photo-albums-big-screen-photos-widget) for the endpoint-by-endpoint details.

---

## On your phone

The whole thing is an installable PWA. On mobile the day is one scroll, and the bottom bar gets you to Tasks, Calendar and Lists with a thumb.

![Oppidum Today on a phone](docs/images/today-mobile.png?v=3)

A few details that make daily use nice:

- **Search or create…** is a labelled box that tells you exactly what it will do. Nothing gets created unless you pick an action. `⌘K` / `Ctrl K` jumps there.
- Filters live in the URL and appear as removable chips, so they never leak between Today, Tasks and Calendar.
- Six colour themes (Sunny, Coast, Harbour, Garden, Berry, Ember), each with light and dark palettes, plus per-device light/dark/system.
- Web Push and an in-app inbox for reminders, assignments, comments and RSVPs.
- Warmer mornings: an optional weather line on Today from Open-Meteo (free, no API key, household location with per-member override).

---

## Run it

### Kick the tyres locally

Needs **Node 24+**.

```bash
npm install
npm run build            # builds the PWA into apps/web/dist
OPPIDUM_DATA_DIR="$PWD/data" PORT=6774 npm run dev:server
# in another terminal, for hot-reloading UI on http://localhost:5173 (proxies /api):
npm run dev:web
```

Open `http://localhost:6774` and head to `/setup` to create your household and admin account.

### Put it on a server

One Docker container. Everything persistent lives under `/data/oppidum` (SQLite database, uploads, backups, generated `secret.key`). The app listens on `127.0.0.1:6774`; front it with any HTTPS reverse proxy (Caddy, nginx, Traefik, etc.) and set `APP_URL`.

```bash
# example compose file (pulls the prebuilt GHCR image)
deploy/docker-compose.yml
```

Full deployment notes: [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md).

### First five minutes

1. **Admin → Members** — add adults and child profiles.
2. **Admin → Members → Invites** — create a link or QR code for the other adult(s); they pick their own email and password.
3. **Admin → Calendars** — create a calendar, connect CalDAV (or Google/Microsoft with your own OAuth app), make one default.
4. **Admin → Displays** — pair a spare screen and build its board.
5. Optional: **Admin → Household** — set a weather location and download a backup.
6. Optional for API developers: create an API key in **Settings → API keys**, then switch on interactive Swagger docs under **Admin → API & docs** (served at `/api/docs`; turns off automatically if the last active key is revoked).

---

## What it's built from

- **Front end:** React + Vite + TypeScript PWA, local IndexedDB mirror + coalescing outbox, installable with offline fallback.
- **Back end:** Fastify + TypeScript + SQLite using Node's built-in `node:sqlite`. Single process, single container.
- **Shared contract:** Zod schemas in `packages/shared`; `/api/version` reports the deployed commit.
- **Security:** Argon2id passwords, invite-only registration, optional passkeys (WebAuthn) and TOTP 2FA with recovery codes, per-device session revocation, scrypt-hashed personal/admin API keys, AES-256-GCM encrypted calendar credentials and secrets.
- **No telemetry, no analytics, no third-party front-end scripts.** Outbound calls only happen for things you switch on: linked calendars, weather lookups and Web Push delivery.
- **Backups:** automatic daily SQLite snapshot after 02:00 household time, 14 kept, downloadable from **Admin → Household & backups** (include the uploads folder in your host backups too).

---

## Known limits

- One household per install; no multi-household switching.
- Google Calendar / Microsoft 365 are optional connectors and need your own free OAuth app registration — there's no shared Oppidum client. CalDAV covers Radicale, Nextcloud, Fastmail and iCloud.
- Native calendars publish read-only ICS feeds (plus an optional combined **All calendars** feed for native + linked calendars); Oppidum isn't a full two-way CalDAV server.
- Recurring-event per-instance overrides from external clients render through the series and aren't individually editable yet; visibility and tags are series-level.
- Big Screen is built in: displays are read-only sandboxed clients of the current board, and Oppidum never loads arbitrary server code.
- An Amazon Echo Show isn't a general kiosk browser — use a TV browser, kiosk device, tablet or Raspberry Pi for `/display`.
- Reminders fire while the server is running; Web Push needs HTTPS, and on iOS 16.4+ an installed Home Screen app.
- Photos widget supports Immich only so far; Google Photos / iCloud Photos aren't implemented.
- RSS feed widgets fetch public RSS/Atom URLs server-side; feeds requiring a login or cookies aren't supported.
- No native mobile apps yet (the API is ready for them), and no email/SMTP notifications.

---

## Contributing

Contributions are welcome from both humans and AIs working with humans — once a human has verified the issue and confirmed it is worth doing.

- **Ask questions in [Discussions](https://github.com/nickwebcouk/oppidum/discussions)**, and open an issue for a confirmed bug or concrete feature request. Describe the problem, steps to reproduce, expected vs actual behaviour, and your environment.
- **Humans verify the issue.** A human should confirm the bug or approve the proposed change before implementation starts, and review AI-assisted work before it is merged.
- **Disclose AI assistance.** If an AI helped write the issue, code, tests or docs, say so and name the tool/model used. The human submitting the change remains responsible for verifying it.
- **Keep pull requests focused.** Link the issue, explain what changed and why, include tests or typecheck results (`npm run typecheck`, `npm test`), and add screenshots for UI changes. Please don't include secrets, real family data or instance backups.

See [CONTRIBUTING.md](CONTRIBUTING.md) for the full guide, [SUPPORT.md](SUPPORT.md) for where to get help, [SECURITY.md](SECURITY.md) for private vulnerability reporting, and [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) for community expectations.

---

## Disclaimer

Oppidum is provided **“as is”**, without warranty of any kind, express or implied, including merchantability, fitness for a particular purpose and non-infringement. The full warranty disclaimer and limitation of liability are in the [AGPL-3.0 licence](LICENSE) (sections 15–16). In plain English:

- **This is a self-hosted hobby project**, maintained on a best-effort basis. There is no guarantee of availability, data integrity or fitness for a particular purpose, and no SLA.
- **You are responsible for your deployment** — HTTPS, firewall, access control, updates, backups, and protecting `/data/oppidum` (database, uploads, `secret.key` and backups). Test that you can restore your backups.
- **Data loss can happen.** Keep independent backups of anything you cannot afford to lose, and don't make Oppidum the only copy of important records.
- **Third-party services are outside our control** — CalDAV servers, Google Calendar, Microsoft 365, Immich, weather lookups, RSS feeds and your reverse proxy may change, fail or have their own security issues.
- **Use at your own risk.** To the fullest extent permitted by law, the maintainers are not liable for any loss or damage arising from the software or your use of it — including lost data, downtime, security incidents or missed reminders.
- **Don't use the public demo for real data** — it is public and resets periodically. Don't expose an unconfigured instance to the internet.

---

## Licence

Oppidum is licensed under the **GNU Affero General Public License v3.0 only** (`AGPL-3.0-only`) — see [LICENSE](LICENSE) for the full text. Third-party components and their copyright/licence notices are listed in [THIRD_PARTY_NOTICES.md](THIRD_PARTY_NOTICES.md).

## More reading

- [Household user manual](apps/web/public/manual.html) — plain-language guide to every tab, Big Screen and setting (also at [oppidum.uk/manual.html](https://oppidum.uk/manual.html) and `/manual.html` on your instance)
- [API reference](https://oppidum.uk/api/) — read-only Swagger docs covering expected requests and example success/error replies
- [SECURITY.md](SECURITY.md) — vulnerability disclosure policy and security architecture summary
- [CONTRIBUTING.md](CONTRIBUTING.md) — development setup, PR expectations and AI disclosure
- [SUPPORT.md](SUPPORT.md) — where to get help and what is supported
- [CODE_OF_CONDUCT.md](CODE_OF_CONDUCT.md) — community expectations
- [docs/DEPLOYMENT.md](docs/DEPLOYMENT.md) — deployment, HTTPS reverse proxy, backups
- [docs/DISPLAY.md](docs/DISPLAY.md) — pairing a display and building your own Big Screen boards
- [docs/CALENDAR.md](docs/CALENDAR.md) — the Radicale/CalDAV calendar contract
- [DESIGN.md](DESIGN.md) · [PRODUCT.md](PRODUCT.md) — the thinking behind the sunny kitchen

*Screenshots show synthetic demo data ("The Harringtons") from a local test instance.*
