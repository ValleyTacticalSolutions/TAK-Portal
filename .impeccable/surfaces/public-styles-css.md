---
version: 1
slug: "public-styles-css"
primary_target: "public/styles.css"
related_targets: ["views/partials/header.ejs","views/partials/sidebar.ejs"]
---

# Surface: TAK Portal admin shell (all pages except the live map)

Mode: Operate. Audience: global and agency admins at public-safety agencies, on desktop and on phones in the field. Job: finish account, enrollment and incident tasks fast and correctly.

Constraints: visual change only. No page, button, field, label, copy, route, ID, data-* hook or workflow changes. Row actions stay as they are (restyled, not moved). Dark, dark-blue and light themes keep working; operator logo, primary button color and site font override the house style. Live map out of scope.

## Direction contract

THESIS: Airport wayfinding for an admin console: you always know where you are and what the one main action is. Refuses the grey-panels-plus-blue-button admin default and the glassy dark dashboard.

OWN-WORLD: Charcoal shell (#121417 ground, #0c0d0f rail), hairline borders, flat surfaces, 4px radii. Signage blue (#1971c2, white text; changed from yellow at Justin's request) marks you-are-here and the screen's primary action; on the Users table Enroll QR (filled) and Pref QR (outline) also carry it. One status legend everywhere: green active, amber pending, red disabled/revoked, grey inactive, always inside a bordered chip. Atkinson Hyperlegible, tabular figures, hierarchy by size and weight on a 4px grid. Light theme: near-white ground, same blue plates with white text.

STORY: An admin lands, sees the blue plate on the current page and, reads status from the legend, and acts with the one blue button.

FIRST VIEWPORT: Left rail with section labels and the blue "here" plate with an arrow; page header with, actions right (primary blue); content cards and tables below with hairline rules. Phone: rail becomes the existing drawer; header stacks.

FORM: Airport Wayfinding, grounded candidate 5 of 7 (assigned by roll). seed:969a3d10b6a058f2. Raises kept: accent only for you-are-here and primary action (Warm Consumer App); one status legend (Orienteering Map); state colour only inside chips (Lexicon); hierarchy by size and weight, not boxes and shadows (Type Specimen). The Streaming Wall row-menu raise was dropped at Justin's request (no functional change).

FINISH: unreviewed and undocumented is unfinished; this build ends with the finish review, the verdict, DESIGN.md, and every shipping raster carrying its provenance


NOTE (finish review): the breadcrumb sign was dropped from FIRST VIEWPORT and STORY; the owner's visual-only rule forbids adding markup, and no breadcrumb exists.
