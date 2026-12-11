---
name: TAK Portal
description: Admin console for TAK on Authentik, styled as airport wayfinding - you always know where you are and what the one main action is.
colors:
  signage-blue: "#1971c2"
  signage-text: "#ffffff"
  accent-text: "#74c0fc"
  focus-ring: "#4dabf7"
  charcoal-ground: "#121417"
  rail-black: "#0c0d0f"
  card-charcoal: "#181b1f"
  raised-charcoal: "#1d2126"
  input-well: "#0f1113"
  text-primary: "#eef1f3"
  text-muted: "#9aa3ad"
  hairline: "#2a2f35"
  control-border: "#3a4047"
  status-green: "#2f9e44"
  status-amber: "#f08c00"
  status-red: "#e03131"
  status-green-text: "#69db7c"
  status-amber-text: "#ffd43b"
  status-red-text: "#ff8787"
  status-blue-text: "#74c0fc"
  light-ground: "#f4f5f7"
  light-surface: "#ffffff"
  light-text: "#15181c"
  light-muted: "#5c6670"
  light-hairline: "#dde1e6"
  light-control-border: "#c3c9d1"
  light-accent-text: "#1864ab"
  light-status-green: "#2b8a3e"
  light-status-amber: "#d9480f"
  light-status-red: "#c92a2a"
  light-status-green-text: "#1b7a35"
  light-status-amber-text: "#8a6100"
typography:
  display:
    fontFamily: "Atkinson Hyperlegible Next, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "30px"
    fontWeight: 700
    lineHeight: 1.15
    letterSpacing: "-0.01em"
  headline:
    fontFamily: "Atkinson Hyperlegible Next, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "17px"
    fontWeight: 700
    lineHeight: 1.3
  title:
    fontFamily: "Atkinson Hyperlegible Next, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "15px"
    fontWeight: 700
    lineHeight: 1.3
  body:
    fontFamily: "Atkinson Hyperlegible Next, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "16px"
    fontWeight: 400
    lineHeight: 1.45
  label:
    fontFamily: "Atkinson Hyperlegible Next, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "14px"
    fontWeight: 600
    lineHeight: 1.45
  sign-label:
    fontFamily: "Atkinson Hyperlegible Next, system-ui, -apple-system, Segoe UI, Roboto, sans-serif"
    fontSize: "12px"
    fontWeight: 700
    letterSpacing: "0.08em"
  mono:
    fontFamily: "Atkinson Hyperlegible Mono, ui-monospace, SFMono-Regular, Menlo, Consolas, monospace"
    fontWeight: 400
rounded:
  sm: "3px"
  md: "4px"
  lg: "6px"
  pill: "999px"
spacing:
  xs: "6px"
  sm: "10px"
  md: "14px"
  lg: "18px"
  xl: "28px"
  gutter: "36px"
components:
  button-primary:
    backgroundColor: "{colors.signage-blue}"
    textColor: "{colors.signage-text}"
    typography: "{typography.label}"
    rounded: "{rounded.md}"
    padding: "9px 14px"
    height: "40px"
  button-secondary:
    backgroundColor: "{colors.card-charcoal}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.md}"
    padding: "9px 14px"
    height: "40px"
  button-secondary-hover:
    backgroundColor: "{colors.raised-charcoal}"
  button-danger:
    backgroundColor: "transparent"
    textColor: "{colors.status-red-text}"
    rounded: "{rounded.md}"
    padding: "9px 14px"
  button-danger-hover:
    backgroundColor: "{colors.status-red}"
    textColor: "{colors.signage-text}"
  button-warning:
    backgroundColor: "transparent"
    textColor: "{colors.status-amber-text}"
    rounded: "{rounded.md}"
    padding: "9px 14px"
  row-action:
    textColor: "{colors.text-primary}"
    rounded: "{rounded.md}"
    padding: "6px 12px"
    height: "34px"
  row-action-enroll:
    backgroundColor: "{colors.signage-blue}"
    textColor: "{colors.signage-text}"
    rounded: "{rounded.md}"
    padding: "6px 12px"
    height: "34px"
  input:
    backgroundColor: "{colors.input-well}"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.md}"
    padding: "10px 12px"
    height: "42px"
  card:
    backgroundColor: "{colors.card-charcoal}"
    rounded: "{rounded.lg}"
    padding: "18px 20px"
  chip:
    backgroundColor: "transparent"
    textColor: "{colors.text-primary}"
    rounded: "{rounded.sm}"
    padding: "3px 9px"
  nav-link:
    textColor: "{colors.text-primary}"
    rounded: "{rounded.md}"
    padding: "8px 10px"
    height: "38px"
  nav-link-active:
    backgroundColor: "{colors.signage-blue}"
    textColor: "{colors.signage-text}"
    rounded: "{rounded.md}"
  segmented-active:
    backgroundColor: "{colors.signage-blue}"
    textColor: "{colors.signage-text}"
    rounded: "{rounded.md}"
    height: "38px"
  modal:
    backgroundColor: "{colors.raised-charcoal}"
    rounded: "{rounded.lg}"
