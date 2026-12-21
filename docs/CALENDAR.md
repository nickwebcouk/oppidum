# Calendar contract

Oppidum's calendar privacy model lets **one shared Radicale/CalDAV calendar** serve
different views to different family members, while remaining readable in any normal
calendar app.

## The metadata block

Place at the **very end of the event's notes/description**, after a line that contains
only three hyphens (`---`). One `key: value` per line:

```text
Packed lunch needed.

---
🏛️ Added by Oppidum at https://oppidum.example.com
Please don't edit or remove these lines — change owner, visibility or tags in Oppidum.
owner: sam
visible: alex, jordan
tags: school, trip
Open in Oppidum: https://oppidum.example.com/calendar?event=01example
```

- The `---` line is followed by a banner, a one-line note for humans editing in Apple
  Calendar/Radicale, the machine keys, and an optional **Open in Oppidum** deep link.
  The link is generated from the public `APP_URL` and the event id; it works for a
  member who is signed in to Oppidum and may see the event (otherwise they get the sign-in
  screen or “Event not found”). Tombstones omit the link. Legacy key-only blocks without
  the banner are still accepted and are rewritten with the banner on the next Oppidum save.
- Keys and values are case-insensitive when read; Oppidum writes them lowercased/clean.
- Only the **last** `---` delimiter counts. A trailing section is recognised when it is
  either Oppidum's footer banner (“Added by Oppidum…”) or only legacy `key: value` lines;
  random prose after a `---` in notes is left alone.
- The block and banner are stripped from the notes displayed in Oppidum and in guest share links.
- Unknown keys are preserved when Oppidum rewrites the block (e.g. keys written by
  other tools).

### Keys

| Key | Meaning |
|---|---|
| `owner` | One member **slug** (lowercase first name by default; editable in Admin → Members). The person the event belongs to. Children can be owners. |
| `visible` | Comma-separated member **slugs**, or `all`. Omit for owner-only. Only adult members can be viewers. |
| `tags` | Comma-separated free-form tags for the calendar tag filter. Tags grant no access. |
| `deleted` | System key written on tombstones: `deleted: YYYY-MM-DD`. |

### Visibility rules

- An event is **included** when it has a non-empty `owner:` or `visible:` and no `deleted:`.
- **Admins** see every event.
- `visible: all` → all active adult members.
- `visible: a, b` → those members (plus the owner).
- `owner:` only → the owner (+ admins).
- `visible:` only → the listed members (+ admins).
- **Editing:** anyone who can see an event can edit it. An event owner is not the sole editor.
- **Children:** can be the owner of an event even though they have no login/viewing account; they show up in the Member filter.

### How Oppidum manages the block

- Editing an event in Oppidum rewrites the block canonically at the end of the notes in
  the linked calendar. Original notes body is preserved.
- Editing `owner:` / `visible:` / `tags:` directly in Apple Calendar, Radicale's web UI
  or another CalDAV client is picked up on the next sync scan; Oppidum re-reads the
  block and updates the event's visibility/tags.
- Native Oppidum calendars use the same owner/visible/tags semantics internally (no
  external notes block needed).

## Legacy events (no block)

Events without `owner:` or `visible:` are **hidden** from regular members and admins'
calendar view. They are discovered by the sync scan and stored server-side in a pending
list.

- **Admin → Import queue** lists them (title/date/calendar), with a **Show description**
  dropdown for events that have notes, and lets an admin assign owner/visible/tags to
  bring an event in. Oppidum writes the block into the external calendar via `PUT`
  with `If-Match`.
- **Hide** or **Hide remaining** stores a local record in `hidden_events`; those events
  are never suggested again. If a hidden event is later given a block by another client,
  it appears as normal.
- If hidden or pending events are deleted externally, their local records are pruned.

## Deleting events (provenance rule)

| Where the event was created | What deleting it in Oppidum does |
|---|---|
| **In Oppidum** (native event, or event exported from a task) | Deletes the event from the external calendar (and locally). Unticking “Show in external calendar” or deleting the task does the same for exported events. |
| **Outside Oppidum** (discovered from Radicale / Apple Calendar / etc.) | Rewrites a tombstone in place: `SUMMARY: DELETED: <original title>`, notes body kept, metadata block replaced with `tags` + `deleted: YYYY-MM-DD` (owner and visible removed). The event is hidden in Oppidum and never re-suggested. External apps show the `DELETED:` entry. |
| Event deleted in an external client | On the next scan the Oppidum copy disappears. If it was exported from a task, the task's export toggle turns off and the task's people get a notification; the task stays. |

