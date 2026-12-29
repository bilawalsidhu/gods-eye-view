## What this changes

<!-- One or two sentences: what changed and why. Link the issue if there is one. -->

## How I verified it

- [ ] `npm run build`
- [ ] `npm test`
- [ ] `npm run test:track` (dev server running)
- [ ] Feature gate for the area I touched: <!-- e.g. `node scripts/qa-radio.mjs`, or "none applies" -->

## Changes people can see

<!--
Fill this in if the PR changes the interface, adds a layer or changes how one is
drawn. Delete the whole section if it doesn't.
See "Changes people can see" in CONTRIBUTING.md.
-->

**Before and after**

<!-- Same view, window size and settings in both. Add a phone-sized window if the change shows there. -->

| Before | After |
| ------ | ----- |
|        |       |

**Frame rate**

<!-- Display panel > Frame rate: Unlimited, then press ` for the readout. Same machine, view and layers for both. -->

|                      | Before | After |
| -------------------- | ------ | ----- |
| Camera moving        |        |       |
| Using what I changed |        |       |
| Still view           |        |       |

- Browser, GPU and objects loaded:
- If it dropped, why that is worth it:

**Experience**

- [ ] I went through the whole task as a new user would: <!-- what you tried -->
- [ ] Loading, empty and failed states say what is happening
- [ ] It works with a mouse, a keyboard and touch, and at phone width
- [ ] Nothing jumps as data arrives or covers another control

## New layer checklist

<!--
Fill this in if the PR adds a new data layer. Delete the whole section if it doesn't.
See "Adding a new layer" in CONTRIBUTING.md.
-->

**Screenshots**

<!-- The layer off and on goes in "Before and after" above. Add its info card or panel here if it has one. -->

**Recording**

<!--
Preferably 15 to 30 seconds: turn the layer on, move around, open a record.
Drag an .mp4 or .mov in here; GitHub accepts up to 10 MB on free accounts.
If it's bigger, link to it instead.
-->

**Proposed category**

<!--
Which layer-panel group should it sit in? The current groups are in PANEL_GROUPS
in src/ui/layerPanel.js: Movement, Cameras, Infrastructure, Events, Weather, Audio,
and Tools (its rows render in the separate TOOLS panel).
If none fits, propose a new group and say why.
-->

Category:

**Data source and licence**

- Source (provider and endpoint):
- Licence or terms (link):
- Attribution shown in the app:
- Needs a key? (none / optional / required):
- Fetched at runtime, or bundled in the repo:

<!-- Bundled data must be data we have the right to redistribute. -->

- [ ] Added a row to `DATA_SOURCES.md`
- [ ] Credit is registered in `src/data/dataCredits.js`
- [ ] Share-link token assigned with `npm run layer-token:next`, if the layer is shareable

## Docs

- [ ] A `changelog.d/<pr-number>-<slug>.md` fragment added and any `docs/CURRENT-STATE.md` statement this PR makes false corrected, or this PR doesn't change runtime behaviour