---

# Design System: TAK Portal

## Overview

**Creative North Star: "Airport Wayfinding"**

The portal reads like terminal signage. A charcoal shell, a darker rail, flat cards on hairline rules, and one blue sign plate that answers two questions on every screen: where am I (the active rail link) and what is the one main thing to do (the primary button). Everything else is quiet neutral so the sign plate and the status legend carry the meaning.

Density is operational, not airy: tables, compact create forms and row actions sit close on a small spacing rhythm, with hierarchy made by type size and weight rather than by boxes, gradients or shadows. Atkinson Hyperlegible was chosen for reading on a phone in sunlight; figures in tables are tabular. The house style is a neutral frame: each install's operator overrides the accent colour, its text colour and the site font, and the system must look right with any of them.

The system restyles an existing server-rendered app without changing markup, copy or workflow, so it works through existing class names and `body`-prefixed overrides. Three themes (dark, dark-blue, light) share every rule; dark and dark-blue use identical values. Rejected outright: the grey-panels-plus-blue-button admin default and the glassy dark dashboard.

**Key Characteristics:**
- One signage accent, used only for "you are here" and the primary action.
- One status legend everywhere: green, amber, red, blue, grey, carried by text, dots, borders and chips.
- Flat surfaces on hairlines; only floating layers cast a shadow.
- Small, consistent radii (3 / 4 / 6px).
- Drawn SVG mask icons painted with `currentColor`, never text glyphs or emoji.
- Operator branding (accent, accent text, font) always wins.

## Colors

A near-monochrome charcoal (or near-white) ground with a single blue sign colour and a five-colour status legend.

### Primary
- **Signage Blue** (`signage-blue`): the sign plate. Active rail link, selected segmented option, primary button (`.btn.success`), the update pill and checkbox/radio accent. Operators replace it via `--btn`, and each person can pick a personal preset in the appearance menu (stored per browser); its text colour (`--btn-text`) is computed for contrast (white on dark colours, dark on light). Hover darkens it by mixing 12% black.
- **Accent Text** (`accent-text`, `light-accent-text` in light): the text-safe form of the accent, for accent-coloured words on a neutral surface (the Users QR pair). Derived from `--btn` (mixed with white on dark, black on light), so it follows operator and personal colours. Never used as a fill.
- **Focus Ring** (`focus-ring`; `light-accent-text` in light): 2px outline with 2px offset on every focusable element; inputs also gain a 1px inner ring of the same colour.

### Neutral
- **Charcoal Ground** (`charcoal-ground`): page background behind content.
- **Rail Black** (`rail-black`): sidebar rail and inset panels, one step darker than the ground.
- **Card Charcoal** (`card-charcoal`): cards, secondary buttons, notices.
- **Raised Charcoal** (`raised-charcoal`): modals, popovers, and the hover state of secondary buttons.
- **Input Well** (`input-well`): text fields, chip trays, checklist boxes; slightly recessed below the card.
- **Text Primary** / **Text Muted** (`text-primary`, `text-muted`): body copy and secondary copy; muted holds at least 4.5:1 on cards in both themes.
- **Hairline** (`hairline`): card borders, table row rules, rail edges.
- **Control Border** (`control-border`): the stronger stroke on inputs, secondary buttons, chips and table header underlines.
- **Light theme:** near-white ground (`light-ground`) with white surfaces (`light-surface`), dark text (`light-text`, `light-muted`) and lighter strokes (`light-hairline`, `light-control-border`). The sign plate stays the same blue with white text.

### Status legend
- **Green** (`status-green`, text `status-green-text`): active, on, signed, success.
- **Amber** (`status-amber`, text `status-amber-text`): pending, warning, reversible risk (Disable, Skip).
- **Red** (`status-red`, text `status-red-text`): disabled, revoked, destructive, incident.
- **Blue** (`status-blue-text`): information (pending user-request notice, links).
- **Grey** (`text-muted`): inactive, off, no logins, web only.
- Light theme uses the deeper `light-status-*` fills and texts for the same meanings.

### Named Rules
**The One Sign Rule.** The signage blue marks exactly two things: where you are and the screen's primary action. The only exception is the Users table enrollment pair, kept quiet: accent text and a drawn QR mark on both, an accent tint and hairline on Enroll QR only. Never solid in a row. Every other button, link state and highlight is neutral.

