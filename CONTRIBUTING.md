# Contributing to God's Eye View

Thanks for being here. God's Eye View is an open foundation for live spatial intelligence in the browser, and it gets better when more people run it, break it, and extend it.

## Getting set up

Use Node.js 24 (24.14.0 or later; also enforced by `package.json`).
Prefer 24.22.1 or later: earlier releases lack the October 21, 2026 security
fixes, including CVE-2026-111497 (a Brotli decoder flaw).

```bash
git clone https://github.com/bilawalsidhu/gods-eye-view.git
cd gods-eye-view
nvm install 24.22.2
nvm use 24.22.2
npm install
npm run doctor
./scripts/dev-fresh.sh        # or: npm run dev (keys are optional)
```

No key is required to start: the app boots on keyless Esri World Imagery with
keyless terrain, and OSM takes over automatically if Esri is unreachable.
Google Maps provides direct photorealistic 3D and place search; Cesium ion
provides ion-hosted Google 3D plus optional Bing/world-terrain stacks.
On macOS the launcher pulls optional keys from
the Keychain; on any platform you can pass them as env vars or put them in
`.env.local` (`npm run env:init` creates it).
People who only want to run the app can instead install the repository directly
through Pinokio; the terminal path above remains the contributor path.

Open `http://localhost:4173`. Before sending a PR run `npm run build`, `npm test`, and `npm run test:track` (dev server must be up) — **all three must stay green.**

### Test prerequisites

- **`npm test`** — unit tests. Runs standalone; no dev server or credentials
  required. Exit code is the gate. Tests have no network: a connection past
  this machine fails at once (`src/testSupport/noNetwork.mjs`), so answer a
  test's fetches with a stub or a fixture. CI runs it four ways
  (`npm test -- --shard <index>/<total>`), sharing the files out by the times
  in `scripts/unit-test-times.json`; a new test file counts as the median until
  `npm test -- --record-times` measures every file again. Rerun that when the
  CI shards drift apart, on four CPUs as CI's runners have (on Linux,
  `taskset -c 0-3 npm test -- --record-times`): with more, the tests that start
  processes of their own look faster than they are there. The renderer
  conformance checks are shared out the same way, by
  `src/render/conformance/checkTimes.json`, which
  `node scripts/record-conformance-times.mjs` writes from a CI run's
  `browser-gate-conformance-*` reports.
- **`npm run test:track`** — the 3D flight-tracking regression harness. It
  drives the **real app** in headless Chromium, so it **requires a running
  dev server** (default `http://localhost:4173`). To target another instance,
  run `npm run test:track -- --url <app-url>` (or
  `node scripts/track-regression.mjs --url <app-url>`). It does not depend on
  live OpenSky / adsb.lol / AISStream (those are optional or rate-limited
  locally); it installs a persistent `fetch` shim that returns synthetic
  aircraft in the exact upstream payload shapes the layers parse.
- **`npm run build`** — production Vite build. No server or credentials
  required; it validates that the client bundle compiles cleanly.