## Editing conflicts

Oppidum sends `If-Match` with the event's ETag. If the external calendar changed since
the last scan, the server receives `412/409`, fetches the newer remote version, loads it
locally (applying it to any linked task), and reports a conflict so the UI explains that
the newer external version was loaded. For an offline edit, this happens when the queued
operation is flushed on reconnect.

## Recurrence

- Supported in the editor: daily, weekly (by weekday), monthly, yearly; interval; end
  date or never; tasks use the same simple editor and spawn the next task on completion.
- Existing `RRULE`s (including complex ones from external clients) are displayed using
  `rrule`; editing recurrence in Oppidum rewrites the rule for the series.
- `EXDATE` exclusions are preserved from external events and used when expanding
  occurrences.
- Series visibility and tags live on the master event; per-instance overrides
  (`RECURRENCE-ID`) from external clients are not yet edited individually in v1.

## Task export

“Show in external calendar” is enabled per task once it has a due date.

- Creates/updates a linked event in the chosen linked CalDAV calendar with UID
  `oppidum-task-<taskId>@oppidum` and file name `oppidum-task-<taskId>.ics`.
- The event carries the same `owner`/`visible` semantics as the task; task label names
  are lowercased/slugged into `tags`.
- Two-way fields: title, notes, dates/all-day, location, owner/visibility/tags.
  One-way (task-only): status, priority, labels, subtasks, comments, attachments.
- Unticking or deleting the task removes the Oppidum-created external event (no
  tombstone). If the external event is deleted elsewhere, the export is unticked and the
  task remains.

## Default calendar, primary & merging native events

Any active native calendar can be **made default** in Admin → Calendars (checkbox when
adding one, or **Make default** on an existing row). A `Default` badge marks the current
default on native or linked calendars. Setting a native calendar default never moves
existing events; it only changes where new events start.

“Make this the main calendar and merge native events” appears as a checkbox when
connecting a CalDAV calendar, and as a two-step **Make primary & merge native** button on
each existing linked connection in Admin → Calendars.

- Sets `default_calendar_id` to the linked calendar; the new-event sheet and quick-add
  default to it for everyone (the last-used preference still applies if a member picks
  another calendar on a device).
- Moves **every event from every native calendar** into the linked calendar: same event
  id, UID `oppidum-<id>@oppidum`, resource `oppidum-<id>.ics`, origin `oppidum`, and a
  metadata block as described above. RSVPs and share links tied to the event id remain
  valid; deleting the event from Oppidum afterwards removes it from Radicale.
- If the event's visibility is `selected` but it has neither an active owner slug nor any
  valid visible adult, it is written with `visible: all` (and owner = creator/admin) so
  it can never vanish under the inclusion rules.
- Failures are per-event: the event stays in its native calendar and is reported, and its
  native calendar is not archived.
- Native calendars with zero remaining events are archived (soft-deleted) and their secret
  ICS feeds are deleted. Deleting/removing the primary calendar or connection clears
  `default_calendar_id`.

## Moving linked events into a native calendar

The reverse migration is **Move to native & disconnect…** on a linked connection in
Admin → Calendars. Pick an active native calendar (create one first if needed):

- Moves every visible event from that linked calendar into the chosen native calendar,
  keeping the event id (so RSVPs, share links and reminders continue to work), owner,
  visibility, tags and times. Events are marked `origin: oppidum`; `href`, `etag` and
  cached raw ICS are cleared.
- Task-exported events become ordinary native events: the `task_exports` mapping is
  removed and the task's `export_calendar_id` toggle turns off.
- Pending legacy events, hidden markers and any feeds for the linked calendar are removed;
  the linked calendar is archived and the CalDAV connection row is deleted so sync stops.
- The external CalDAV server is **not** modified. Reconnecting the same collection later
  will discover and import its events again.
- If the linked calendar was the default (or there was no valid default), the chosen
  native calendar becomes the default.
