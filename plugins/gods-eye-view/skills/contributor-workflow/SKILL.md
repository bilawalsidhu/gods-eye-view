---
name: contributor-workflow
description: God's Eye View contributor gates — Node version, doctor, format, boundaries, build, unit tests, test:track, changelog fragments, and PR expectations. Use when preparing a PR, running CI-equivalent checks, or verifying a local change.
---

# God's Eye View — contributor workflow

Follow [CONTRIBUTING.md](../../../../CONTRIBUTING.md). Prefer small,
reviewable commits with conventional prefixes (`feat:`, `fix:`, `perf:`,
`docs:`) when they fit.

## Environment

- Node **24.14.0+** or **26.x** (package `engines`). Prefer 24.22.1+ for
  current security fixes.
- `npm ci` then `npm run doctor`.
- Dev server: `npm run dev` or `./scripts/dev-fresh.sh` →
  `http://localhost:4173`.

## Required green checks before a PR

From CONTRIBUTING, all three must stay green:

```sh
npm run build
npm test
npm run test:track   # needs a running dev server (default :4173)
```

Also run formatting and package-boundary checks (CI enforces these):

```sh
npm run format          # write
npm run format:check
npm run check:boundaries
```

## Feature gates

If you touched a feature with a headless gate, run it and name it in the PR:

```sh
ls scripts/qa-*.mjs
head -40 scripts/qa-<feature>.mjs
```

Many gates need the live app. `docs/CURRENT-STATE.md` often names the gate for
a feature. CI does **not** run `test:track` or most `qa-*.mjs` scripts.

## Changelog and docs

- Runtime behavior change → add `changelog.d/<pr-number>-<slug>.md` (do not
  edit `CHANGELOG.md` by hand). See `changelog.d/README.md`.
- Correct any statement in `docs/CURRENT-STATE.md` your change makes false.
- New or changed data sources → update `DATA_SOURCES.md` and credits; do not
  bundle data you cannot redistribute.

## PR description

Use `.github/pull_request_template.md`: what changed, how you verified it
(`build` / `test` / `test:track` / feature gate), and skip the new-layer
section unless you added a layer.

## MCP / panel after app changes

If agents use the in-conversation globe, rerun `npm run build:panel` after
relevant UI changes. MCP setup: [docs/MCP_SETUP.md](../../../../docs/MCP_SETUP.md).