**The Legend Rule.** Each status colour means one thing everywhere. State colour sits in text, dots, borders and chips. Rows, panels and table cells are never tinted with it.

**The Body Override Rule.** The accent and its text colour are set per device on `<body>`. Any token derived from them is defined there too, so the override reaches it in every theme.

## Typography

**Display Font:** Atkinson Hyperlegible Next (with system-ui, -apple-system, Segoe UI, Roboto, sans-serif)
**Body Font:** Atkinson Hyperlegible Next
**Label/Mono Font:** Atkinson Hyperlegible Mono (with ui-monospace, SFMono-Regular, Menlo, Consolas)

**Character:** One hyperlegible family at several weights, the typographic equivalent of a sign system: plain letterforms, distinct glyphs (0/O, 1/l), heavy weight for anything you act on. Both faces are self-hosted variable WOFF2 under `/public/fonts/`; never a CDN. An operator's site font replaces the UI face.

### Hierarchy
- **Display** (700, 30px, 1.15, -0.01em, balanced wrap): the page title, one per page.
- **Headline** (700, 17px, 1.3): card and modal titles.
- **Title** (700, 15px, 1.3): sub-sections inside cards; rail links are 15px regular, active link 700.
- **Body** (400, 16px, 1.45): running text. Inputs are 15px.
- **Label** (600, 14px): form field labels; buttons use 700 at 14px (13px for row actions).
- **Sign Label** (700, 12px, 0.08em, uppercase, muted): rail section toggles and table column heads only.
- **Mono** (inherits the surrounding size): code, kbd, pre and samp.

### Named Rules
**The Size-and-Weight Rule.** Hierarchy comes from size and weight steps, not from boxes, colour or decoration. Tables use tabular figures.

**The 80% Desktop Rule.** At 991px and wider (wherever the sidebar shows) `html` is zoomed to 0.8 site-wide (the live map depends on it). Type sizes are chosen for that scale; do not compensate per page.

## Layout

A fixed 248px rail (`rail-black`, hairline right edge) beside a scrolling main column padded 28px by 36px. On desktop (991px and wider) the shell fills the viewport and only the main column scrolls. Below 991px the rail becomes the existing slide-in drawer opened by the drawn Menu button, and headers stack.

Content is stacked cards 16px apart. Grids (`grid2/3/4`) use 14px gaps, drop to two columns at 990px and one column at 900px. Flex rows use 10px gaps and wrap. Compact create forms use 10px gaps throughout. Breakpoints in use: 1100px, 990/991px, 900px, 640px. At 640px and below a phone-density block scales type (body 15px, h1 23px), controls (38px buttons, 40px inputs at 16px text so iOS does not zoom) and cards (14px padding) down to about the desktop's rendered size; data tables become stacked cards with uppercase muted cell labels and wrapped action strips. The fixed appearance button sits 12px from the top and 14px from the right and opens the appearance menu (sliders icon; theme, 8 accent presets and a Site Default button) below it; page headers with top-right actions reserve 52px on desktop to clear it.

Spacing steps observed and reused: 6, 10, 14, 18, 28, 36px.

## Elevation & Depth

Flat. Depth comes from tonal steps (rail, ground, card, raised) and hairline borders, not shadows. Cards have no shadow. Only layers that float above the page cast one: modals and popovers. The modal's sticky header and footer use a solid hairline edge, never a soft shadow.

### Shadow Vocabulary
- **Floating** (`box-shadow: 0 18px 48px rgba(0, 0, 0, 0.55)`; light theme `rgba(16, 20, 26, 0.18)`): modals and popovers only.
- **Modal overlay** (`rgba(5, 6, 8, 0.72)`; light `rgba(15, 18, 22, 0.45)`): the scrim behind modals.

### Named Rules
**The Flat-By-Default Rule.** No glass (`backdrop-filter`), no gradients, no card shadows. If it does not float over the page, it does not cast a shadow.

## Shapes

Small, firm corners: 3px for chips and badges, 4px for every control (buttons, inputs, rail links, notices, segmented options), 6px for cards and modals. Pills (999px) and circles stay round where the element is a pill or a dot (status dots, scrollbar thumbs). Borders are always 1px: hairline on surfaces, control-border on interactive strokes. Page `<style>` blocks use the radius tokens rather than literal values.

## Components

### Buttons
Signage, not ornament: heavy labels, square-ish corners, colour only where it means something.
- **Shape:** gently squared (4px), 40px tall, 9px by 14px padding, 700 weight 14px.
- **Primary** (`.btn.success`): signage-blue fill and border with the operator-computed sign text (`--btn-text`). One per screen.
- **Secondary** (`.btn`): card surface with control-border stroke; hover lifts to raised charcoal with a muted border.
- **Destructive** (`.btn.danger`): transparent with red outline and red text; fills solid red with white text on hover.
- **Reversible risk** (`.btn.warning`, `.btn.caution`): transparent with amber outline and amber text; hover adds a faint amber wash.
- **Press:** scale to 0.97 over 120ms with `cubic-bezier(0.23, 1, 0.32, 1)`. Disabled is 50% opacity.
- **Legacy one-off colours** (QR, access, grey, email) read as secondary; one-off "add" buttons read as primary.

