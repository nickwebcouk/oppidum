---
name: Oppidum
description: Sunny kitchen family hub — warm, playful, graphic, offline-first.
colors:
  butter: "#FFF4DC"
  paper: "#FFFCF5"
  ink: "#1C2742"
  ink-soft: "#5A6684"
  denim: "#234A78"
  denim-deep: "#18345A"
  lemon: "#FFC83D"
  tangerine: "#FF8A3D"
  teal: "#0E8F8B"
  teal-deep: "#0A6E6B"
  tomato: "#E5523A"
  basil: "#3C8C5A"
  line: "#EAD9B8"
  night: "#131B2E"
  night-surface: "#1B2740"
  night-raised: "#223252"
  night-ink: "#F7F0E1"
  night-muted: "#A9B4CC"
  night-line: "#34476E"
typography:
  display:
    fontFamily: "Gabarito, ui-rounded, system-ui, sans-serif"
    fontSize: "2.5rem"
    fontWeight: 800
    lineHeight: 1.05
    letterSpacing: "-0.02em"
  headline:
    fontFamily: "Gabarito, ui-rounded, system-ui, sans-serif"
    fontSize: "1.75rem"
    fontWeight: 800
    lineHeight: 1.1
    letterSpacing: "-0.015em"
  title:
    fontFamily: "Gabarito, ui-rounded, system-ui, sans-serif"
    fontSize: "1.125rem"
    fontWeight: 700
    lineHeight: 1.25
  body:
    fontFamily: "Nunito Sans, system-ui, sans-serif"
    fontSize: "1rem"
    fontWeight: 500
    lineHeight: 1.5
  label:
    fontFamily: "Nunito Sans, system-ui, sans-serif"
    fontSize: "0.8125rem"
    fontWeight: 800
    lineHeight: 1.2
    letterSpacing: "0.01em"
rounded:
  sm: "8px"
  md: "14px"
  lg: "20px"
  xl: "28px"
  pill: "999px"
spacing:
  xs: "4px"
  sm: "8px"
  md: "12px"
  lg: "16px"
  xl: "24px"
  xxl: "32px"
components:
  button-primary:
    backgroundColor: "{colors.lemon}"
    textColor: "{colors.ink}"
    rounded: "{rounded.md}"
    padding: "12px 18px"
  button-secondary:
    backgroundColor: "{colors.denim}"
    textColor: "{colors.paper}"
    rounded: "{rounded.md}"
    padding: "12px 18px"
  chip:
    backgroundColor: "{colors.paper}"
    textColor: "{colors.ink}"
    rounded: "{rounded.pill}"
    padding: "6px 12px"
---

# Design System: Oppidum

## Overview
**Creative North Star: "The Sunny Kitchen"**
Oppidum should feel like the kitchen table on a bright morning: a place the family
actually gathers. Think citrus in a bowl, tiled splashbacks, a diner menu board,
sticker-labelled jars and a well-used wall calendar — warm, graphic and a little
cheeky, never corporate SaaS and never a nursery toy.

The interface is an **Operate** surface: playful energy belongs in the material
(palette, chunky type, shape rhythm, tactile checks), while hierarchy, labels and
state stay ruthlessly clear. One bold moment per screen — a tile band, a stamp
check-off, the Today sun — everything else stays quiet and legible.

**Key Characteristics:**
- Lemon, teal, denim and tomato on butter-white or navy-night grounds — plus five sibling colour themes (Coast, Harbour, Garden, Berry, Ember) that keep the same kitchen-tile material in their own hue families.
- Gabarito for chunky display/titles; Nunito Sans for readable UI copy.
- Rounded, touchable shapes with 1px warm lines and soft offset depth.
- Kitchen-tile accents used as structure (calendar, lists, Today), never as noise.
- Light "sunny kitchen" and dark "diner at night" tokens from day one; every colour theme has its own composed light and dark palette.

## Colors
Citrus and enamel against warm whitewash by day; lamp-lit navy by night. The default **Sunny** tokens below are the brand's home palette; users can pick another **colour theme** in Settings → Appearance (see Colour themes).

