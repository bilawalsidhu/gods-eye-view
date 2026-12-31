# Vue migration

The application UI moves from static templates plus imperative DOM wiring to
Vue 3 components with Pinia stores. The migration keeps the experience the
same: element ids, classes, the global stylesheet, translations, keyboard
shortcuts, voice actions, share links and the phone layout all behave as
before. The one intended change is the panel rail described below.

## Goals

- Views are Vue single-file components; state that several views read lives in
  Pinia stores rather than in DOM classes.
- The owners listed in [UI-OWNERSHIP.md](UI-OWNERSHIP.md) keep their
  responsibilities. A component replaces DOM construction; it does not add a
  second owner of the same state.
- Public methods used by layers, scene playback, voice and host applications
  (`setPanelCollapsed`, `setContextMode`, `setStyle`, share and location
  subscriptions) keep their signatures.
- Ids and classes used by browser QA and host applications stay stable until a
  host can use an explicit extension point instead.

## The panel rail

Each desktop sidebar gets a floating icon rail that lists every panel available
on that side. Selecting an icon opens that panel; selecting it again closes it.
One panel is open per side at a time, so the rail replaces the accordion
stacking. Panels that are not available in the current mode (for example
Weather before a weather layer is active) are shown disabled or omitted as the
panel's own availability rule dictates. The rail hides with the rest of the
chrome in Cockpit, scene playback, recording and the clean view.

Phones keep the existing bottom tab bar and sheets; the rail is desktop only.

Voice and keyboard openings go through the same panel store, so they follow the
one-panel rule too. Share links continue to record which panels are open.

## UI color palette

`src/ui/styles/tokens.css` is the application's sRGB palette. It loads first
from `style.css` so standalone styles and Vue components share the same roles.
Choose a role such as `var(--color-surface-raised)` or use the kit's existing
aliases, including `--glass-bg`, `--text-primary`, `--accent`, the selected
tokens and the primary button tokens. Layer icons and their status chips use
the same stale, degraded and unavailable colors.

Choose the nearest base role in the same hue family for a shade.
For an alpha variant, use `rgb(var(--color-accent-rgb) / 0.2)`.
When the caller supplies the color, `color-mix(in srgb, var(--tone) 20%, transparent)`
applies opacity to that single color. The guard rejects channel arithmetic,
mixes of two colors, and palettes with more than 40 base colors.

The color guard checks declarations in the UI stylesheets and Vue style blocks.
It names the categorical data swatches, provider hues and embedded SVG paints
that have their own colors. An SVG loaded as an image has its own document and
cannot inherit these custom properties.

A second theme overrides the palette's base channels and semantic roles in one
block of `tokens.css`, `:root[data-theme='name']`. The selector is on the root
so derived roles and existing aliases resolve together, and the guard allows
only names the palette already has. Check the contrast of the resulting states
and the native control color scheme when adding a theme.

The themes are Slate, Graphite, Ember and Orchid. `?theme=ember` on a link opens
one for that visit; `setPageTheme('ember')` (`src/ui/pageTheme.js`, exported as
`./ui/theme`) shows one at once, keeps it for the next and
drops the link's. The palette button in the bottom-right corner, beside the
language, does that (`ThemePicker.vue`); an application that offers the themes
elsewhere passes `themePicker: false` to `createApplicationControls`. A theme's corners and fonts are in
`foundation.css`: `--corner-scale` multiplies every corner of 5px or more, so
write one as `calc(8px * var(--corner-scale))`.

The cards and labels drawn on the globe are painted on a canvas, which cannot
use custom properties. Their look is in `src/ui/styles/map-cards.css` (colors,
corners, font), and `src/overlays/worldOverlayTokens.js` reads it as the
page loads and when `data-theme` changes, so painting a frame looks nothing up.
What copies one of its values follows a change through `onOverlayLook`. A theme overrides them in a
`:root[data-theme='name']` block of that sheet: a color as `r g b`, a corner in
`px`. A value the canvas could not use keeps the default. The sheet must be
applied before the application's script runs.
The colors that tell kinds of contact apart are the same in every theme, as are
the CRT, NVG and FLIR views' plates and brackets.

## Component kit

