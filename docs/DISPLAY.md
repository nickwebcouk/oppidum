# Big Screen display

Big Screen is Oppidum's built-in TV dashboard. It is part of the core app — there is nothing to install or upload. A paired screen shows a read-only snapshot of your household (or one member's view) and refreshes every 30 seconds.

## Pair a screen

1. On the TV, tablet, kiosk browser or Raspberry Pi, open `https://<your-oppidum>/display`.
2. The screen shows a pairing code.
3. In Oppidum, go to **Admin → Displays**, find the code under **Waiting for approval**, give the screen a name and choose what it can see:
   - **Household view** — only items shared with all adults.
   - **View as …** — a member's view, as a regular member (never admin).
4. Select **Approve display**. The TV switches to the board automatically.

Each paired display gets its own read-only token. Revoke it any time with **Manage → Revoke display**; the screen goes back to the pairing code.

## Build a board

Boards are configured per paired display:

1. Go to **Admin → Displays → Edit board** on the display's row.
2. The editor opens on the left with the board's **widgets**, while the centre shows the grid and the right side shows the selected widget's settings.
3. Pick a starting point if you want one:
   - **Layout presets** — Family board, Month at a glance, Kitchen day, Weekend or Minimal.
   - Or start with the default board and build it yourself.
4. **Add widgets** from the palette. Drag them onto the grid, drag the bottom-right corner to resize, or select one and use the arrow keys (Shift+arrow resizes). Widgets snap to grid cells and cannot overlap; empty cells are fine.
5. Select a widget to change its settings on the right.
6. Give the board a name, pick the display's **Screen orientation** (shared by every board), theme and header option.
7. Select **Save board** (or **Save boards** when there are several). The TV picks up changes within 30 seconds.

Use **Live preview** in the editor header to see the board rendered with real household data and the display's visibility. Preview uses your unsaved draft; only **Save** publishes it to the TV.

### Screen orientation

Orientation is set **per display**, not per board — a screen does not rotate between boards, so every board on that display shares the same grid shape:

- **Landscape — 12 × 8 grid (16:9)** for a normal TV or monitor.
- **Portrait — 8 × 12 grid (9:16)** for a vertical screen.

Changing the display's orientation rotates the widgets on every board into the new grid so layouts still fit. The canvas and live preview switch shape to match.

### Widgets

| Widget | What it shows | Settings |
|---|---|---|
| **Clock** | Large time and date | Show date, seconds, 24-hour clock |
| **Up next** | Upcoming events grouped by day | Days ahead, max events, show locations, calendar filter |
| **Month calendar** | Full month grid, today highlighted | Start on Monday, show event titles or coloured dots, calendar filter |
| **Tasks** | Open tasks with due dates, status, category and assignees | Which tasks (open / today / overdue / all), max tasks, show meta, assignee filter |
| **List** | Unchecked items from shared lists | Max lists, max items per list, list filter |
| **Weather** | Current conditions and location | Uses the household weather location, or the view member's own location |
| **Photos** | Slideshow from a connected photo album (Immich) | Source, album, change interval, cover/contain fit, shuffle |

For **Photos**, connect your Immich server first under **Admin → Displays → Photo albums**. Create the API key with `album.read`, `asset.read` and `asset.view` — see [DEPLOYMENT.md](DEPLOYMENT.md#immich-photo-albums-big-screen-photos-widget).

## Multiple boards and rotation

A display can hold up to **12 boards**. Use **New board** to duplicate the current one as a starting point, rename each board in its settings, and delete boards you no longer need (a display always keeps at least one).

Turn on **Rotate boards on this display** in the editor's left column, pick a switch interval and tick the boards that should take part. Boards cycle in the order shown in the **Boards** list and stay aligned to the clock, so every screen running the same rotation switches together.

## Text size

Each board has a **Text size** control in its Board settings (80%–160%, default **110%**) with quick presets at 90/100/110/125/150%. It scales the typography across every widget (headers, clocks, agenda, tasks, lists, calendar and weather) for easier reading from across the room without changing the widget layout. The setting is saved per board, so different boards or the same display in day/night or rotation can use different sizes, and it is included in copied/imported board config.

## Themes and day/night colours

Every board has a day palette and an optional night palette:

- Pick one of the built-in presets (Sunny, Coast, Harbour, Garden, Berry, Ember or Night) for day and night independently, then customise any colour token.
- Turn on **Automatic day/night colours** to switch palettes around sunrise and sunset for the household weather location. Set how many minutes before sunset to go dark and how many minutes after sunrise to return to day colours.
- **Show the household header bar** controls whether the household name/status bar appears above the grid; turn it off for an edge-to-edge board.

## Copy and import boards

- **Copy config** copies the current board as JSON.
- **Import JSON** adds pasted JSON as a new board without touching existing boards.

Imported configs are validated before loading: widgets must use known types, fit the display's grid (12 × 8 landscape or 8 × 12 portrait) without overlapping, and colours must be valid hex values. The config includes day/night colours, offsets, header option, text size, board name and widgets; an imported board adopts the current display orientation.

## Practical notes

- The display snapshot includes only what the paired view is allowed to see; event notes/descriptions are never sent to the display.
- Reminders, comments and attachments stay in Oppidum — the display is read-only.
- The board updates after saving within 30 seconds; no restart is needed.
- Weather needs a household location (Admin → Household) or a location on the member the display is viewing as.
- An Amazon Echo Show is not a general kiosk browser — use a TV browser, kiosk device, tablet or Raspberry Pi for `/display`.