### Row actions
One family for every action inside a table row or card action strip: 34px tall, 6px by 12px, borderless, quiet neutral fill (7% text-tone). Meaning lives in text colour only: red for destructive, amber for reversible risk. The fill is the solid `--btn-quiet` token, so it reads the same on any surface. On the Users table the QR pair carries a drawn QR mark in accent text: Enroll QR adds a 16% accent tint and an accent hairline (first choice), Pref QR stays on the quiet row fill. Neither is solid, so the page's one primary action stays the only plate.

### Chips and status
- **Chip:** 3px corners, 1px control-border stroke, 13px 600 text, transparent or faint neutral fill.
- **Status dot:** an 8px circle before the Status cell text in the legend colour (green active, red disabled, grey no logins or web only). The phone badge is a bordered chip; disabled turns its border and text red.
- **Disabled rows:** muted text, never a tinted background.

### Status notices
Neutral card surface, 46px minimum, 4px corners, a 9px legend-coloured dot leading and a border mixed 60% from the tone. Linked notices end with the drawn arrow and brighten their border on hover. Tones: amber pending, red incident, blue information.

### Cards / Containers
- **Corner Style:** 6px.
- **Background:** card charcoal (white in light).
- **Shadow Strategy:** none (see Elevation & Depth).
- **Border:** 1px hairline.
- **Internal Padding:** 18px by 20px; 16px between stacked cards.

### Inputs / Fields
- **Style:** input-well background, 1px control-border stroke, 4px corners, 42px tall, 10px by 12px, 15px text. Labels stack 6px above the field.
- **Hover:** border moves to muted.
- **Focus:** border and a 1px ring in the focus colour.
- **Disabled:** 55% opacity.
- **Password eye:** a 32px borderless button with a drawn 18px eye mask in muted colour; the slashed eye shows when the field is revealed.

### Tables
Hairline rules between rows, 11px by 12px cells, sign-label column heads underlined in control-border, faint neutral row hover. Below 640px, list tables become stacked cards with uppercase muted field labels and a two-column action grid.

### Navigation
- **Rail links:** 38px tall, 8px by 10px, 15px text, 4px corners, faint hover wash.
- **You are here:** the active link becomes the signage-blue plate, 700 weight, with a drawn 14px arrow at the right edge.
- **Section toggles:** sign-label text in muted, with a drawn CSS chevron that rotates closed.
- **Mobile:** the rail becomes the existing drawer behind a Menu button whose icon is the drawn menu mask.

### Segmented control
Secondary-button styling at 38px; the selected option is the signage plate.

### Modal
Raised-charcoal surface, 6px corners, control-border stroke, the floating shadow over the overlay scrim. Sticky header and footer separated by hairlines; footer respects the bottom safe area on phones.

## Do's and Don'ts

### Do:
- **Do** reserve signage blue for the active rail link, the selected segmented option and the one primary button per screen (the Users QR pair gets accent text and a tint, never the plate).
- **Do** put status colour in text, dots, borders and chips, using one meaning per colour: green active, amber pending, red disabled or destructive, blue info, grey inactive.
- **Do** define any token that references `--btn`, `--btn-text` or `--site-font` in the plain `body {}` block so the personal accent reaches it.
- **Do** use the radius tokens: 3px chips, 4px controls, 6px cards and modals.
- **Do** draw icons as SVG masks painted with `currentColor` (`--icon-arrow`, `--icon-menu`, `--icon-eye`, `--icon-eye-off`).
- **Do** restyle through existing classes and `body`-prefixed overrides; never change markup, IDs, `data-*` hooks or copy for a visual reason.
- **Do** check every change in dark, dark-blue and light themes and at 640px.

### Don't:
- **Don't** tint table rows, panels or cards with a status colour.
- **Don't** add shadows, gradients or `backdrop-filter` to cards or other in-page surfaces.
- **Don't** give row actions borders, outlines or extra colours; meaning lives in their text colour.
- **Don't** use the signage blue for decoration, secondary actions, or more than one primary button on a screen.
- **Don't** use text glyphs or emoji as icons (arrows, chevrons, menu, eye).
- **Don't** load fonts from a CDN or from `/fonts/`; they are served from `/public/fonts/`.
- **Don't** use the uppercase sign label as a kicker or eyebrow above a page or card heading; it is for rail section labels and table column heads.