`src/ui/kit/` holds the generic components: `UiRail`, `UiTooltip`, `UiIcon`,
`UiButton`, `UiCloseButton`, `UiPanel`, `UiPanelHeader` (the one panel
header), `UiCollapseButton` (the one collapse button; `UiPanelToggle` is a panel's,
which the header draws for `UiPanel` and `PanelCollapseButton`), `UiPanelEdge`
(a panel header's placement switch), `UiSegmented`, `UiSlider`, `UiChip`,
`UiSelect`, `UiSearchField`, `UiKbd` (the one key box), `UiCheckbox`, `UiToggle`,
`UiSwitch`, `UiDialog`,
`UiBadge` and `UiEmpty` so far, with more joining as the controls they serve are
converted. One component
serves every use of a control, with props for the differences (`UiPanel`'s
`glow`, `scroll`), rather than a copy per panel. The components
are styled by the existing stylesheet and custom properties, and they contain
no application state. The kit's own classes wear Core's standard looks, each
sharing one selector list with the Core skin it comes from, so the rules are
never copied:

| Kit class                              | Look                                                                                                                                                                                                                                                                                                                                                                                                                                      | Rules                                                         |
| -------------------------------------- | ----------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------------- | ------------------------------------------------------------- |
| `UiButton` `variant="ghost"` (default) | none: the caller's classes style it                                                                                                                                                                                                                                                                                                                                                                                                       | —                                                             |
| `UiButton` `variant="action"`          | the action surface (`gev-action-button`); `tone="danger"` hovers red, and with `size="compact"` it has the shot row's tighter sides and quieter hover                                                                                                                                                                                                                                                                                     | `src/ui/styles/action-button.css`                             |
| `UiButton` `variant="primary"`         | a view's main action: the action surface filled with the accent under a dark label. A view (a panel, a card, a dialog, a page) has at most one                                                                                                                                                                                                                                                                                            | `src/ui/styles/action-button.css`                             |
| `UiButton` `variant="icon"`            | the 24px square glyph button of a panel's collapse toggle (the small size on both sides)                                                                                                                                                                                                                                                                                                                                                  | `src/ui/styles/controls.css`, `src/ui/styles/button-size.css` |
| `UiButton` `size`                      | a named size on the ghost, action and primary variants: `compact` 20px, `small` 24px, `regular` 32px, `large` 40px. It sets the height (a minimum, so a wrapped label grows the button), the corners (6px up to 24px, 8px above) and the label type (mono, 9px compact, 10px otherwise), never a surface or a colour. The heights and radii are the `--button-height-*` and `--button-radius*` tokens                                     | `src/ui/styles/button-size.css`                               |
| `UiButton` `variant="chip"`            | the chip that presses: a 24px squared label in the mono face, 20px with `size="compact"` (`chip.css` draws the capitals; write the text in sentence case); pressed, or selected as a tab, it wears the selected look (a cyan outline with a tint, `selected.css`). Core's layer-row chip (`data-toggle-chip`) shares the compact chip's rules                                                                                             | `src/ui/styles/chip.css`                                      |
| `UiCloseButton`                        | the one close button, for every close, dismiss, clear and remove: the small square glyph button (24px, 6px corners, a hairline box) with the Material `close` symbol at 16px. One size and one look: no stylesheet outside the kit sizes, boxes or colours it, and a feature class only places it                                                                                                                                         | `src/ui/styles/close-button.css`                              |
| `UiPanelHeader`                        | the one panel header: title · badge · rule · the panel's own actions · placement · collapse · close, 32px tall, with the kit's 24px glyph buttons                                                                                                                                                                                                                                                                                         | `src/ui/styles/panel-header.css`                              |
| `UiCollapseButton`                     | the one collapse button: the small glyph button with the Material `remove` symbol (a minus) while the content shows, and `add` where a layout still shows what is collapsed; `aria-expanded` and `aria-controls`                                                                                                                                                                                                                          | `src/ui/styles/panel-header.css`                              |
| `UiKbd`                                | the one key box, for every keyboard shortcut hint: a `<kbd>` 18px tall (at least as wide), a hairline box with 4px corners, the mono face at 10px, holding the key as the keyboard names it (`Esc`, `⌘K`, `/`, `1`). One box for a key or a chord, a box each for keys that do the same thing. A feature class places or hides it and never restyles it                                                                                   | `src/ui/styles/kbd.css`                                       |
| `UiSearchField`                        | the one search box: a framed row at the regular button height (32px, 8px corners; 24px and 6px with `size="small"`) of the Material `search` glyph, a bare search input in the sans face (13px; 12px small), the kit's clear button in place of the browser's, and the `shortcut` as a key cap (`.ui-kbd`: 18px, mono 10px); focus rings the frame. A feature class places it (width, margin, a sticky position), nothing else            | `src/ui/styles/search-field.css`                              |
| `UiSelect`                             | the one dropdown: the field surface (a theme's `--gev-field-*` palette still paints it), the regular button height and corners (small with `size="small"`), the sans face at 12px and its own chevron in place of the platform's arrow; the open list stays native                                                                                                                                                                        | `src/ui/styles/form-field.css`                                |
| `UiCheckbox`                           | the one checkbox: a label wrapping the box and its words in a centred flex row; the box is drawn by the kit, never the browser (14px, 3px corners, the accent with a dark tick when checked or a dash when partly ticked), and the site's feature class sets the row's gap, direction and colour and may place the box                                                                                                                    | `src/ui/styles/checkbox.css`                                  |
| `UiToggle`                             | on/off for something shown or played: a compact button (20px, 6px corners, 9px mono) that reads ON or OFF and nothing else, with the state in `aria-pressed`. Off is a bright label and border, on the accent, disabled dimmed with a not-allowed cursor. What a layer's feed is doing (Stale, Unavailable, Enabling) is a word under its name, never its text                                                                            | `src/ui/styles/toggle.css`                                    |
| `UiSwitch`                             | on/off for a setting that changes how the app behaves: a `role="switch"` button drawn as a 30 by 16 px pill track whose knob slides to the end while it is on, with the state in `aria-checked`                                                                                                                                                                                                                                           | `src/ui/styles/switch.css`                                    |
| `UiDialog`                             | none: a native modal `<dialog>`; the site's feature class or inline style draws it                                                                                                                                                                                                                                                                                                                                                        | —                                                             |
| `UiIcon`                               | the one icon system: a Material Symbols (outlined) glyph by name, `aria-hidden`, sized by `size` or, with `:size="null"`, by the stylesheet. Every icon in the app is one: a layer's `icon` and a Data Library entry's `icon` are glyph names, and no view draws an emoji or a text symbol as an icon. The name must be in `index.html`'s `icon_names` (`src/ui/kit/icons.test.mjs` pins all of it, with the few marks that stay and why) | `src/ui/styles/kit.css`                                       |
| `UiChip`                               | the read-only chip (a 16px squared label in the mono face, the shape and type the pressable chip shares; `chip.css` draws the capitals, so write the text in sentence case); `selected` wears the selected look                                                                                                                                                                                                                           | `src/ui/styles/chip.css`                                      |
| `UiEmpty`                              | the one-line empty state (dim mono text), its hint on a line below                                                                                                                                                                                                                                                                                                                                                                        | `src/ui/styles/empty-state.css`                               |
| `UiBadge`                              | the read-only badge (`gev-status-badge`)                                                                                                                                                                                                                                                                                                                                                                                                  | `src/ui/styles/status-badge.css`                              |
| `UiSegmented`                          | the segmented control (`gev-segmented`, `gev-segment`); the checked segment wears the selected look, its outline drawn inside the shared frame                                                                                                                                                                                                                                                                                            | `src/ui/styles/segmented-control.css`                         |

Three meanings have three looks, each defined once in the kit
(`src/ui/kit/looks.test.mjs`):

- **The main action** of a view is filled with the accent: `UiButton`
  `variant="primary"`, at most one in a view (Capture shot in Authoring; the
  card's Cockpit, Bridge view or Orbital view, else Follow or Fly to; Browse
  stories in the first-visit popup; Play story on the picked story; Send in
  chat; Save keys in the keys dialog and Enter Keyhole in the welcome). Every
  other action is an ordinary one, and no feature class fills a control with
  the accent on its own.
- **Selected**, the option chosen among several and a state a button holds,
  is a cyan outline with a tint: the three tokens of
  `src/ui/styles/selected.css` (`--selected-text`, `--selected-border`,
  `--selected-fill`). The checked segment, the selected tab, the pressed chip
  or look tile, the chosen shot or list row, the open rail item, and a button
  that shows a state (Following, Pinned, Live on the timeline, a playing
  transport) take their colours from the tokens and nowhere else: never a
  fill, never an orange. A rule for such a state (an ARIA state, or a state
  class such as `.active` or `.is-on`) that writes a cyan or an orange of its
  own fails the guard; the few that stay are named there with their reason.
- **On** is the kit's toggle or, for a setting that changes how the app
  behaves, its sliding switch (`UiToggle` and `UiSwitch`, below).

A pressed action button wears the selected look, a pressed icon button looks
as a hovered one does (a compact action's quieter hover is for an unpressed
button), and a disabled one dims and ignores hover and press. `tone` is `accent` or `danger`, and
`size` names a height, corners and label type on the ghost, action and
primary variants (a chip has its own sizes, and an icon button is always the
small one). Every button in the four side panels (Data Layers,
Visual, Tools, Authoring) names one, and no stylesheet but
`button-size.css` gives such a button a height, a corner or a font: a
feature class places it (width, side padding, grid cell) and draws its
surface. `src/ui/kit/buttons.test.mjs` pins it, with the controls left out
by name (the layer ON/OFF toggle, the AUTO marker, the section markers, a
layer row's list lines); a control in those panels also inherits the app font, never the
browser's. Each look's resting rule
selects one kit class; the button, chip and empty-state skins load before the
feature stylesheets that restyle them, so a feature class still wins. A chip
is the exception: a feature class places it or keys it with a colour, and no
stylesheet but `chip.css` sets a chip's height, corners, font or case
(`src/ui/kit/chips.test.mjs` pins it, with the chip groups that wear the
kit: map sources, scene tags, the Radio and Cameras filters, Stories'
topics, Context's tabs and the layer filters). The badge and
segmented skins are the stylesheets their Core classes always used. A
converted control keeps its own classes beside the kit's.
`src/ui/kit/kitStyles.test.mjs` pins these rules.
`UiPanel` takes a `title`, slots and `v-model:collapsed`, but its
`collapsed` drives only the button and `ui-panel--collapsed`: the root's
`collapsed` class, which hides the body, is drawn at once by `v-panel-state`
from the panel chrome store, and there is no `closable`, since a rail closes Core's panels.

Every panel has one header, `UiPanelHeader` (`src/ui/kit/headers.test.mjs`):
the same height (32px), title type, button size and order, title · the
panel's own actions · placement · collapse · close. Its buttons are the kit's
small glyph button (24px, 6px corners: the size that sits in a 32px bar with
the 20px and 24px controls of the rows under it): a panel's own actions are
`UiButton variant="icon"`, and one that holds a state wears the selected
look. Data Layers, Utilities, Authoring, Context, Live and Station draw it
through `UiPanel`; Visual, its style parameters and Chat use it directly.

- **Placement** (`UiPanelEdge`) moves that side's panels over their rail, to
  the screen edge, and back. Its glyph turns a quarter while the panels are
  over the rail (a short transition, none with `prefers-reduced-motion`), its
  `aria-pressed` and its label say the mode, and the choice is kept
  (`gev.panelEdge`).
- **Collapse** (`UiCollapseButton`, a minus on every panel) closes the panel
  completely, exactly as its rail icon does: both go through PanelChrome's
  one open state (`setPanelCollapsed`, kept as
  `godsEyeView.v6.panelCollapsed.{id}`), and the rail icon opens it again.
  Where a layout still shows a collapsed panel (Live, Station, the style
  parameters, the cockpit cards, Chat's and Voice's minimise) the same
  button shows a plus and opens it. Radio's "Tuner and volume" disclosure
  keeps a chevron of its own (`radio-fold__chevron`).
- **Close** is `UiCloseButton`; a panel a rail closes has none.

The cockpit cards and the voice panel keep their own header frame (a kicker
over the title; a tab bar) with the kit's buttons in it; the guard names them.

**Visual** is the one name of the look and overlay panel: `VISUAL` on the
main page's rail and header (`panelRailCatalog.js`, `DisplayPanel.vue`) and
in Cockpit, whose rail item and panel (`CockpitUtilityControls.vue`) take
their name and icon from the same catalog entry. "Display" is a name in code
only (`DisplayPanel`, the `gev-display` store, `cockpit-display-panel`).
Cockpit's Visual panel is not a second set of controls: it shows the main
panel's own groups, teleported into its slots (the look tiles, HUD,
Detection, the style parameters, 3D), so each control looks and answers the
same in both places.

**One look picker**: the six tiles (`VisualLooks.vue`), at the top of Visual
and of Cockpit's Visual panel. A pick, or a tile's key (1–6, shown in a key
box on the tile), goes to `VisualSettings.setStyle`, which sets
the map's look and, in Cockpit, the look on the screen with it, so it stays
after Exit Cockpit. The tiles show whichever
is on the screen (`gev-cockpit`'s `vision.style` in Cockpit). The Cockpit HUD
has no Prev / Current / Next switcher.

**One key hint**: a keyboard shortcut is shown in a `UiKbd`, beside the word
for what it does or on the control it presses: the Omnibar's ⌘K (Ctrl K
off a Mac), a search field's `/`, a look tile's number, Esc on Cockpit's
exit button, the Cockpit's view keys (`+` `−` zoom, the arrows, Home), the
guide's Esc. A control a key presses also carries `aria-keyshortcuts`, and
its key box is then `aria-hidden`. A touch screen hides the boxes. No
template writes a key as plain text ("ESC EXIT") or as a `<kbd>` of its own,
and no stylesheet restyles a key box; `src/ui/kit/keys.test.mjs` fails on
either, and when a message names the panel Display. A key named inside a
sentence that is a tip or a status (a `title`, "Esc cancels") stays text.

**Tap areas** (`src/ui/styles/tap-area.css`): on a touch screen
(`@media (pointer: coarse)`) every control answers a finger over at least
32px each way (`--tap-area`), and a panel header's glyph buttons over 44px
of height (`--tap-area-roomy`). The drawn control keeps its size; with a
mouse nothing changes.

- A button (every `UiButton`, so a toggle, a pressable chip, the close and
  collapse buttons; a rail item; the panel edge switch; a chip that is a
  link) gets the area as an invisible `::after`, centred on it and never
  smaller than it. A button's `::after` is therefore the kit's: a feature
  that draws with it (the logo's radio waves, the attribution trigger's own
  area) or keeps a button's position static (the dock's voice and chat
  buttons) is left out of the kit rule by name.
- A segment (its frame clips), a dropdown, a search box and a slider cannot
  take the area that way: on a touch screen they are 32px tall themselves,
  and the slider's handle is 18px.
- Where controls sit closer together than their areas, the place gives them
  room for a coarse pointer only (a row gap, a taller row): the map source
  chips, a scene's shot rows, the nearby rows, the chat suggestions,
  and a scene's tag chips. A link in running text (the data attribution
  list) takes the area as padding on the link itself, which adds no height
  to its line, so the text keeps its size and line height. The keys dialog's
  Get key is a chip that is a link, so its area is the kit's.
  `src/ui/kit/taps.test.mjs` fails when the kit's area drops under 32px, when
  a stylesheet sizes a control, or sets its area, under it for a coarse
  pointer (the named exceptions are in the test), or when a feature claims a
  button's `::after` without being named in the kit rule.

**A dialog is open** is one signal (`src/ui/openDialogs.js`): `dialogOpen`,
and the root class `dialog-open`, are on while the page has a native
`<dialog>` that is open (a `UiDialog`) or a rendered `dialog` or
`alertdialog` (Keys, attribution, Welcome or a confirmation). A confirmation
inside a closed phone sheet should release the guard. It reads the page, so a
dialog needs no code to take part. The Stories first-visit card
(`StoriesView.vue`) gives way to it. Until a person has seen the card it
waits: it never opens over a dialog (the welcome too) and appears once none
is open. Once seen, a dialog that opens closes it for the rest of the
visit; it does not come back when the dialog closes, and it is not marked
read, so the next visit shows it again. On a
desktop page the card moves inward from Stories to clear the clock and open
drawers. On a phone it sits above the raised search bar and gives way to
sheets, search results, the assistant and the keyboard.
`UiSegmented` adds `keyboard` (`none`, `arrows`, or `radio` with
Home and End), since each of Core's groups keeps its own keyboard policy, and
`itemClass`/`activeClass` for Core's segment classes. A key moves focus at
once and asks for a change only when it lands on another option. Every
segmented group in Core is a `UiSegmented`; the old `segmentedControl.js`
adapter is gone.
No view hand-writes a control the kit has: every button in an SFC outside
the kit is a `UiButton`, `UiCloseButton` or another kit control, every
Material Symbols glyph a `UiIcon`, every checkbox a `UiCheckbox`, every
on/off a `UiToggle` or a `UiSwitch`, every select a `UiSelect`, and every range a `UiSlider` except the radio
tuner's and the world timeline's, for the reasons given below. No module
outside the kit, and no SFC's script, builds a button, select, field or
Material glyph in script or writes one as markup in a string, apart from
the globe panel's standalone page (`src/tools/globePanel.js`), plain HTML
a host serves with no Vue or kit, whose Expand and Open buttons are
written as markup (`src/ui/kit/viewControls.test.mjs` pins all of it).
The native fields left are the text, number, password and file inputs
and the two text areas (the chat's message box and the scene dialog's
multiline field) the kit has no control for, and the search fields whose
surfaces this document names. The scene dialog's single-line field takes
its type from its caller, which passes text-like types only.
`UiButton` adds `pressedClass`, Core's class on a pressed toggle (most use
`active`); its pressed classes toggle through `classList`, so a class other
code adds (a voice highlight) survives a press. Every pressed toggle (a
control with `aria-pressed`) in the views is a `UiButton` with `pressed`
except Explore's story cards, which keep their own `aria-pressed` since
they are `role="button"` elements, not buttons
(`src/ui/kit/viewControls.test.mjs` pins it). Where the
converted buttons draw Material symbols (the tilt-map button, the Context
header's search and expand, the imported files' row actions and the rail
chips' icons), the glyphs are `UiIcon`s with `:size="null"`, so the site
rules still size them. Core's pressable chips and pills (the rail cards'
chips and action chips, Recent Imagery's day chips, Swap and Zoom in, map
sources, cities and places, the view context's place and layer chips and
the key setup chip) are `UiButton`s too. `UiChip` is a non-interactive
label chip, used by the voice card.
header's search and expand, Draw, Import, the imported files' and drawn
shapes' row actions and the rail chips' icons), the glyphs are `UiIcon`s
with `:size="null"`, so the site rules still size them. Core's pressable
chips and pills (the rail cards' chips and action chips, Recent Imagery's
day chips, Swap and Zoom in, map sources, cities and places, and the view
context's place and layer chips) are `UiButton`s too; the key setup chip
is still a plain button. `UiChip`
is a non-interactive label chip, used by the voice card.
The single-screen welcome uses a primary Enter Keyhole button that stays
focusable while busy, a UiCheckbox for the saved preference and a UiChip
for the Cinematic badge. The preview globe and callouts stay inline SVG.
Every button in the Stories views (the Stories entry and its popup and
toast, Explore, the Story screen, its header, rail, timeline and context
panel) is a ghost `UiButton`. Explore's topic chips and map pins, the
Story screen's Context button and the timeline's Expand map are pressed
toggles, with no pressed class since their skins read `aria-pressed`;
Explore's story cards are `role="button"` elements and keep their own
`aria-pressed`. Their glyphs are inline SVG drawn for Stories, which no
Material symbol the page loads draws the same, so they stay SVG. The three
search fields (Explore's two and the Story context sheet's story search, a
combobox through `inputAttrs`, with its voice button in the slot) are
`UiSearchField`s, Explore's with the `/` key box and the kit's clear
button; Explore's sort is a small `UiSelect`, and its filter options show
the kit's checkbox.
Every button in the Cockpit HUD (`CockpitView` and its panels: Look ahead, the view switcher's Reset and Exit, the utility
strip's launchers, collapse buttons, Radio transport and desktop rail, the
briefing card's paging, Auto, collapse and page tabs, the Contact card's
navigation, collapse and Weather, a signal row's target, the orbital
view's TLE, Nadir, zoom and Sensor, and the bridge radar's range) is a
ghost `UiButton` that keeps its id and classes, so the Cockpit
controller's listeners and the cockpit stylesheets still find it. Radio's
Enable (with `active`), Auto and Weather are pressed toggles; the
disclosures keep `aria-expanded` and the page tabs `aria-current`. Its
glyphs (the rim pointers, the reticle, the heading caret, the chevrons and
panel glyphs, the contact and route arrows) are `UiIcon`s with
`:size="null"`; the heading caret's rule reads
`.cockpit-compass .cockpit-heading-caret`, so it still outranks the kit's
`.ui-icon`, which loads after cockpit.css.
The Radio volume is a `UiSlider`.
The Omnibar's mic (a pressed toggle with `active`) and its suggestion
strip's chips (options, so `aria-current` rather than `pressed`) are
ghost `UiButton`s, and its search, row and chip glyphs are `UiIcon`s with
`:size="null"`, so its own rules still size them.
The mic's and the chat row's glyphs stay inline SVG, since no Material
symbol the page loads draws them. Its field is its own combobox in its own
larger frame (the mic, the chat button and the orbiting edge live in it)
rather than a `UiSearchField`, and wears the kit's search input
(`ui-search-field__input`) and the kit's key box (`UiKbd`), so its type and
its ⌘K hint are the shared ones.
The Visual panel's buttons (its presets and map sources, HUD, Sonar,
Detection, 3D, Clean UI, Celestial, Bloom, Sharpen and Reset to default) are
ghost `UiButton`s. HUD, Sonar, 3D, Celestial, Bloom and Sharpen are
pressed toggles with `active` as their pressed class; Detection sets its own
`active` and `panoptic` classes, and Clean UI is not a pressed toggle (its
owner marks it `active`). The panel's Scope, Celestial,
sky, application-row and Reset glyphs are `UiIcon`s with `:size="null"`, so
the panel's rules still size them.
The toggles' other glyphs (◎ ▣ ✈ □ ✨ 🔍) and the presets' style glyphs
are text characters, not Material symbols, and stay plain spans.
The entity card's buttons are ghost `UiButton`s: its preview switch
(Photos, Route, 3D, Cockpit view, Map, and Play or Pause) holds pressed
toggles with `active`, Follow and Pin are ones with `entity-card__action--on`,
and the cockpit entry, Fly to and Ask GEV are plain buttons; so are the
camera preview's bigger-view button and the nearby lists' rows (`SpotConditions`, which the
context view shows too). Their glyphs are `UiIcon`s with `:size="null"`,
so entity-card.css and spot-conditions.css still size them.
Ask GEV's chat bubble stays inline SVG, since no Material symbol the page
loads draws it.
The command dock holds the voice control, whose buttons are its own.
The Context panel's buttons (its tabs and a card's actions, the cockpit
entry among them, beside the header's search and expand) are ghost
`UiButton`s; the tabs are `role="tab"` controls, chosen through `aria-selected` with their own
`active` class rather than `pressed`. The view context it shows while
nothing is picked (a worldwide tile that turns a layer on, an item's row,
the place and layer chips and Ask GEV) is on the kit too, and the glyphs of
all three are `UiIcon`s with `:size="null"`, so their site rules still size
them; an item's motion glyph keeps `role="img"` and its name, with the
kit's `aria-hidden` taken off.
Ask GEV's chat bubble stays inline SVG.
The Layer Finder's buttons (Search, Filter, the filter menu's Status and
Category options and the bar's two clear chips) are ghost `UiButton`s.
Search and the options are pressed toggles; the options' pressed class is
`active`, while Search keeps its own `active` binding, which also stays on
while a query is typed. The Filter button opens a disclosure and carries
`aria-expanded`, not `aria-pressed`. Every glyph its own template draws is
a `UiIcon` with `:size="null"`, so `layer-finder.css` still sizes them;
the search field's magnifier is `UiSearchField`'s own span.
The Space Missions list's buttons in Context (a mission's roster row, and
the selected mission's Replay, the replay's pause, Fly to and Pin), Radio's
in Context (the station list's Play or Pause, Fly to, Pin, tag chips and
rows, the fold's PREV, PLAY, NEXT and STOP, the volume's speaker and the
mini player's), the Local SDR card's (Connect, Locate, Change device, FM,
ADS-B, Tune and the two seeks) and the key setup's (the POWER UP chip, a
key's REMOVE, the voice auth toggle and SAVE KEYS) are ghost `UiButton`s.
The card's Connect, FM and ADS-B are pressed toggles with `active`; PLAY
and Locate keep their own `active` class without `aria-pressed`, since
their words say what they will do or have done. The chip's bolt is a
`UiIcon` with `:size="null"`, so provider-settings.css still sizes it.
The card's FM frequency stays a native number field, which the kit has no
control for, and the replay's pause, the roster's chevron and the compass
arrows are text characters, not Material symbols.
Tools' Draw and Import are on the kit. Draw (a pressed toggle with
`active`), Clear and Import are ghost `UiButton`s, their glyphs `UiIcon`s
with `pp-icon` and `:size="null"`. Draw's five colour swatches, in the
toolbar and in a drawn shape's row, are ghost `UiButton`s with
`role="radio"`: they say they are chosen with `aria-checked` and their own
`active` class, never `aria-pressed`. A drawn shape's row (its swatch,
show/hide, the application's row actions and fly to, beside its remove
`UiCloseButton`) is on the kit too, its glyphs `UiIcon`s with
`:size="null"`, so `controls.css` still sizes them; show/hide says what it
does in its name (Show …, Hide …) rather than being pressed. The Street
Level panel's controls already were kit controls; its EXPAND ⤢ ⤡ and its
errors' ⚠ are text characters and stay text.
The AI chat panel's and the voice control's buttons are ghost
`UiButton`s: the chat's Settings, quick prompts, attachment removes,
Attach layer, Attach a file, Expand conversation, command suggestions,
Expand chat, Add attachment and Send (a submit button that turns into
Stop reply), and the voice control's Open AI chat, Back to chat, Back to
voice, its Preview and Settings tabs and the error tray's DISMISS, beside
the tier button, the mic and the dock and minimize buttons, which already
were. The tier button and dock are pressed toggles; the mic is one only
while its owner has a state for it; the tabs keep `role="tab"` and
`aria-selected`. DISMISS is a text button, not a cross, so it is not a
`UiCloseButton`. The Settings and tab glyphs are `UiIcon`s with
`:size="null"`, so voice-cost.css and voice-card.css still size them.
The chat bubble, globe, attach, send and stop, expand and Back glyphs stay
inline SVG, since no Material symbol the page loads draws them the same, and
the message box, file picker and inactivity minutes stay native fields,
which the kit has none of. The voice modules build no controls in script.
The small surfaces' buttons are ghost `UiButton`s: the locale picker's
button, the phone tab bar's tabs, the globe actions' Clear, Share, Reset
and north-up compass, the imagery divider's handle, the scene sharing
dialog's buttons, the layer group index's ticks, the title logo, Exit
clean view, the HUD's cockpit entry, a News card's face, a rail card's
header, a layer row's toggle, the credits line's Data attribution and the
camera calibration chips. None is a pressed toggle; the disclosures keep
`aria-expanded`. Their Material glyphs (the tabs', the globe actions', the
compass needle, the cockpit entry's and the celestial ring's sun and moon)
are `UiIcon`s with `:size="null"`, so the site rules still size them. The
locale picker's globe, caret and check and a News card's category icon stay
inline SVG. The Omnibar guide draws the extra rings of a step with several
targets in its template, as many as `view.subRings` says, rather than
building them in script; the Omnibar's one other `material-symbols-outlined`
is a stylesheet selector, and the layer disclosure only names a button in a
comment.
The Street Level photo viewer of KartaView and Panoramax (the photo, the
panorama canvas and the ‹ › buttons) is `StreetLevelPhotoViewer`, drawn from
what the photo viewer presents rather than built in script. Its ‹ and › are
ghost `UiButton`s, not pressed toggles, whose glyphs are text characters;
the viewer builds no element, and the street-level layer it belongs to needs
no Vue.
The notice the God's Eye View panel page shows when it loses its
3D graphics (`#status`, in `src/app/globePanelRuntime.js`) stays built in
script: that script is sent to the host as source text and runs in the
host's panel page before the app loads, so it can import nothing.
The Bhote Koshi reconstruction panel's buttons (previous and next beat,
Play, Play scene, Cinematic, Full story, Open original, Lower gorge, the
field reports and Open public map) are ghost `UiButton`s that keep their
`data-action` hooks. Cinematic is a pressed toggle with no pressed class,
since bhote-koshi.css reads its `aria-pressed`: the event layer presents
its state as the record's `pressed`, which the panel passes to the
button, instead of writing an `aria-pressed` attribute. The ‹ and ›
arrows are text characters. The event's embedded media cards (each
anchored witness clip's frame, leader line, title, status and original
link, and the hidden YouTube preload) are drawn by
`BhoteKoshiMediaCards`, which `src/data/bhoteKoshiEmbeddedMedia.js`
renders into its overlay root with `h()` and `render()` on every change,
words again on a locale change, and places after each frame; they hold
no control, and the original link stays a link. The script still builds
the provider SDKs' script and preconnect tags, the overlay root, and the
Facebook player node: that node is warmed hidden before its card exists
and carried, loaded, into the card's player, where the SDK replaces its
contents, so a template could only rebuild it and reload the player; the
X post is likewise built by its SDK inside the player.
`UiSelect` renders the bare native select (Core's labels sit outside it or
come as an `aria-label`) with `v-model`, `options` and `disabled`;
options that carry their own attributes come through the slot, a caller's
`@change` still reaches the select, and `hold` works as in `UiSlider`.
It wears `ui-select`, the one dropdown look, at the regular height or, with
`size="small"`, the small one (the Visual, timeline, layer period, SDR and
Stories sort rows).
Without `hold`, a select takes its model back after its own change renders,
so a pick its owner refuses goes back; an owner that answers later (the SDR
gain) takes `hold`. A layer row's range ends are repainted on a later frame
and may come back reordered (a start picked after the end swaps them), so
they take a plain `value` instead of a model: a pick stays until the owner
publishes a different value, which shows at once, focused or not
(`src/ui/layerPanel/rowRange.test.mjs`). Every select in the views is a
`UiSelect` (`src/ui/kit/viewControls.test.mjs` pins it).
`UiBadge` takes a `tone` and carries Core's `gev-status-badge`; its
density variants and colours stay caller classes, and it renders the CCTV
source and calibration badges and the rail card badges. `UiEmpty` takes
a `title` and `hint`, but Core's empty states are one line, so the title
is the text itself rather than a bold heading; the News feed, Scene shot
list, mission roster and imagery strip use it. The locale picker's and the mission tables'
empty rows stay a paragraph and table cells.
`UiCloseButton` is the one close button: the kit's small glyph button with
the close symbol, a required `label` and no tip unless the site passes a
`title`. Attributes and classes pass through, so each site keeps its id and
hooks, and a feature class places it (a corner, a margin), but it has one
size and one look: no stylesheet outside the kit sizes, boxes or colours it,
(a search field's clear alone is bare, since the field's frame is its box),
and a rule for every `button` of a card leaves the kit's glyph buttons out
(`src/ui/kit/headers.test.mjs`). Every close, dismiss, clear and unpin in the
views is one (`src/ui/kit/viewControls.test.mjs` pins it, for a bare × or one
in a span) except an imported file's Remove, one of the row's icon
`UiButton`s (show or hide, fly to, remove) that draw the icon the file
import names for each. The Story context sheet's Close is a text button, a
plain `UiButton`. On a touch screen it keeps its size and takes a larger
tap area around it (below). It takes no size and no look from its caller:
a dialog's close, which `UiDialogHeader` draws, is the same 24px button.
`UiSearchField` takes `v-model`, a required `label` (the input's
accessible name), `placeholder`, `size` and `tag` (`div`, given
`role="search"` by the site, or `label`); attributes and classes go to the
frame, and `inputId`, `inputClass`, `autocomplete`, `spellcheck` and
`inputAttrs` (a combobox's role and state, a key handler) to the input. With
`clearLabel` it shows a `UiCloseButton` (`clearClass`, its label as its tip)
while text is typed, which empties the field and focuses the input again;
`shortcut` shows the key that focuses the field in a key box (`UiKbd`) while it is
empty and unfocused (the site owns the shortcut), and the default slot
follows, for a button that belongs in the field. Escape is emitted with its
event and, where the site listens for it, stops at the input, so a site that
also keeps the browser from clearing the field prevents it there; `focus()`
focuses the input. Every search box is one: the Context search, the Layer
Finder's, the Data Library's, the locale picker's combobox and Stories'
three; the Omnibar keeps its frame and wears the input and the key box.
Every search box, dropdown and checkbox has the kit's one look, and no other
stylesheet gives one a height, corners, a font or an arrow of its own
(`src/ui/kit/fields.test.mjs` pins it, with the few rules left and why).
`UiCheckbox` is a `<label>` wrapping a native `<input type="checkbox">` and
its default slot; `trailing` puts the box after the words, as the Visual
panel's rows have it. It takes `v-model` (the change emits the checked state)
and emits `change` with its event; without a `modelValue` the box keeps
whatever is ticked, as the welcome card's "Don't show this again" is, whose
owner puts a refused save back itself. `restore` puts the box back to
`modelValue` once a change has rendered without the owner taking it, so the
voice panel's quick commands and Voice Preview show the applied value after
a refused change. Attributes and classes go to the label; `inputId` and
`inputAttrs` (such as `aria-describedby` or a data hook) to the box. A
checkbox picks what a list shows or records a choice in a dialog: the Data
Library's filter and the welcome card's box are `UiCheckbox`es. Choices to
switch on and off together, such as Story Explore's filter options and
topics, are pressable chips. A setting that
is on or off is a `UiToggle` or a `UiSwitch`, never a checkbox. Its kit rules hold the
centred row and the one drawn box.
On/off has two controls, and what turning it on does picks between them:

- it shows something on the map or the screen, or plays it: `UiToggle`, a
  button that reads ON or OFF;
- it changes how the app behaves: `UiSwitch`, a sliding switch. There are six:
  Smart layers, Hop between cameras, the Cockpit briefing's automatic page
  cycling, Draw, a workflow's yes/no options and the local receiver's AMP.

A checkbox picks items from a list or records a choice in a dialog, and a
pressable chip filters a list.

`UiSwitch` is a `role="switch"` button whose `aria-checked` shows the state
and whose knob slides across a pill track. It takes `checked` (or `v-model`)
and `label`, and emits `change` with the state asked for, showing the new one
only once its owner passes it. `UiToggle` is a `UiButton` at the `compact` size that
reads ON or OFF (translated) and carries the state in `aria-pressed`;
`label` is its accessible name, which says what it switches. A click emits
`click` and `change` with the state asked for, and the toggle keeps showing
`pressed` until its owner passes the new one, so a refused change never
shows. It draws three states (`src/ui/styles/toggle.css`): off, a bright
label and border that read as a button to press; on, the accent; and
disabled, dimmed with a not-allowed cursor, which a toggle that must keep
keyboard focus says with `aria-disabled` (and `aria-busy` while it works). A
disabled action button dims and takes the same cursor, so it never reads as
a button that is off. The toggles are:

- a Data Layers row's toggle (`LayerRows.vue`). What its feed or lifecycle
  is doing is a word in the line under the name (`data-toggle-status`: Loading,
  Stale, Partial, Fallback, Degraded, Unavailable, Enabling, Disabling,
  Uncertain, or the age of data that stopped updating), amber, orange or red
  as the old button was and grey for an age, so a row that is on but
  unavailable shows both. The row icon keeps taking the toggle's
  state and the feed's colour;
- the Visual panel's rows (HUD, Sonar, the detection density, 3D, Scope,
  Clean UI, Celestial, the sky rows, the groups the application adds, Bloom,
  Sharpen). A row is `PanelToggleRow`: an icon and a name in a
  `<label class="pp-row">` with the toggle at its end (`as-switch` makes it
  the sliding switch, for Tools' Draw), so a click
  anywhere on the row presses it. Cockpit's Visual panel borrows the same
  rows. No row is a coloured bar, and Dense has no green of its own;
- whether an imported file shows (`GeoImport.vue`), a rail card's toggle
  row (the air-quality card's stations), the camera tools' Projection
  and Coverage, Cockpit's weather effects and Radio, and the voice settings'
  two preferences.

`src/ui/kit/toggles.test.mjs` pins the rule: it names every switch with its
reason, no view draws a switch of its own or writes its own
ON/OFF words or a checkbox for a setting, a toggle is never handed text, and
no stylesheet gives one a height, corners, type or colours of its own
(`src/ui/kit/UiToggle.test.mjs` covers the component).
`UiDialog` is a native `<dialog>` its owner opens and closes with `open`:
true opens it with `showModal()` (on mount, for one mounted open), false
closes it, and unmounting closes it. Each change is applied once the content
has rendered and then emitted as `opened` or `closed`, so the Data Library
focuses its search field on open and returns focus to Browse on close.
Escape's `cancel` is prevented and emitted as `dismiss`, so the owner
decides; `backdropDismiss` makes a click on the dialog itself, outside its
content, a `dismiss` too. When the browser closes the dialog on its own
while `open` is still true (an Escape the page may not cancel),
`browserClose` tells the owner; closing on unmount reports nothing. A DOM
without `showModal()` leaves it closed rather than failing. Attributes,
classes, styles and listeners go to the dialog, and `element` is exposed.
The Data Library and the scene sharing dialogs are `UiDialog`s
(`src/ui/kit/dialogs.test.mjs` pins it); the panels drawn as
`role="dialog"` (key setup, the welcome launcher, the CCTV popup, Story
Explore's filter, the credits, the Omnibar guide's callout) and the render
failure's `alertdialog` are
other controls. The two dialogs share no declarations, so it has no kit
rules.

**Core's four dialogs share one frame** (`src/ui/styles/dialog.css`,
`src/ui/kit/dialogs.test.mjs`). Data Library, key setup, attribution and the
welcome use `.ui-dialog-frame` and `UiDialogHeader`. The header provides
the labelled title, an optional extra slot and a UiCloseButton with a 44px
touch target. Each owner handles the close event and restores focus.
The welcome and key setup use a wrapping `.ui-dialog-footer` with one
primary action. On phones each provider's fields stack above its actions
and the rows scroll between the header and Save keys.

`UiSlider` keeps the native range input rather than drawing a
`role="slider"` track, so Core's keyboard, form behaviour and styling stay;
it takes `v-model`, `min`, `max`, `step` and `disabled`, emits a
number, and adds `hold` (never rewrite a focused handle, and take the model
back on blur) and `unstyled` (the browser's own range, as Bhote Koshi's
are, without Core's slider surface). A caller's own input, change and blur
handlers still reach the input, and a null model leaves it as it is. It is
a functional render-function component, so the portable `./ui/input` rows
use it without a component compiler. Every range in the views is a
`UiSlider` except two. The radio tuner's owner moves the handle back to the
selected station on a drag's first input without changing the slot, which
a functional component would not render again. The world timeline's
scrubber is a bare range inside its own gesture track: its `step="any"`
bounds follow the zoomed view, and a pinch puts the input back on the
handle itself.

Controls share one skin, so every panel reads the same. Every scrolling
surface carries the kit's `.ui-scroll`, which draws the thin
themed scrollbar from `--scroll-thumb` and `--scroll-track`, and Cockpit's HUD windows keep their accent tint. A
surface without it would draw the platform's light scrollbar, because the
page declares no dark `color-scheme`. Dropdowns are the kit's `UiSelect`
(`.ui-select`), which draws its own chevron in place of the platform's arrow;
number fields are `.gev-field`, which keeps native spinners dark; ranges are `.gev-quantitative-slider`, with
a feature supplying only its accent.

`t()` is reactive only while the locale is bound to a ref (the app binds
it to vue-i18n's). Words a view passes to a kit component as a prop
(`UiCloseButton`'s `label`) follow the view's render at once. Words and
props read in a kit component's slot follow a tick later, in the child's
own update, and never when the locale is unbound; a slot that reads a
`v-for` variable is already redrawn with its view. A view whose owner
patches synchronously and reads the result at once (a News card, a rail
card, the credits line, the Omnibar guide's buttons) gives such a slot
under a named condition that is always true
(`<template v-if="redrawWithView" #default>`): Vue redraws a conditional
slot whenever its view is drawn.

## Phases

1. **Foundation.** Vue, Pinia and the Vite Vue plugin join the browser build
   (`build/vite.js`, so host applications receive them too). One Vue runtime is
   created by the shell (`src/ui/vueRuntime.js`) with one Pinia instance that
   every view shares; disposing the shell unmounts them. Stores are added
   when a view needs one, mirroring state an owner already publishes, so
   there is never a second owner of the same state.
2. **Rail.** `PanelChrome` enforces one panel per side; the panel store
   mirrors each side's panels and the rail renders from it. The rail panels
   are `RailPanel`s: the kit's `UiPanel` drawing Core's panel markup, bound to the `gev-panel-chrome`
   store, with their titles rendered by `t()` rather than `data-i18n`. Each panel's
   collapse button renders the open state PanelChrome presents to the
   `gev-panel-chrome` store, and its clicks call it there. Each panel's
   root draws its own state from there too (`v-panel-state`: `collapsed`,
   `layout-auto-collapsed`, `accordion-collapsed`): PanelChrome, the rails
   and the accordion present
   it rather than writing classes. The directive applies it in a synchronous
   watcher, not on Vue's next render, because the rails measure a panel in
   the same task that opens or closes it. PanelChrome and its preference
   restore, and the phone shell, read a panel's state back from the store
   (`_shownPanel`; the markup's classes before its first presentation), so
   once a panel is presented a class written outside the store no longer
   counts. The rails and the accordion, which act within the same task as a
   layout, read the classes the directive has just drawn. Done.
3. **Panels.** Each template and its wiring become a component, keeping ids,
   classes and CSS; text a template renders with `t()` drops its `data-i18n`
   marker. The page places each view with a
   `.gev-view` host (`display: contents`), and `mountApplicationViews()`
   (`src/ui/views/index.js`) renders the view into it before the page is
   translated and wired. `createApplication()` calls it too, removing the
   hosts of any views its `omitViews` names. Views belong to the page and are
   unmounted only when a later call omits them. The loading screen is static markup in the page so it
   paints before any script runs. Markup
   tests read `renderApplicationHtml()` from `src/testSupport`, which renders
   the views on the server. Templates compile with Vue's `preserve`
   whitespace, which keeps the whitespace between elements as a single
   space, so a view renders as its template did; no view markup sits under a
   `white-space: pre` rule. Application views (`src/ui/views/*View.vue`) are
   kept out of Prettier; other components are formatted with strict
   whitespace sensitivity, so their source spacing is what renders. The
   markup has moved, unchanged:
   every template except the loading screen is a view.

   Next each view takes over its wiring: markup an owner builds with
   `createElement` becomes component markup that renders from a Pinia store
   the owner publishes to, and user actions come back to the owner through
   the store, so the owner keeps every decision. Component text uses
   `t()`, which follows the locale as the view renders; the views carry no
   `data-i18n*` markers, which `npm run i18n` rejects in a template. Shared
   builders become components first; the rail cards and card blocks
   (`src/ui/rail/`) are components the panels mount directly. A control
   that moves between panels can keep one mounted tree in a Teleport
   (Radio's tuner fold and the Cameras list in `ContextView.vue`).

   Order: Scenes (done: `SceneOptions` and `SceneShotList` over the
   `gev-scenes` store; the panel's buttons, status line, progress bar and
   the runtime chip render the panel SceneControls presents there, and the
   buttons and file chooser call its actions), Weather (Inspect shows readings and Data
   Layers holds product controls), Recent imagery (done: `RecentImageryReadout`
   and its day cards),
   Street level (done: the standalone panel is retired; `StreetLevelViewer`
   renders the open photo from the `gev-street-level` store that
   `StreetLevelControls` publishes to, and Context moves it onto the photo's
   card (`StreetViewHero`) or the dock, while the filters render on the
   layer's Data Layers row; the controls keep their listeners, EXPAND, focus and
   resizing; `StreetLevelPhotoViewer` teleports the photo viewer into its host
   KartaView and Panoramax mount there, which `createPhotoViewer()`
   presents through the layer's `subscribePhotoViewer()` and the
   application shell publishes to the `gev-street-level-photo` store, so
   the portable `./layers/street-level` entries need no Vue; the viewer
   keeps every decision, the photo loading, keys, drag and zoom, and draws
   its panorama on the canvas the view hands back, a fresh one after a lost
   WebGL context; each mount and canvas is keyed, so no viewer reuses
   another's elements, and of two viewers mounting at once only the later
   is drawn while the earlier one's mount closes; with no view
   subscribed, as when the layer runs without the application shell, a
   KartaView or Panoramax photo cannot mount),
   CCTV (done: the standalone panel and its camera picker are retired;
   `CctvTools` renders Context's Camera settings tab from the `gev-cctv`
   store, including the inline pose editor and typed summary, and
   `CctvPreview` the camera card's frame, source badge and live video;
   `CctvControls` keeps its listeners, the frame requests and the
   live video surface; `QuebecCctvOverlay` teleports the Québec 511 player
   and its map preview to the end of the body, rendered synchronously by
   `createQuebecCctvOverlay()` from the view it computes, as the rail cards
   are; the owner keeps every decision and the parts the template never
   binds: each video's source, playback and refresh timer, the window's drag
   and the marker's per-frame visibility and place), Layers (done:
   `LayerPanel` presents each row and renders `LayerRows` synchronously; keyed chips and list items keep focus
   through the refresh their own click triggers, and clicks re-read the live
   descriptor before acting), Display (in progress: `DisplayPanel` renders
   the HUD, Sonar, Scope, Celestial, detection, bloom, sharpen and the
   active style's parameter sliders from the `gev-display` store, which
   VisualSettings publishes to and answers the sliders through, and the 3D
   aircraft group, the Draw controls and the imported file list, which
   AircraftDisplay, the draw tool and the file import publish beside it;
   the controls call DisplayBindings, the draw tool and the file import
   through the store's `connect`/`act`, the newest owner of an action
   answering it; `GeoImport` hands keyboard focus on before a focused row
   goes, with `v-focus-safe-children`; the
   style parameter rows render through Vue behind `createStyleParameters()`,
   as a render function so the portable `./ui/input` entry needs no
   component compiler; the other groups follow one owner at a time),
   Context and Radio (in progress: Radio has no panel of its own;
   `RadioStations`, `RadioFold`, `RadioVolume` and `RadioMiniPlayer` render
   its station list, transport, volume and mini player in Context from the
   `gev-radio` store that RadioControls publishes to and whose controls it answers
   through the store's `connect`/`act` (the shared `createOwners()`; a
   refused station tag gets the kept tag back from `act`), and `SdrCard` the
   Local SDR card that LocalSdrControls publishes beside it and answers
   the same way; fields a person edits take their value through
   `v-field-value`, which never writes a focused field;
   `RadioTuner` renders the directory tuner, where RadioControls keeps the
   drag and its slot, takes the slider's pointer, key and value events
   through the store and publishes the band, readouts, slider and needle,
   and the component lays out the tick tape against the dial's measured
   width and lays out the snapped needle before it drops the drag class;
   `ContextView` renders the card, the Nearby view and the list tabs;
   ContextControls presents its mode only through its `publish` option,
   which the application leaves unset, so `./ui/context` needs no Vue;
   `NearbyMissions` and `MissionDetail` render the Space Missions roster
   and selected mission that the launches layer publishes through
   `subscribePanel()`; the Contacts panel the awareness layer once handed
   to a view the same way is retired, and Cockpit keeps its Contacts
   window), the command dock (the ACTIVE STYLE corner renders the
   style VisualSettings publishes to the `gev-display` store; Visual's map
   source chips and status badge render what `createMapSourceControls()`
   publishes beside it, so `./ui/maps` needs no Vue; the Omnibar's city and
   landmark chips and search error render what `LocationControls` publishes
   to the `gev-location` store; beside the voice control, the dock teleports each voice pointer reticle to the
   body where its `PointerReticle` presents it in the `gev-pointer-reticle`
   store; `startGuide()` renders the Omnibar's guided walk, `OmnibarGuide`,
   synchronously from the view it computes for each step, teleported to the
   end of the body, and keeps every decision and word, focus and its return,
   Escape, the entrance replay, and the callout's and spotlight rings' place
   each frame), the phone shell (`PhoneTabBar` renders the tabs and open sheet the shell
   publishes to the `gev-display` store, teleporting the tab bar and sheet
   backdrop to the end of the page from the first publish until the shell
   is destroyed; the shell takes their clicks from the document), the
   imagery dividers (`ImagerySplitView`, in the scene chrome, teleports each
   before/after divider that `createImagerySplit` publishes to the
   `gev-imagery-split` store to the body; the split keeps the
   drag, keyboard, CSS position and scene split), the status chips
   (the top-center loading status and the road network and camera grid
   chips render what ShellFeedback and CctvControls publish to the
   `gev-status` store; `SplitFlapText` plays the departure-board flip that
   `splitFlap.js` plans, writing only the label's one text node; the toast
   renders what each owner's `createToast()` publishes there, on that
   owner's own timer, and the title bar's FPS readout what
   `createFrameRateMonitor()` publishes), the globe actions
   (`GlobeActions` renders the top-center bar; its clear, share, tilt,
   north-up and reset buttons, and the cockpit's reset, call the shell
   through the `gev-globe-actions` store, which also carries a clear or a
   reset under way and the camera's tilt and heading
   that `bindCameraOrientationControls` publishes each drawn frame it
   changes, which only `GlobeCompass` renders; an owner publishes only
   while it answers the button, so a shell replaced by a newer one leaves
   its state alone), the AR view (`ArView` renders what `src/arView.js`
   publishes to the `gev-ar` store, as the bar's camera button does), the
   recording safe frame (the scene chrome renders
   the frame `RecordingControls` publishes to the `gev-recording` store),
   the Scene actions panel (`SceneInteractions`
   teleports what the scene interactions owner publishes to the
   `gev-scene-interactions` store into the viewer's container; the owner
   keeps the pick handler and focuses the picked action), the data-pack
   attribution cards (`DataPacks` teleports what the data-pack presentations
   publish to the `gev-data-packs` store into the viewer's container and
   stops a removed card's player), the wind inspection marker
   (`WindInspectionMarker` teleports the marker into the wind layer's
   container where `createWindInspectionMarker()`, now in
   `src/layers/wind/inspectionMarker.js` so the portable `./tools` entry
   needs no Vue, places it after each rendered frame; an unchanged frame
   publishes nothing), the Space Missions replay vehicle
   (`MissionReplayOverlay` teleports into the globe container what the
   launches layer presents through `subscribeReplayOverlay()`, which the
   application shell publishes to the `gev-mission-replay` store, so the
   portable `./layers/launches` entry needs no Vue), the Bhote Koshi
   reconstruction panel (`BhoteKoshiPanel`, last in the context rail,
   renders what the event layer publishes to the `gev-bhote-koshi-panel`
   store: each control's text, hidden, disabled, value and attributes as
   the layer writes them, and the cinematic button's pressed state,
   unchanged frames sending nothing; the rail takes
   `bhote-event-active` while it shows), the full-globe celestial ring
   (`CelestialRing` teleports into the globe container what `CelestialRing`
   in `src/celestialRing.js` publishes to the `gev-celestial-ring` store and
   hands its two canvases back for the owner to paint; the application shell
   passes the store in, so the keyhole helpers other packages import need no
   Vue), the screen-space map annotations (`ScreenAnnotations` teleports to
   the body the board the screen annotation renderer publishes to the
   `gev-screen-annotations` store after each rendered frame: each mark's SVG
   parts as attribute records, the fading marks until they leave; the view
   hands back the callout text and mark groups the renderer measures, and
   the tracked-entity fade is measured once the frame is in the document;
   the styles it injected now live in `src/ui/styles/annotations.css`), the
   visible map target list (the scene chrome renders the buttons and status
   the world overlay presents through `subscribeWorldOverlayActions()`, which
   the application shell publishes to the `gev-world-overlay-actions` store
   and answers with `activateWorldOverlayAction()`; the module needs no Vue
   for the portable transit entry, and its card and detection canvases stay
   painting surfaces it draws on, like the Cesium canvas), the Global
   Context compass and contact bearings (`AwarenessDirection` teleports into
   the globe container what the awareness layer presents through
   `subscribeDirectionOverlay()`, which the application shell publishes to
   the `gev-awareness-direction` store, so the portable `./layers/awareness`
   entry needs no Vue), the Intel HUD (the `intel-hud` view renders
   `#intel-hud`, its corners, edges and bottom bar from the `gev-hud`
   store, which IntelHUD publishes to through its `publish` option: the
   readouts, the typing summary, the REC blink, visibility, layout variant
   and style colors; the vessel layer presents the selected vessel's
   readout through `src/hudReadouts.js` instead of writing into the HUD;
   the view reports through the store whether `#intel-hud` is displayed
   (not displayed once it is unmounted), and while it is not IntelHUD runs
   no timers and publishes only the root's `active`, variant and colors,
   then shows current readouts as soon as it is; the readouts that change many times a
   second keep their text node through `v-text-data`),
   the first-run mission launcher (the welcome view renders the card's
   visibility, busy state, status line, copy and scroll fade from the
   `gev-first-run` store that `initFirstRunExperience` publishes to, and its
   choices, DISMISS and "Don't show this again" call the launcher's
   controls; a refused save hands the tick back to the view to revert. The
   launcher still reads the rendered card for its hit test, keyboard trap,
   focus and overflow measurement), the attribution line (for a renderer
   without its own credit display, `mountCreditsView()` renders
   `CreditsView` synchronously, and the view
   teleports the line and its "Data attribution" list to the end of the
   body, where the page's rules select them; the owner keeps the credits
   shown, the list's open state and its focus, and words the view again
   when the locale changes; the list's close button is a bare
   `UiCloseButton`), then
   Cockpit (in progress: `CockpitBriefing` renders the briefing card's
   pages, cycle toggle, regional news and local conditions, and
   `CockpitContext` the Contact card's scope, navigation, counts, nearest
   contact and weather toggle, `CockpitView` the instruments, destination
   arrow and key hints, and `CockpitRoute` the flight plan card, from
   the `gev-cockpit` store that the Cockpit controller publishes to,
   starting from `cockpitBriefPages.js`, `cockpitContextState.js` and
   `cockpitInstrumentState.js`, which both read; the odometer readouts
   (`CockpitRollingValue`) keep their throttle and roll in
   `cockpitRollingValue.js`. `CockpitSignalList` renders the live signal
   rows; `v-focus-safe-children` turns Vue's move of the focused row into
   moves of the rows around it, and hands focus to the shown briefing tab
   before the focused row is removed, so a keyed list reorders several times
   a second without dropping keyboard focus. The instruments publish on
   every HUD update (about 10 Hz); in a dev build their Vue patch costs
   about 0.5 ms, close to the DOM writes it replaced. The controller also
   publishes which surfaces are shown: the entry button and TR-3B chip in
   the Context panel, the HUD with its exit and reset buttons and briefing
   card, and the Contact card. Focus moves to the exit button, and back to
   the entry, only after Vue renders them. The cards' collapse is part of
   that presence too: each card's `data-collapsed` and its toggle's words
   and icon render from it. The controls keep the controller's listeners,
   and the cards' layout stays with the controller, which reads their
   visibility when it lays them out. Its layout pass publishes the utility
   strip's measured fit (the HUD's anchor and height limits, whether only the
   expanded control fits and which control is hidden from assistive
   technology), which `CockpitView` and `CockpitUtilityControls` render; the
   briefing and Contact cards' positions stay imperative, because the same
   pass measures them straight after writing them.
   `CockpitUtilityControls` renders the Visual
   and Radio launchers and which popover is open, from the `gev-radio` store
   that RadioControls publishes to and answers through; the Radio popover's
   `#cockpit-radio-mini` and `#cockpit-radio-stations` slots take the shared
   mini player and station list, which Context teleports in. The Cockpit display
   portal publishes the Visual
   popover's slots to the `gev-display` store while Cockpit is on, and
   `DisplayPanel` teleports its look tiles, HUD, Detection, Parameters and 3D
   groups into them and back; the portal keeps each surface's scroll position and puts
   back focus the move dropped).
   Layers that write into the right rail directly gain a slot instead.

4. **Cleanup.** The build-time template expansion is retired: `index.html`
   lists the view hosts and the loading screen itself. Every owner that
   showed UI state through hand-written DOM writes now publishes to a store
   that a view renders, apart from the imperative parts this document
   records surface by surface; [Building UI](../CONTRIBUTING.md#building-ui)
   now requires the pattern for new UI. The page-level markup tests read
   `renderApplicationHtml()`, the real views rendered on the server, and new
   tests mount components. Many tests still read `.vue` sources: the kit's
   control scans in `src/ui/kit/` (`viewControls` and `dialogs`) and markup
   checks such as `contextTabKeyboard`, `geoFileImport` and
   `panelStorageDocs`. The views translate with `t()` while rendering, and
   vue-i18n holds the locale they read; the attribute translation pass is
   left for static page markup (the loading screen and a host's own markup).
   An explicit API for hosts to register panels and rail items is deferred
   until a host needs one.

## Page-root state classes

A stylesheet that styles one surface by the state of another, in a different
view (the dock and credits while the Omnibar is on the page, the Stories
entry while the loading screen shows), selects a class on `<html>` rather
than `body:has(...)`. Chrome checks a `:has()` on body again after every node
added or removed anywhere on the page and restyles the whole page when it
does; a class changes only with the state it names. `src/ui/rail/rootClass.js`
holds them: `v-root-class` on the element whose presence or state it names
(the Omnibar, the voice control in the dock, `#intel-hud`, a panel rail
hidden because its one panel is open, the first-run launcher, the World
Timeline, the language picker), its hooks running inside
Vue's patch so the class changes with the element; `followSelectorRootClass()`
for markup Vue does not render (the loading screen, followed by the Stories
view wherever in body it is added, removed or shown, as `:has()` would); and
`followRootClass()` for nodes that move at run time (the left panel stack's
own panels, followed by the layer panels view). They live on `<html>`, not
`<body>`, whose class changes several owners follow to lay the page out
again. A rule selects one as `body:is(.has-omnibar *, #gev-omnibar)`: the
second argument never matches body and keeps the specificity the
`:has(#gev-omnibar)` it replaced had. `src/ui/pageRootClasses.test.mjs`
holds each class to its state and every stylesheet to the pattern.

A `:has()` lower down is fine while the selector's last part names an id, a
class or an attribute: `.pp-row:has(:disabled) > :is(.pp-icon, .pp-label)`,
not `.pp-row:has(:disabled) > :not(.ui-toggle)` or `> span`. Chrome looks up
by that name what an added node may have changed, and where there is none it
styles every element, or every `span`, on the page again. `canvas` and
`select` may stand alone: a page has few.
`src/ui/styles/hasSelectors.test.mjs` holds every stylesheet to it.

## Verification

- Unit tests: stores and components run under `npm test`. Single-file
  components are compiled by a test loader; component tests render with
  `@vue/test-utils` and `happy-dom`. `npm test` registers the loader; to run
  one file that reaches a component (including anything importing the
  shell), use `node --import=./build/registerVue.js --test <file>` (add
  `--import=./src/testSupport/loadCatalogs.mjs` when it switches language).
- Never pass happy-dom nodes to `assert.equal` or `deepEqual`: a failure
  prints both operands, and a node reaches the whole page and window, which
  runs the process out of memory. Compare nodes with `assertSameNode()`
  (`src/testSupport/domAssert.mjs`).
- Panels lifted out of a view keep its verbatim markup in
  `src/ui/views/panels/`, which Prettier leaves alone like the views.
- Visual parity: before/after screenshots of every panel at desktop and phone
  widths, in the default theme, with the rail as the only expected
  difference.
- Browser QA: the selector-based `scripts/qa-*.mjs` suites keep passing.
- `npm run format:check`, `npm run check:boundaries`, `npm run i18n` and
  `npm run build`.