### Roles (token names in `apps/web/src/styles.css`)
- **Accent** (`--accent`, `--accent-bright`, `--accent-deep`, `--accent-soft`, `--on-accent`) — the sun: primary CTA, today marker, active nav item, selected chips, unread wash. In Sunny this is **Lemon** (#FFC83D) paired with ink text, never white. Other themes swap the whole family (see below).
- **Denim** (#234A78) — primary ink for headings on light, structural nav surfaces, secondary buttons; deep #18345A for pressed/hover. Secondary buttons use `--btn-secondary-bg/fg`, tuned per theme.
- **Teal** (#0E8F8B) — links, secondary actions, focus rings, "in progress" voice; deep #0A6E6B for text on light.
- **Tangerine** (#FF8A3D) — warm callouts, event highlights, logo accent circle.
- **Tomato** (#E5523A for status records; text/danger token `--tomato` #BF3E2A light / #FF7A66 dark for AA) — overdue/destructive, "blocked".
- **Basil** (#3C8C5A for status records; text/success token `--basil` #2E7D4D light / #6FCB8F dark for AA) — done/success, checked states.
### Neutral (Sunny)
- **Butter** (#FFF4DC) — app ground in light mode; **Paper** (#FFFCF5) — cards/sheets; surfaces `--surface-2` #FFF8E9, `--surface-3` #FFF1D6, `--bg-tint` #FFE9BD.
- **Ink** (#1C2742) and **Ink Soft** (#56627E) — text and supporting copy; **Line** (#EAD9B8) — hairlines/borders, **Line Strong** (#D8C196).
- Dark: **Night** (#131B2E) ground, **Surface** (#1B2740), **Surface 2** (#202F4C), **Surface 3** (#263858), **Ink** (#F7F0E1), **Ink Soft** (#A9B4CC), **Line** (#34476E), **Line Strong** (#465C88).

**The Citrus-on-Neutral Rule.** 90% of a screen is ground/surface/ink; accent, teal and tomato are rationed to actions and state so they keep meaning. Semantic tomato / basil / teal keep their roles across every colour theme; only grounds, surfaces, ink, lines and the primary accent family change.

### Colour themes
Selected per member in **Settings → Appearance** (`PUT /api/me/colour-theme`, stored as `members.colour_theme`, synced to the user's devices); applied as `data-colour-theme` on `<html>`. Mode (system/light/dark) remains a per-device choice. Each theme has its own composed light and dark token set — never a mechanical inversion — and all ink/soft/button/accent/link/status text pairs meet WCAG AA (4.5:1), with focus rings and UI accents ≥ 3:1.

| Theme | Mood | Light ground → accent | Dark ground → accent |
|---|---|---|---|
| **Sunny** (default) | Butter & lemon | #FFF4DC → #FFC83D | #131B2E → #FFD25A |
| **Coast** | Sea mist & aqua | #F0FAF7 → #5EDDCE | #0D1D24 → #6FE6D9 |
| **Harbour** | Sky & deep blue | #F0F6FC → #6DB8FF | #0E1626 → #79C2FF |
| **Garden** | Sage & leaf | #F3F8EA → #A8DC6A | #101B14 → #B9E37C |
| **Berry** | Blush & berry | #FDF1F5 → #F58AB5 | #1B0F1A → #FF9CC6 |
| **Ember** | Peach & tangerine | #FFF3E8 → #FFA24F | #1E1510 → #FFAA66 |

The picker is a grid of sticker-like swatch cards (mini palette preview, name, short description); the active card carries a check icon and accent ring in addition to colour, so state is never colour-only.

**System bars on Android:** the manifest deliberately omits `theme_color` so an installed Chrome PWA's bottom system navigation bar stays the platform-neutral default instead of being locked to a static accent at install; the page's `<meta name="theme-color">`, applied at boot and on theme change (`themeBoot.ts` / `context.tsx`), follows the active theme accent for the status bar and browser chrome.

## Typography
**Display Font:** Gabarito (with ui-rounded, system-ui fallbacks) — geometric, friendly, a little retro diner sign.
**Body Font:** Nunito Sans — open, rounded humanist for dense UI copy and forms.

### Hierarchy
- **Display** (800, 2.5rem, 1.05, -0.02em): Today greeting, calendar month name, empty-state headlines.
- **Headline** (800, 1.75rem, 1.1): page titles, admin section titles.
- **Title** (700, 1.125rem, 1.25): card titles, list names, event titles.
- **Body** (500, 1rem, 1.5): descriptions, notes, forms; measure 65ch max.
- **Label** (800, 0.8125rem, 1.2): section labels, statuses, chips, buttons. Sentence case; never tracked-out ALL CAPS.

## Layout
Mobile-first single column with a fixed bottom tab bar (Today, Tasks, Calendar,
Lists) and a top bar holding the labelled "Search or create…" field. At ≥960px a
left rail (240px) replaces the bottom bar and content centres in a max 1180px
frame with a right inspector drawer (400px) for editing. Spacing rhythm:
4 / 8 / 12 / 16 / 24 / 32 / 48. Tap targets ≥44px. Cards are not the layout:
screens use bands, lists and tiles with intent.

## Elevation & Depth
Light, tactile depth: warm 1px borders + soft denim-tinted shadows.
- **Shadow Vocabulary**
  - `--shadow-sm: 0 1px 0 rgba(28,39,66,.06), 0 4px 12px rgba(28,39,66,.06)` — inputs, chips, cards.
  - `--shadow-md: 0 2px 0 rgba(28,39,66,.10), 0 10px 24px rgba(28,39,66,.10)` — buttons, sheets, popovers.
  - `--shadow-lg: 0 18px 48px rgba(28,39,66,.18)` — inspector drawer, mobile sheet.
- Dark mode uses borders and tonal lift (Night Surface → Night Raised) more than shadow.

## Shapes
Generous radii: 8 / 14 / 20 / 28 / pill. Small controls 10–12px; sheets and
inspector 20px top corners; chips and filter pills fully rounded. Tile motif is a
repeated rounded square (`border-radius: 22%`) with a 1px inner line. Arch-topped
avatar/initial tiles echo a kitchen doorway. No sharp rectangles anywhere.

## Components
- **Buttons:** chunky 44px-min, radius 14px, label bold 1rem. Primary = lemon on ink text with a soft bottom lip; secondary = denim with paper text; ghost = transparent with ink text; destructive = tomato text/tonal wash. Visible 3px focus ring in teal + lemon.
- **Omni-box:** 48px pill/rounded input, paper surface, leading search icon, placeholder "Search or create…" and a helper hint underneath while typing. Results panel is a sheet-like list with explicit action rows ("Create task: …") and grouped search hits.
- **FilterBar:** horizontal chip row directly under the page title, only when filters are active: `Filters:` + removable chips + Clear all. Chips use paper/ink with active filters filled lemon.
- **Task card/row:** title in ink, status dot/pill, assignee avatars (arch tiles), due chip (tomato when overdue), category badge (icon + name), label dots. Task board/list can group by status or category/work stream; category grouping uses the category's icon/colour with a neutral “No category” column. Checkbox is a square tile that stamps to basil with a satisfying tick.
- **Status pills:** tonal wash + solid text of the status colour (built from status colour with 14% alpha background).
- **Calendar:** month grid with kitchen-tile cells; today's date sits on a lemon tile; events are rounded bars in calendar colour; tasks overlay as dashed/outlined bars with a tiny checkbox glyph. Week/day grid uses 15-min resolved lines and tangerine current-time line.
- **Lists:** checklist rows with big tile checkboxes; checked items flock in ink-soft with a line-through; list headers carry a coloured tile icon. Items can carry a category; when any do, the checklist splits into labelled category sections with an “No category” section last.
- **Today sun:** signature component — a lemon semicircle rising behind the greeting with today's date and weather-free summary; subtle rise animation once on load.
- **Drawer/Sheet:** inspector 400px on desktop; full-height sheet on mobile with grab handle, sticky title+close, sticky footer actions. Fields are generous 44px controls with helper text beneath.
- **Inbox panel:** on desktop it is a 370px popup anchored below the topbar's right edge; on mobile/tablet (<1000px) it is a full-width in-flow accordion beneath the header that pushes page content down instead of overlaying it.
- **Avatars:** circular denim/lemon initials or emoji on a tonal tile; child profiles get a small tangerine badge dot. Members can pick their own emoji and avatar colour in Settings → Avatar & emoji (with a live preview, quick emoji chips and colour swatches); admins can still edit profile details in Admin → Members.
- **Invite card:** code in chunky gabarito letter-spacing, copy link, QR tile, expiry/use chips.
- **Colour theme picker:** Settings → Appearance grid of palette swatch cards (ground + surface "Aa" tile + accent tile), each labelled with its name and two-word mood; selected card gets an accent ring + check.

## Do's and Don'ts
### Do:
- **Do** keep one signature playful moment per screen (Today sun, stamp check, tile calendar) and keep the rest quiet.
- **Do** use exact token colours for state: tomato overdue/blocked, basil done, teal in-progress/links, and the theme's `--accent` for primary action/today (Lemon #FFC83D in Sunny).
- **Do** label destructive/unusual behaviour in plain words, especially external calendar writes and share links.
- **Do** honour light + dark tokens, reduced motion, 44px targets and visible focus.

### Don't:
- **Don't** use cream/serif/terracotta editorial styling, generic SaaS cards, gradient text, glass decoration, kickers, or numbered section labels.
- **Don't** use Inter/DM Sans/Space Grotesk/Poppins as display voices.
- **Don't** let filters leak across tabs or hide them; never auto-create from the omni-box without an explicit row.
- **Don't** put editing forms at the bottom of a long page.
