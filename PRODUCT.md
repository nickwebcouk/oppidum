# Product

<!-- impeccable:product-schema 1 -->

## Platform

web

## Stack

TypeScript end-to-end: React + Vite PWA (`apps/web`), Fastify + Node + SQLite API
(`apps/server`), shared Zod/OpenAPI contract (`packages/shared`). Single Docker
container behind an HTTPS reverse proxy. Device-token API designed so native
iOS/Android clients can be added later against the same OpenAPI contract.

## Users

One household (single-family deployment), administered by a technical parent.
- **Adults** — register through an invite-only flow and sign in with their own email
  and password on any device; own, edit, assign and complete tasks, events and lists.
- **Children** — profiles without logins, created by an admin. Adults assign tasks
  and events to them and filter by them across Today, Tasks, Calendar and Lists.
- Admin(s) manage members, invites, devices, calendar connections, feeds, external
  sharing and backups; admins can see every event and task.

## Product Purpose

Oppidum is a self-hosted family hub replacing a todo/ticket app plus loose calendar
sync: **Today, Tasks, Calendar and Lists** in one calm, playful PWA that works fully
offline. Success means the family actually runs its week from it — today's plan,
the shared task board, the family calendar and the shopping list — without fighting
the interface or losing privacy control over a shared calendar.

## Positioning

A shared Radicale/CalDAV family calendar where **privacy is encoded in the event
notes**: a small `---` metadata block (`owner`, `visible`, `tags`) thins one shared
calendar into per-member views. Every UI control names what it does (no mystery
omni-box, no silently persistent filters), editing happens in place (drawer/sheet),
and invite-only registration gates new accounts: every adult signs in with their own email and password on any device.

## Operating Context

- Self-hosted on a single small server; data lives in `/data/oppidum`.
- Primary calendar provider: a shared Radicale collection (CalDAV two-way).
  CalDAV also covers Nextcloud, Fastmail and iCloud/Apple app-specific passwords.
  Optional Google Calendar and Microsoft 365 OAuth connectors are linking-optional
  add-ons configured in the admin console; the core calendar sync supports linked
  providers through narrow adapters.
- Native calendars can be subscribed to from Apple/Google/Outlook through
  admin-created secret ICS feeds scoped to (calendar × member view).
- Events without an `owner:` or `visible:` line are hidden; legacy events are
  handled by an admin import queue with per-event hide and "hide remaining"
  (locally remembered so they are never prompted again).
- Notifications: in-tree Web Push (VAPID) + in-app inbox.
- Terminology: member, child profile, admin, invite code, login, signed-in device, calendar, linked
  CalDAV calendar, feed, task, status, list, checklist, promote, share link.

## Capabilities and Constraints

**Tasks:** custom statuses seeded To do / In progress / Blocked / Done; list and
kanban views; multiple assignees; priority; labels; due dates/times; notes;
subtasks; comments; attachments/photos; simple recurrence; archive; optional
per-task visibility (default all adults, admin override); dated tasks overlay on
Oppidum's calendar. Per-task "Show in external calendar" exports a linked event
into a chosen linked CalDAV calendar (two-way for title/notes/dates/location/
visibility; task status/labels/priority stay local). Untick/task-delete removes
Oppidum-origin exported events; external-origin events deleted in Oppidum get a
tombstone (`SUMMARY: DELETED: …`, `deleted: YYYY-MM-DD` in the block).

**Lists:** reusable checklists (items, qty/note, check-off, clear checked, reset);
promote an item into a task.

**Calendar:** native calendars + multiple linked CalDAV collections; colours and
show/hide; agenda mobile default, month/week/day grids; tap-to-create and
natural-language quick add with visible parse preview; drag/resize; recurring
events with exceptions; reminders; RSVP (household + admin-gated unguessable share
link with ICS download and guest RSVP); tags filter.

**Metadata block (end of event DESCRIPTION, after a `---` line):**
`owner: <slug>`, `visible: <slug, slug | all>`, `tags: a, b`, system `deleted:`.
Included only if owner or visible is present. Admins see all; `visible: all` means
all adults; otherwise listed members; no visible means owner (+admins). Anyone who
can see an event can edit it. Children can be owner/tag but never viewers.

**Invites & auth:** first-run setup creates household + admin (email + password,
Argon2id); admin console manages members (adult/child), invites (code, link, QR;
expiry, max uses, revoke), signed-in devices/sessions (rename/revoke), CalDAV
connections, ICS feeds, external-sharing gate, backups. There is no open
registration: an invite code is required for an adult to register, choosing their
name, email and password. Every adult signs in with email + password on any
device; each sign-in creates a 256-bit device/session token stored client-side
and hashed server-side. Optional passkeys (WebAuthn) and TOTP authenticator 2FA
with recovery codes can be enabled per member in Settings; admins can reset them.
Children are profiles without logins.

**Offline:** full offline PWA — local IndexedDB mirror + outbox for tasks, lists,
calendar, comments, attachments; sync on reconnect; conflicts surfaced.

**Explicitly out of scope v1:** multi-household, general/in-process plugin system,
arbitrary uploaded server code, read-only ICS subscriptions, full two-way CalDAV server,
SMS/email OTP, email/SMTP, native apps, telemetry. Google/Microsoft calendar OAuth is
available only as optional connector configuration (no server plugin uploads).

## Brand Commitments

- Name: **Oppidum** (a small fortified town; the family's own little town).
- Direction: **Sunny kitchen** — warm, playful, graphic; citrus + teal + denim,
  retro kitchen-tile rhythm, chunky rounded type, friendly without being childish.
- Light + dark modes from day one (system-follow + manual override), plus six
  user-selectable colour themes (Sunny default, Coast, Harbour, Garden, Berry,
  Ember), each composed for light and dark and saved to the member's account.
- Voice: plain, specific, active. A control names exactly what it does; errors name
  the problem and the recovery; empty states invite an action.
- Binding UX rules: labelled omni-box with explicit create rows; visible filter
  chips scoped per view (in URL, never leaking across tabs); first-class calendar;
  in-place editing (desktop drawer / mobile full-height sheet, sticky actions);
  Invite-only registration and clear, self-service logins.

## Evidence on Hand

Greenfield. Synthetic demo data for design review must be labelled as such.
The deployment stack and a self-hosted Radicale calendar have been tested together.

## Product Principles

1. **Say what will happen.** No ambiguity in search vs create, filters, or sync.
2. **Shared by default, private on purpose.** Visibility is explicit and legible;
   admins can administer everything; nothing is silently hidden.
3. **Offline is normal.** Every core action works on a flaky phone connection.
4. **One calendar, many views.** Radicale remains the shared source of truth for
   linked events; Oppidum is the humane lens over it.
5. **Playful surface, rigorous plumbing.** Wit lives in the look and motion; the
   sync, auth and privacy rules are boring and tested.

## Accessibility & Inclusion

WCAG AA contrast, visible keyboard focus, 44px minimum touch targets,
`prefers-reduced-motion` respected, semantic landmarks/labels, installable PWA
with offline fallback. Self-hosted fonts with system fallbacks.