Each feature also has its own headless gate; see
[Feature regression gates](#feature-regression-gates) below. Docs and changelog
rules are under [Pull requests](#pull-requests).

## Checking a built app locally

Run `npm run build` followed by `npm run preview`. Preview serves the built
frontend and local data-provider APIs. Keep optional server credentials in the
ignored `.env.local`; browser keys are embedded during the build, so rebuild after
changing them. Provider Settings and `/api/setup/*` are development-only: edit
configuration through the development app or environment file. Unknown API
paths return JSON 404 responses. Vite preview is for checking a local build;
it is not a production server.

## Feature regression gates

Those three are the baseline, not the whole story. Most features also have a
dedicated headless gate under `scripts/qa-*.mjs` that drives the real app and
asserts that feature's contract. **Run the gate covering whatever you touched**,
and say which one you ran in the PR.

Feature gates and a few supporting modules live under the same filename pattern:

```bash
ls scripts/qa-*.mjs            # gates and their supporting modules
head -40 scripts/qa-radio.mjs  # what this runnable gate proves and how to run it
```

Runnable gate entrypoints document what they assert and how to invoke them.
Most need a dev server; some also need a specific provider key or port. Follow
the entrypoint's header rather than assuming every matching file accepts the
same arguments. Some have an `npm run` alias, such as `qa:street-level`,
`qa:street-level:fixtures` and `qa:transit`.

If you aren't sure which gate covers your change, search `docs/CURRENT-STATE.md`
for the feature: it names the gate for many of them, and it's the authoritative
runtime reference either way. `scripts/qa-l9-matrix.mjs` aggregates the broader
release-candidate checks and selected harnesses; it does not replace the focused
gate for the feature you changed.

> **CI covers only two of these for you.** The workflow runs the setup policy
> checks, the formatting and package-boundary checks, the unit suite and the
> production build, plus a Windows onboarding job. It runs neither
> `npm run test:track` nor any `qa-*.mjs` gate except the Street Level fixture
> gate (`street-level-browser` job) — they need a live dev server and a
> browser. Include the applicable local run in your PR's validation evidence.

## Share-link layer tokens

Every shareable layer owns an immutable token in `LAYER_STATE_REGISTRY` and
`src/data/layerStateTokenReservations.json`. Never change or reuse an existing
token: published v2 links are authored state, and the reservation remains even
if its layer is later removed.

New layers first use the remaining unreserved single-character digits (`0`
through `9`), then the two-character base-36 namespace (`00` through `zz`). On the
current published ledger, `0`, `1`, `2` and `3` are already owned, so the next
choices are `4` through `9`, then `00`. After rebasing onto the latest `main`, run
`npm run layer-token:next -- <layer-id>`, add that result to both the permanent
JSON reservation ledger and registry entry, and keep the exact registered-layer
count assertion up to date. The token is assigned against the merge-time base, not
claimed when a PR opens, so another merged layer may require rerunning the
command after a rebase. Never repurpose a published or retired token.
Run `npm run layer-token:check -- --base-ref origin/main` after the rebase;
this checks that every published assignment remains reserved and that new
assignments consume free digits before the two-character tokens, in order.
Pull-request CI runs the same check against `main`.

The helper reads the local ledger; it does not run during a rebase or edit files.
If another PR publishes your provisional token first, keep every published
registry entry and ledger reservation from the refreshed `main`. Temporarily
remove only your still-unpublished layer's registry entry and ledger row so the
local registry is valid again, then rerun `npm run layer-token:next -- <layer-id>`.
For example, if PR A publishes `0` while PR B still provisionally uses `0`,
PR B removes only its own provisional entry, reruns the helper, and receives
`4`. Put `4` on PR B's registry entry and ledger row, update its pinned count
and token tests, then rerun `npm run layer-token:check -- --base-ref origin/main`.
An invalid duplicate ledger can fail during module import before the helper
prints anything; never fix that by renaming or deleting PR A's published token.

## Good first contributions

The highest-leverage places to jump in:

- **🌆 Add a CCTV source pack.** Austin is the reference camera source. Follow the [CCTV integration workflow](docs/CCTV_INTEGRATION.md) for source review, provider registration, proxy security, tests, and attribution. The proxy only fetches server-registered URLs — never client-supplied ones; see [SECURITY.md](SECURITY.md).
- **📚 Add a Data Library entry.** A regional or niche source that is not a core layer belongs in the Data Library: one JSON manifest pointing at a live API, provider-hosted file or tile endpoint, with its licence and attribution, and no JavaScript. See [docs/DATA-LIBRARY.md](docs/DATA-LIBRARY.md). Library entries use their own share-token ledger, not the layer tokens below.
- **🛰️ Add or improve a data layer.** Layer factories live in `src/layers/<family>/`, with source, record, controller and renderer owners implementing the layer interface (`init/enable/disable/update/destroy/getStats`, optional `getDetectableObjects`/`getInitialStats`). Use an existing layer as a template, and see [Adding a new layer](#adding-a-new-layer) for what the PR needs.
- **🎙️ Extend voice control.** Voice arguments are defined in `src/voice/actionSchemas.js`, with server-side descriptions in `server/providers/openai/tools.js` and client-side execution in `src/voice/gevActions.js`. Keep the tool surface tight and the responses honest (confirm only what actually happened).
- **🎨 Add a visual style.** Styles are GLSL post-process shaders in `src/styles/`.
- **🐛 Fix bugs / improve the first-run experience.** See [docs/KNOWN-ISSUES.md](docs/KNOWN-ISSUES.md).

## Architecture in one minute

- **Vue 3 + Pinia for the interface,** [CesiumJS](https://cesium.com/platform/cesiumjs/) for the globe and [Vite](https://vitejs.dev/) to build. See [Building UI](#building-ui).
- **Assembly lives in `src/app/`; standalone defaults live in `src/standalone/`.** UI controllers live in `src/ui/`, layer factories in `src/layers/`, portable sources in `src/sources/`, and application operations in `src/services/`. Existing `src/data/<layer>.js` entries retain compatibility; new code belongs with its focused owner.
- **Reach the renderer through its contract** ([docs/RENDERER-CONTRACT.md](docs/RENDERER-CONTRACT.md#moving-code-onto-the-contract)): `findDraw`, `findCamera` and the other ports in `src/render/rendererOf.js`, not Cesium or the viewer's `scene`, `camera` or `entities`. Two ratchet tests hold this: only files on `src/render/cesiumAllowList.json` may import Cesium, and `src/render/viewerAccessAllowList.json` caps the viewer accesses each other file still makes. Neither list may grow; when you port code off them, shrink them (`node scripts/viewer-access-baseline.mjs` lowers the second).
- Sources acquire records; renderers own Cesium resources. Import `gods-eye-view/layers/<family>/source` when only a source factory is needed. Common voice controls consume the session interface; protocol adapters own connection details.
- **Secrets stay server-side.** Anything needing a private key goes through a local proxy under `server/providers/`. The browser only ever sees the Google Maps key (which you restrict) and ephemeral tokens.
- `docs/CURRENT-STATE.md` is the authoritative runtime reference — read it first.

## Coding style

- ES modules, **2-space indent, single quotes, semicolons.**
- JSDoc on exported/public functions.
- Match the surrounding code — comment density, naming, and idiom.
- User-visible text goes through `t()` or `tn()`, with `msg()` marking English that is stored and translated later. Components call `t()` in their templates, so their text follows the locale; `data-i18n*` attributes are only for static page markup such as the loading screen, and `npm run i18n` rejects them in a template. `npm run i18n` must pass. See [docs/I18N.md](docs/I18N.md).
- Prefer small, reviewable commits. Conventional-commit-style prefixes (`feat:`, `fix:`, `perf:`, `docs:`) are appreciated but not required.

## Building UI

New UX elements are Vue components whose state lives in a Pinia store, and so
are existing ones when a change converts them:

- **Views are Vue components.** Application views live in `src/ui/views/` and
  the components they place in `src/ui/views/panels/`; a component that
  belongs to one feature sits beside its owner (`src/ui/rail/`,
  `src/ui/weather/`). A view renders what its store holds and forwards
  clicks and input to the store; it holds no application logic.
- **State lives in a Pinia store** in `src/ui/stores/`. The owner presents a
  plain view object and publishes it to the store; the view renders it. User
  actions return to the owner through handlers it connects to the store,
  which replace an earlier owner's. Where several owners answer different
  actions of one store, use `createOwners()` from `src/ui/stores/owners.js`:
  `act(name, ...args)` calls the newest connected owner that handles `name`,
  and the owner calls `detach(token)` when it stops.
- **Portable owners stay framework-free.** An owner in a portable export
  imports neither Vue nor Pinia: it takes a `publish` option or offers a
  `subscribe…()`, and the application shell connects it to the store.
  `npm run check:boundaries` enforces this.
- **Reuse the kit first.** `src/ui/kit/` has one component per control:
  `UiButton` (including pressed toggles and pressable chips), `UiSelect`,
  `UiSlider`, `UiSegmented`, `UiToggle` (on/off for something shown or played: a
  button that reads ON or OFF), `UiSwitch` (on/off for a setting that changes
  how the app behaves: a sliding switch), `UiChip` (a
  label, not a control), `UiBadge`, `UiEmpty`, `UiIcon`, `UiTooltip`,
  `UiPanel` and `UiRail`. Use these before writing a control. When the kit lacks something, extend a kit component or
  add one that follows the kit's names, props, events and class names (see
  [Component kit](docs/VUE-MIGRATION.md#component-kit)), rather than
  building a one-off.
- **No hand-written DOM binding.** Don't build elements or write text,
  classes or attributes from a controller to show UI state; render it from
  the store. New controls take input through the store rather than through
  listeners the owner adds. To render outside the view's host (the body, the
  globe container, or a slot another surface opens), use `<Teleport>` to
  `body`, a fixed id or a container the owner publishes; don't move nodes by
  hand. What stays imperative: classes on `<body>` and `<head>`, which sit
  outside Vue (`cockpit-mode`, `ui-clean-view`); focus moves; positions a
  layout pass measures in the same task that writes them; and surfaces an
  owner paints or plays, such as the Cesium canvas, overlay canvases and live
  video. A few existing surfaces keep listeners or bindings that
  [docs/VUE-MIGRATION.md](docs/VUE-MIGRATION.md) records; keep those
  contracts when you change them, and don't copy them into new UI.
- **Text** goes through `t()` or `tn()` where the template renders it.
  English kept in a constant or a store is marked with `msg()` and passed to
  `t()` when it renders, since a `t()` at module load would fix the English.
- **Test components, not markup strings.** Mount the component over
  happy-dom with `@vue/test-utils` or `createApp` and assert what it renders
  from its store (see `src/testSupport/vueDom.mjs`, `src/ui/kit/*.test.mjs`
  and `src/ui/views/intelHudView.test.mjs`). Run one such file with
  `node --import=./build/registerVue.js --test <file>`. Don't pass happy-dom
  nodes to `assert.equal`/`deepEqual`; compare them with `assertSameNode()`
  from `src/testSupport/domAssert.mjs`.

[docs/VUE-MIGRATION.md](docs/VUE-MIGRATION.md) records how each surface moved
and what stays imperative, and why.

## Formatting and reusable components

Run `npm run format` before submitting changes, then `npm run format:check`
and `npm run check:boundaries`. Runtime JavaScript under the owned roots in
`scripts/format-runtime.json` is discovered automatically, including new files.
Tests and other adopted files remain listed in `scripts/format-scope.json`.
Git-ignored files and `.prettierignore` exclusions are not automatically adopted.
Keep mechanical formatting separate from behavioral edits. CI checks formatting
and package boundaries on Linux and Windows.

Reusable package exports own their state and receive application operations
through explicit callbacks. They must not import the standalone bootstrap or
local Node services. Update `scripts/package-boundaries.json` and consumer tests
when adding an export or expanding a component; the fork-only
`scripts/package-boundaries.local.json` is not used in this repository. See
[formatting and component boundaries](docs/CODE-BOUNDARIES.md) for the current
ownership and adoption process.

## Pull requests

1. Branch off `main`.
2. Keep `npm run build`, `npm test`, and `npm run test:track` green and avoid new console errors, plus the [feature gate](#feature-regression-gates) for the area you touched.
3. If you change runtime behavior, add your changelog entry as `changelog.d/<pr-number>-<slug>.md` instead of editing `CHANGELOG.md` (see [changelog.d/README.md](changelog.d/README.md)); distinct filenames don't conflict, and a release assembles the directory into `CHANGELOG.md`. Correct any statement in `docs/CURRENT-STATE.md` that your change makes false: that file describes the present, and history belongs in the fragment. A test checks documentation against `docs/CURRENT-STATE.md` or `README.md`, never the changelog (see [changelog.d/README.md](changelog.d/README.md)).
4. If you add or change a data source, update [DATA_SOURCES.md](DATA_SOURCES.md) with its license and attribution (for a Data Library entry, `npm run library:docs` writes its row). **Don't add data you don't have the right to redistribute** — fetch it at runtime instead.
5. Describe what you changed and how you verified it. If you change the interface or what is drawn on the globe, include before and after images, the frame rate before and after, and what you checked of the experience. See [Changes people can see](#changes-people-can-see).
6. If you add a new layer, fill in the new-layer section of the PR template. See [Adding a new layer](#adding-a-new-layer).

## Changes people can see

A PR that changes the interface, adds a layer or changes how one is drawn must
show all three of these in its description. The PR template has a section for
them.

1. **Before and after images.** Take both at the same view, window size and
   settings, so the only difference is your change. Include a phone-sized window
   if the change shows there. For something new, the before image is the same
   view without it.
2. **The frame rate before and after.** Compare `main` with your branch on the
   same machine, at the same view, with the same layers on:
   - Set **Frame rate** in the Display panel to Unlimited. Under a cap, a slower
     frame can still read 60.
   - Press `` ` `` to show the FPS readout, which counts the globe frames drawn.
     Note it while the camera moves and while you use what you changed.
   - Leave the camera still. If nothing on screen is moving, the readout should
     fall to about 0. If it doesn't, something is asking for frames it doesn't
     need.
   - Give both numbers with your browser, GPU and roughly how many objects were
     loaded. Try a busy view, not only an empty one.

   A new layer has a cost, and that can be fine: say what it is and why it is
   worth it. Fix a drop you can't explain before asking for review.
   [docs/PERFORMANCE.md](docs/PERFORMANCE.md) has a baseline and the controls
   for a careful comparison.

3. **The experience, checked by using it.** Go through the whole task as someone
   new to it would, and say what you tried:
   - It takes as few steps as it can, and each click or drag answers at once.
   - Loading, empty and failed states each say what is happening.
   - It works with a mouse, a keyboard and touch, and at phone width.
   - Nothing jumps as data arrives, and nothing covers another control.
   - It uses the shared controls in `src/ui/kit` and looks like the panels
     around it.

Maintainers may hold a PR until these are there. A change nobody can see, such as
a refactor or a data fix, needs none of them.

## Adding a new layer

A new layer changes what everyone sees on the globe, so maintainers need to see
it working and know where its data comes from before reviewing the code. PRs
that add a layer must include all four of these in the description, along with
the frame rate and experience checks in
[Changes people can see](#changes-people-can-see). The PR template has a section
for each.

1. **Screenshots.** The same view with the layer off and on, plus its info card
   or panel if it has one.
2. **A screen recording**, preferably 15 to 30 seconds: turn the layer on, move
   around, and open a record. Drag an `.mp4` or `.mov` into the PR description.
   GitHub accepts videos up to 10 MB on free accounts, so link to a larger file
   instead of attaching it.
3. **The proposed category.** Say which layer-panel group the layer belongs in.
   The groups are defined in `PANEL_GROUPS` in `src/ui/layerPanel.js` (today:
   Movement, Cameras, Infrastructure, Events, Weather and Audio, plus Tools,
   whose rows render in the separate TOOLS panel). A layer that isn't
   listed there falls under "Other layers". If none of the groups
   fits, propose a new one and explain why.
4. **The data source and licence.** Name the provider and endpoint, link its
   licence or terms, give the attribution shown in the app, and say whether it
   needs a key and whether the data is fetched at runtime or bundled. Add the
   same details to [DATA_SOURCES.md](DATA_SOURCES.md) and register the credit
   in `src/data/dataCredits.js`.

Maintainers may hold a layer PR until all four are there.

### The layer panel interface

A layer never draws its own panel row or readout and never imports the panel
UI, its stores or Vue (`npm run check:boundaries` refuses it):

- **Describe the row as data.** `getRowControls()` returns the row's chips,
  legend, info line, list items and readout summary. It is a read: no fetches,
  no state changes, no notifications. The panel calls it whenever it paints.
- **Say when it changed.** `init(viewer, { signal, panel })` hands the layer
  `panel.invalidate()`. Call it whenever something `getRowControls()` or
  `getStats()` reports has changed outside the manager's own refresh tick (a
  load settles, a filter changes). It takes nothing, returns nothing and only
  asks for a paint on the next frame, so calling it often costs nothing.
- **Read the time, don't follow it.** If the row or readout depends on the
  scene time, set `panelFollowsTime: true` on the layer and read the clock in
  `getRowControls()`; the panel reads the row again when the time moves.

`src/data/layerPanelContract.test.mjs` checks every registered layer against
this interface.

## Maintainers

God's Eye View is maintained by [Bilawal Sidhu](https://github.com/bilawalsidhu)
and [Sameh Khamis](https://github.com/samehkhamis) at
[Halfpixel](https://halfpixel.ai). Either maintainer can review and merge
contributions.

## Ground rules

- This is a tool for **public** data. Don't add scraping of sources whose terms forbid it, private/paywalled datasets, or anything that misrepresents public-data inference as authoritative intelligence.
- Be decent to each other. Assume good faith, keep it constructive.

By contributing, you agree your contributions are licensed under the project's [MIT License](LICENSE).