- This is deliberately a move-and-disconnect rather than a copy while staying connected:
  copying would duplicate events in calendar views and the live sync would import them
  again on the next scan.

## Secret ICS feeds (native calendars)

- Admin → ICS feeds creates one read-only token URL per **calendar × member**, or one **All calendars** feed that combines every native and linked calendar the chosen member can see.
- The feed lists only events that chosen member can see (admins see all, so choosing a
  non-admin gives a stricter shared view).
- URL format: `https://<app>/feeds/<token>.ics`. Treat the URL as a password. Revoking
  it in the admin console immediately stops it working.

## Share links & guest RSVP

- Off by default. Admin → Sharing explains and toggles “Allow event share links and
  guest RSVP”.
- When on, a visible member (owner, visible list, or admin) can create unguessable
  share links for one event from the event sheet. Choose 7/30/90 days or no expiry.
- The link shows the event's title, time, location and notes body (never the metadata
  block), offers an `.ics` download, and a guest RSVP form (name, Going/Maybe/Can’t,
  optional message). Guests can update their reply by name; the creator can revoke the
  link at any time.


## Other linked providers: Google Calendar & Microsoft 365

The same privacy metadata block, import queue, tombstone and conflict rules apply to
optional OAuth calendar connections managed from **Admin → Calendars**.

- **Setup:** create a Google Cloud OAuth client or Microsoft Entra app, add the redirect
  URI shown in Admin (`https://<APP_URL>/api/oauth/google/callback` or
  `.../microsoft/callback`), paste client ID/secret into the admin form (or set
  `GOOGLE_CLIENT_ID`/`GOOGLE_CLIENT_SECRET` or `MICROSOFT_CLIENT_ID`/`MICROSOFT_CLIENT_SECRET`/
  `MICROSOFT_TENANT` on the server). Secrets and tokens are encrypted with `secret.key`.
  There is no shared Oppidum OAuth client or subscription: each self-hosted install
  registers its own free app. Google: create a free Cloud project, enable Google Calendar
  API, configure the External consent screen and publish it to In production (Testing
  mode expires refresh tokens after 7 days), create a Web OAuth client ID with the
  redirect URI. Microsoft: home Microsoft 365/Outlook.com accounts do not include an
  Entra admin center; sign in to the Azure portal / Entra admin center (a free Azure
  account supplies a directory), register an app that supports personal Microsoft
  accounts, add the Web redirect URI, add delegated Microsoft Graph permissions
  `Calendars.ReadWrite`, `User.Read`, `offline_access`, and create a client secret.
  Work/school accounts may require tenant-admin registration or consent. Both sets of
  steps are shown inline in the provider panels on **Admin → Calendars**.
- **Linking:** Connect account → choose remote calendars in the picker. Each linked
  remote calendar becomes a calendar row with `kind` `google` or `microsoft`; an OAuth
  account can own several linked calendars. `href` stores the provider's calendar ID
  and each event's `href` stores the provider event ID; history is synced with provider
  ETags.
- **Sync mapping:** Oppidum writes full notes including the metadata block into the
  event description. Google uses `description`, `start/end.date` or `dateTime`,
  `recurrence` (RRULE/EXDATE) and leaves deleted events as `DELETED:` tombstones.
  Microsoft writes Graph `body.content` (text), `start/end` in UTC, `isAllDay`,
  `recurrence` (Graph pattern/range translated to/from RRULE) and reads series masters
  only — per-instance overrides are skipped. Events without `owner:`/`visible:` go to
  the Import queue, exactly like CalDAV.
- **Conflict handling:** local-origin updates send conditional headers (`If-Match`) where
  the provider supports them; a 412/409 reloads the remote version and reports a
  conflict. Expired tokens refresh automatically; if the refresh fails, the connection
  shows a sync error and asks the admin to reconnect the account.
- **Permissions and removal:** removing a linked calendar or disconnecting the account
  only affects Oppidum; events in Google/Microsoft are left untouched. Moving a linked
  calendar's events to native works for OAuth calendars too and disconnects only that
  calendar (the connection stays if other calendars remain).
- **Add-on boundary:** these are optional provider adapters configured in the admin
  console, not uploaded server plugins. The Big Screen display is built into core and
  runs as a read-only sandboxed client; Oppidum never loads arbitrary server code.
