import { renderApplicationHtml } from './testSupport/applicationHtml.mjs';
import { readStylesheet } from './testSupport/readStylesheet.mjs';
import { GEV_REALTIME_TOOLS } from '../server/providers/openai/tools.js';
import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import crypto from 'node:crypto';
import {
  EXCLUSIVE_SURFACE_CLASSES,
  exclusiveSurfaceActive,
} from './exclusiveSurfaces.js';
import {
  FIRST_RUN_CHOICE_KEY,
  FIRST_RUN_MISSIONS,
  FIRST_RUN_SESSION_KEY,
  FIRST_RUN_STORAGE_KEY,
  readFirstRunChoice,
  rememberFirstRunChoice,
  rememberFirstRunSessionDismissed,
  replayFirstRunFraming,
  runFirstRunChoice,
  setFirstRunSuppressed,
  shouldShowFirstRun,
} from './firstRunExperience.js';

function memoryStorage(key, value = null) {
  const values = new Map(value == null ? [] : [[key, value]]);
  return {
    getItem: (name) => values.get(name) ?? null,
    setItem: (name, next) => values.set(name, next),
    removeItem: (name) => values.delete(name),
    read: () => values.get(key) ?? null,
  };
}

const fresh = () => ({
  storage: memoryStorage(FIRST_RUN_STORAGE_KEY),
  sessionStorageRef: memoryStorage(FIRST_RUN_SESSION_KEY),
  location: { search: '' },
});

// ── Show policy ──────────────────────────────────────────────────────────────

test('a fresh session receives the launcher, and keeps receiving it', () => {
  assert.equal(shouldShowFirstRun(fresh()), true);
  // Not one-shot: a previous session's completion does not suppress a new one.
  const returning = fresh();
  returning.sessionStorageRef = memoryStorage(FIRST_RUN_SESSION_KEY);
  assert.equal(shouldShowFirstRun(returning), true);
});

test('dismissal is session-scoped; only the checkbox suppresses durably', () => {
  const session = memoryStorage(FIRST_RUN_SESSION_KEY);
  const storage = memoryStorage(FIRST_RUN_STORAGE_KEY);

  rememberFirstRunSessionDismissed(session);
  assert.equal(session.read(), 'dismissed');
  // Gone for THIS session...
  assert.equal(
    shouldShowFirstRun({
      storage,
      sessionStorageRef: session,
      location: { search: '' },
    }),
    false,
  );
  // ...and back in the next one, because sessionStorage did not survive it.
  assert.equal(
    shouldShowFirstRun({
      storage,
      sessionStorageRef: memoryStorage(FIRST_RUN_SESSION_KEY),
      location: { search: '' },
    }),
    true,
  );
  // Session dismissal must never have written the durable key.
  assert.equal(storage.read(), null);
});

test('the checkbox writes and clears durable suppression, and a storage reset undoes it', () => {
  const storage = memoryStorage(FIRST_RUN_STORAGE_KEY);
  setFirstRunSuppressed(true, storage);
  assert.equal(storage.read(), 'suppressed');
  assert.equal(
    shouldShowFirstRun({
      storage,
      sessionStorageRef: memoryStorage(FIRST_RUN_SESSION_KEY),
      location: { search: '' },
    }),
    false,
  );

  // Unticking before dismissing takes the suppression back.
  setFirstRunSuppressed(false, storage);
  assert.equal(storage.read(), null);
  assert.equal(
    shouldShowFirstRun({
      storage,
      sessionStorageRef: memoryStorage(FIRST_RUN_SESSION_KEY),
      location: { search: '' },
    }),
    true,
  );

  // A cleared/hard-reset profile shows it again — an accepted, documented cost.
  setFirstRunSuppressed(true, storage);
  assert.equal(
    shouldShowFirstRun({
      storage: memoryStorage(FIRST_RUN_STORAGE_KEY),
      sessionStorageRef: memoryStorage(FIRST_RUN_SESSION_KEY),
      location: { search: '' },
    }),
    true,
  );
});

test('welcome params work in both directions and outrank both suppressions', () => {
  const suppressed = memoryStorage(FIRST_RUN_STORAGE_KEY, 'suppressed');
  const dismissed = memoryStorage(FIRST_RUN_SESSION_KEY, 'dismissed');
  // ?welcome=1 replays past the checkbox AND past a session dismissal.
  assert.equal(
    shouldShowFirstRun({
      storage: suppressed,
      sessionStorageRef: dismissed,
      location: { search: '?welcome=1' },
    }),
    true,
  );
  // ?welcome=0 suppresses a session that would otherwise see it.
  assert.equal(
    shouldShowFirstRun({ ...fresh(), location: { search: '?welcome=0' } }),
    false,
  );
  // A share link outranks everything, including the replay hatch.
  assert.equal(
    shouldShowFirstRun({
      hasShareState: true,
      ...fresh(),
      location: { search: '?welcome=1' },
    }),
    false,
  );
});

test('a share link never sees the launcher — its author already chose the view', () => {
  assert.equal(shouldShowFirstRun({ hasShareState: true, ...fresh() }), false);
});

test('privacy-restricted storage fails open and every write stays best-effort', () => {
  const blocked = {
    getItem: () => {
      throw new Error('blocked');
    },
    setItem: () => {
      throw new Error('blocked');
    },
    removeItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(
    shouldShowFirstRun({ storage: blocked, sessionStorageRef: blocked }),
    true,
  );
  assert.doesNotThrow(() => setFirstRunSuppressed(true, blocked));
  assert.doesNotThrow(() => rememberFirstRunSessionDismissed(blocked));
});

test('a THROWING storage getter still fails open — Safari private mode', () => {
  // The harder case, and the one a default parameter cannot survive: it is not
  // getItem that throws, it is reading `globalThis.localStorage` AT ALL. A
  // default like `storage = globalThis.localStorage` evaluates that getter
  // before the function body starts, so the SecurityError escapes every
  // try/catch in the module and the launcher silently never appears.
  const saved = Object.getOwnPropertyDescriptor(globalThis, 'localStorage');
  const savedSession = Object.getOwnPropertyDescriptor(
    globalThis,
    'sessionStorage',
  );
  const hostile = {
    configurable: true,
    get() {
      throw new Error('SecurityError: The operation is insecure.');
    },
  };
  Object.defineProperty(globalThis, 'localStorage', hostile);
  Object.defineProperty(globalThis, 'sessionStorage', hostile);
  try {
    // No storage arguments at all: this is exactly how the app calls it.
    assert.doesNotThrow(
      () => shouldShowFirstRun({ location: { search: '' } }),
      'a hostile storage getter must not escape shouldShowFirstRun',
    );
    assert.equal(
      shouldShowFirstRun({ location: { search: '' } }),
      true,
      'a visitor whose storage throws must still SEE the launcher',
    );
    assert.doesNotThrow(() => setFirstRunSuppressed(true));
    assert.doesNotThrow(() => setFirstRunSuppressed(false));
    assert.doesNotThrow(() => rememberFirstRunSessionDismissed());
  } finally {
    if (saved) Object.defineProperty(globalThis, 'localStorage', saved);
    else delete globalThis.localStorage;
    if (savedSession)
      Object.defineProperty(globalThis, 'sessionStorage', savedSession);
    else delete globalThis.sessionStorage;
  }
});

test('no storage is touched from a default parameter position', () => {
  const module = fs.readFileSync(
    new URL('./firstRunExperience.js', import.meta.url),
    'utf8',
  );
  // Comments stripped first: the block explaining this very defect quotes the
  // bad pattern, and matching prose instead of code would make the pin a liar.
  const code = module
    .replace(/\/\*[\s\S]*?\*\//g, '')
    .replace(/^\s*\/\/.*$/gm, '');
  assert.doesNotMatch(
    code,
    /=\s*globalThis\.(local|session)Storage/,
    'storage must be resolved lazily inside a try, never as a default parameter',
  );
  // The only reads of the global areas live inside the guarded resolver.
  const globalReads = [...code.matchAll(/globalThis\.(local|session)Storage/g)];
  assert.equal(
    globalReads.length,
    2,
    'exactly two global storage reads, both in resolveStore',
  );
  const resolver = code.slice(
    code.indexOf('function resolveStore'),
    code.indexOf('function readStored'),
  );
  assert.equal(
    [...resolver.matchAll(/globalThis\.(local|session)Storage/g)].length,
    2,
    'both global storage reads must be inside resolveStore, inside its try',
  );
  assert.match(
    resolver,
    /try \{[\s\S]*globalThis\.sessionStorage[\s\S]*\} catch/,
  );
  assert.match(code, /function readStored\(kind, injected, key\)/);
  assert.match(code, /function writeStored\(kind, injected, key, value\)/);
});

// ── ESC arbitration: one surface, one key, never an invisible handler ────────

test('the JS and CSS lists of screen-claiming surfaces stay in step', () => {
  const module = fs.readFileSync(
    new URL('./exclusiveSurfaces.js', import.meta.url),
    'utf8',
  );
  const css = readStylesheet(new URL('../style.css', import.meta.url));

  assert.deepEqual([...EXCLUSIVE_SURFACE_CLASSES].sort(), [
    'cockpit-mode',
    'recording-mode',
    'scene-playback-mode',
    'ui-clean-view',
  ]);
  // A surface that hides the card in CSS but is missing from the JS list would
  // leave an invisible launcher holding the ESC handler — blocker 2 exactly.
  const hideRule = css.slice(
    css.indexOf('body.ui-clean-view #first-run-launcher'),
    css.indexOf(
      'display: none',
      css.indexOf('body.ui-clean-view #first-run-launcher'),
    ),
  );
  const inCss = [
    ...hideRule.matchAll(/body\.([a-z-]+) #first-run-launcher/g),
  ].map((m) => m[1]);
  assert.deepEqual(
    inCss.sort(),
    [...EXCLUSIVE_SURFACE_CLASSES].sort(),
    'every screen-claiming surface must appear in BOTH lists',
  );
  assert.match(
    module,
    /export const EXCLUSIVE_SURFACE_CLASSES = Object\.freeze\(\[/,
  );
});

test('exclusiveSurfaceActive reads the live body classes', () => {
  const make = (classes) => ({
    body: { classList: { contains: (name) => classes.includes(name) } },
  });
  assert.equal(exclusiveSurfaceActive(make([])), false);
  for (const name of EXCLUSIVE_SURFACE_CLASSES) {
    assert.equal(
      exclusiveSurfaceActive(make([name])),
      true,
      `${name} must count as exclusive`,
    );
  }
  assert.equal(exclusiveSurfaceActive(make(['some-other-class'])), false);
  assert.equal(exclusiveSurfaceActive(undefined), false);
  assert.equal(exclusiveSurfaceActive({}), false);
});

test('the key handler refuses to act for a card that is not really on screen', () => {
  const module = fs.readFileSync(
    new URL('./firstRunExperience.js', import.meta.url),
    'utf8',
  );
  assert.match(module, /isActive: \(\) => !closing && isTopmost\(\)/);
  // Real visibility, not just the class: the class survives while CSS hides the
  // card, which is precisely how a Scene left an invisible ESC handler armed.
  assert.match(module, /const isTopmost = \(\) =>\s*root\.isConnected/);
  assert.match(
    module,
    /&&\s*root\.getClientRects\(\)\.length > 0 &&\s*!coveredByOverlay\(\);/,
  );
  const keyboard = fs.readFileSync(
    new URL('./ui/surfaceKeyboard.js', import.meta.url),
    'utf8',
  );
  const handler = keyboard.slice(
    keyboard.indexOf('const onKeyDown = (event) => {'),
  );
  assert.match(
    handler.slice(0, handler.indexOf("if (event.key === 'Escape')")),
    /!isActive\(\)/,
    'the handler must bail before consuming anything when it is not topmost',
  );
});

test('an overlay with NO class to watch still disarms the launcher', () => {
  const module = fs.readFileSync(
    new URL('./firstRunExperience.js', import.meta.url),
    'utf8',
  );
  const css = readStylesheet(new URL('../style.css', import.meta.url));

  // The repro, pinned as the stacking it actually is: the attribution lightbox
  // is full-screen ABOVE the card and announces itself with nothing. The card
  // keeps its box, so getClientRects() alone called it visible, ESC dismissed a
  // buried launcher and wrote the session flag while the lightbox stayed open.
  const overlay = css.slice(css.indexOf('.cesium-credit-lightbox-overlay {'));
  assert.match(
    overlay.slice(0, overlay.indexOf('}')),
    /z-index: 9000 !important/,
  );
  const launcher = css.slice(css.indexOf('#first-run-launcher {'));
  assert.match(launcher.slice(0, launcher.indexOf('}')), /z-index: 175/);

  // Answered generically — a hit test at the card's own centre, NOT one more
  // class to keep in step with one more overlay.
  const covered = module.slice(
    module.indexOf('const coveredByOverlay = () => {'),
    module.indexOf('const isTopmost = ()'),
  );
  assert.ok(covered.length > 0, 'coveredByOverlay must exist');
  assert.match(covered, /rect\.left \+ rect\.width \/ 2/);
  assert.match(covered, /rect\.top \+ rect\.height \/ 2/);
  assert.match(covered, /return Boolean\(hit\) && !root\.contains\(hit\);/);

  // ...and every inconclusive answer is UNCOVERED, so a guard added to stop the
  // launcher acting under an overlay can never become why ESC stopped working.
  assert.match(
    covered,
    /if \(typeof documentRef\.elementFromPoint !== 'function'\) return false;/,
  );
  assert.match(
    covered,
    /if \(!\(rect\.width > 0 && rect\.height > 0\)\) return false;/,
  );
  assert.match(covered, /\} catch \{\s*\n\s*return false;\s*\n\s*\}/);
});

test('one ESC does one thing — a Cockpit utility disclosure stops later document listeners', () => {
  const ui = fs.readFileSync(
    new URL('./ui/radioBindings.js', import.meta.url),
    'utf8',
  );

  // stopPropagation() does NOT stop later listeners on the SAME document. The
  // Context Radio disclosure that once raced the launcher this way is gone, and
  // Cockpit's utility disclosures never share the screen with the launcher, but
  // they own the same contract: their capture handler is the only one that can
  // keep a later document listener (Cockpit exit, the launcher) off the key, and
  // only the immediate form does it.
  const utilityEsc = ui.slice(
    ui.indexOf('if (!displayOpen && !radioOpen) return;'),
  );
  const claim = utilityEsc.slice(
    0,
    utilityEsc.indexOf('setCockpitDisclosure(kind, false'),
  );
  assert.match(claim, /event\.preventDefault\(\);/);
  assert.match(claim, /event\.stopImmediatePropagation\(\);/);
  assert.doesNotMatch(
    claim,
    /event\.stopPropagation\(\);/,
    'the plain form leaves later document listeners acting on the same key',
  );

  // Belt on the launcher side: a key another surface already marked is not ours,
  // whether or not that surface remembered to silence us.
  const keyboard = fs.readFileSync(
    new URL('./ui/surfaceKeyboard.js', import.meta.url),
    'utf8',
  );
  const handler = keyboard.slice(
    keyboard.indexOf('const onKeyDown = (event) => {'),
  );
  assert.match(
    handler.slice(0, handler.indexOf("if (event.key === 'Escape')")),
    /event\.defaultPrevented\) return;/,
    "a marked key must be somebody else's key",
  );
});

test('a refused write takes the tick back instead of promising "never again"', () => {
  // The write stays best-effort; the OUTCOME is now reported, because a box left
  // ticked after a refused write tells the visitor the launcher is gone for good
  // while it is already guaranteed to return next session.
  const blocked = {
    getItem: () => null,
    setItem: () => {
      throw new Error('blocked');
    },
    removeItem: () => {
      throw new Error('blocked');
    },
  };
  assert.equal(setFirstRunSuppressed(true, blocked), false);
  assert.equal(setFirstRunSuppressed(false, blocked), false);
  // No storage area at all is a refusal too — nothing was persisted either way.
  assert.equal(setFirstRunSuppressed(true, null), false);
  assert.equal(setFirstRunSuppressed(false, null), false);
  // ...and a working store still reports success, or the checkbox would revert
  // on every tick and the pin above would be measuring nothing.
  const working = memoryStorage(FIRST_RUN_STORAGE_KEY);
  assert.equal(setFirstRunSuppressed(true, working), true);
  assert.equal(working.read(), 'suppressed');
  assert.equal(setFirstRunSuppressed(false, working), true);
  assert.equal(working.read(), null);
  // The rendered checkbox reverting is firstRunLauncherView.test.mjs.
});

test('a surface class that never clears is an ACCEPTED no-show, not a timer', () => {
  const module = fs.readFileSync(
    new URL('./firstRunExperience.js', import.meta.url),
    'utf8',
  );

  // A "reveal anyway after N seconds" would trade a benign no-show for the card
  // punching through a recording in progress — recordings run long, and none of
  // the four classes is restored at startup, so a blocked init is an error path.
  // The slice deliberately spans the note AND the function it governs: a pin
  // that stopped at the comment would let a timer be added one line below the
  // paragraph saying there isn't one.
  const accepted = module.slice(
    module.indexOf('ACCEPTED, DELIBERATELY NOT TIMED OUT'),
    module.indexOf('  const onViewportResize'),
  );
  assert.ok(
    accepted.length > 0,
    'the acceptance must be written where the next editor will read it',
  );
  assert.match(
    accepted,
    /const syncToExclusiveSurfaces = \(\) => \{/,
    'the pin must cover the function the note governs, not just the note',
  );
  assert.doesNotMatch(
    accepted,
    /setTimeout|setInterval/,
    'the acceptance is the decision NOT to time this out',
  );
});

test('the scroll fade only appears when the list really overflows', () => {
  const module = fs.readFileSync(
    new URL('./firstRunExperience.js', import.meta.url),
    'utf8',
  );
  const css = readStylesheet(new URL('../style.css', import.meta.url));
  // A fade on a card where all five tiles fit promises a sixth mission that does
  // not exist, which is worse than no affordance at all. The measured flag is
  // firstRunLauncherView.test.mjs; the CSS must be gated on that flag, never on the media query alone.
  assert.match(
    css,
    /\.first-run-choices\[data-scrollable='true'\] \{[\s\S]*?mask-image/,
  );
  const bareFade =
    css.match(/^\s*\.first-run-choices \{[\s\S]*?\n\}/m)?.[0] || '';
  assert.doesNotMatch(
    bareFade,
    /mask-image/,
    'the fade must never apply unconditionally',
  );
  // Rotating a phone changes which tiles fit, so it re-measures.
  assert.match(module, /addEventListener\?\.\('resize', onViewportResize\)/);
  assert.match(module, /removeEventListener\?\.\('resize', onViewportResize\)/);
});

test('the launcher yields on engage and waits when a surface is already up', () => {
  const module = fs.readFileSync(
    new URL('./firstRunExperience.js', import.meta.url),
    'utf8',
  );
  // Both directions from one observer: yield if it is up and something takes
  // the screen; wait to reveal if something already has it.
  assert.match(
    module,
    /if \(revealed && blocked\) yieldToExclusiveSurface\(\);\s*\n\s*else if \(!revealed && !blocked\) reveal\(\);/,
  );
  // Yielding is session-scoped and must not steal focus from the new surface.
  assert.match(module, /dismiss\(\{ restoreFocus: false \}\)/);
  // A cheap attribute watch, not a per-frame poll — the render governor must
  // not see a new hold because of onboarding chrome.
  assert.match(module, /attributes: true,\s*attributeFilter: \['class'\]/);
  assert.match(module, /surfaceObserver\?\.disconnect\(\)/);
  assert.doesNotMatch(
    module,
    /setInterval|requestAnimationFrame\(function poll/,
  );
});

// ── Per-mission behavior ─────────────────────────────────────────────────────

function missionSpy({
  layerResult = () => true,
  globe = async () => ({ ok: true }),
} = {}) {
  const calls = { layerIds: [], globeFlights: 0 };
  return {
    calls,
    deps: {
      setLayerEnabled: async (layerId) => {
        calls.layerIds.push(layerId);
        return layerResult(layerId);
      },
      flyToGlobe: async () => {
        calls.globeFlights += 1;
        return globe();
      },
    },
  };
}

test('the menu is the three owner-ordered missions', () => {
  // INFRASTRUCTURE was removed after the owner playtested it: enabling all
  // three bundled layers at once put ~5,700 entities on a full-earth view and
  // tanked the frame rate. The layers stay reachable by hand and by voice; what
  // went is the one-click globe-scale dump. Restoring the tile needs the
  // globe-LOD declutter first. Live Contacts was dropped from the product, so
  // it is not offered as a starting mission either.
  assert.deepEqual(Object.keys(FIRST_RUN_MISSIONS), [
    'space-missions',
    'environmental',
    'explore',
  ]);
  assert.equal(
    FIRST_RUN_MISSIONS.infrastructure,
    undefined,
    'the infrastructure mission must be gone, not dormant',
  );
  assert.equal(
    FIRST_RUN_MISSIONS.contacts,
    undefined,
    'the contacts mission must be gone, not dormant',
  );
});

test('Space Missions switches on its layer like a row click, without a flight', async () => {
  const spy = missionSpy();
  const outcome = await runFirstRunChoice('space-missions', spy.deps);
  assert.equal(outcome.ok, true);
  assert.deepEqual(spy.calls.layerIds, ['rocket-launches']);
  assert.equal(spy.calls.globeFlights, 0, 'the layer frames the globe itself');

  const refused = missionSpy({ layerResult: () => false });
  const failed = await runFirstRunChoice('space-missions', refused.deps);
  assert.equal(failed.ok, false);
  assert.deepEqual(failed.failedLayerIds, ['rocket-launches']);
});

test('Environmental enables BOTH its feeds and pulls out to the globe', async () => {
  const spy = missionSpy();
  const outcome = await runFirstRunChoice('environmental', spy.deps);
  assert.equal(outcome.ok, true);
  assert.deepEqual(spy.calls.layerIds, ['earthquakes', 'local-firms']);
  assert.equal(spy.calls.globeFlights, 1);
});

test('the mission a tab chose is remembered for that tab only', () => {
  const session = memoryStorage(FIRST_RUN_CHOICE_KEY);
  assert.equal(rememberFirstRunChoice('explore', session), true);
  assert.equal(session.read(), 'explore');
  assert.equal(readFirstRunChoice(session), 'explore');

  // A mission this build no longer offers never replays anything.
  assert.equal(
    readFirstRunChoice(memoryStorage(FIRST_RUN_CHOICE_KEY, 'infrastructure')),
    null,
  );
  assert.equal(
    rememberFirstRunChoice('infrastructure', memoryStorage(FIRST_RUN_CHOICE_KEY)),
    false,
  );
});

test('choosing a mission records it for the replay', () => {
  const module = fs.readFileSync(
    new URL('./firstRunExperience.js', import.meta.url),
    'utf8',
  );
  assert.match(module, /rememberFirstRunChoice\(choice, sessionStorageRef\)/);
});

// A reload replays the chosen mission's framing instead of its layers: the
// feeds Explore shows are Smart Layers' automatic set at the globe band, at the
// non-explicit 'smart' origin, so nothing about them is durable and the
// pull-out is what settles the band again.
test('Explore replays its globe framing, which is what wakes Smart Layers', async () => {
  let flights = 0;
  const flyToGlobe = async () => {
    flights += 1;
  };
  assert.equal(
    await replayFirstRunFraming({ choice: 'explore', atGlobeBand: true, flyToGlobe }),
    true,
  );
  assert.equal(flights, 1, 'the pull-out is the replay');
});

test('the replay never fights a link, the launcher, an altitude, or another mission', async () => {
  let flights = 0;
  const flyToGlobe = async () => {
    flights += 1;
  };
  const skipped = [
    { choice: 'explore', atGlobeBand: true, isAuthoredShare: true },
    { choice: 'explore', atGlobeBand: true, launcherVisible: true },
    // A restore that came back at another altitude is the visitor's own view:
    // the pull-out would override it, and the feeds return there anyway.
    { choice: 'explore', atGlobeBand: false },
    // A caller that forgets the guard replays nothing.
    { choice: 'explore' },
    { choice: 'environmental', atGlobeBand: true },
    { choice: 'space-missions', atGlobeBand: true },
    { choice: null, atGlobeBand: true },
  ];
  for (const options of skipped)
    assert.equal(
      await replayFirstRunFraming({ ...options, flyToGlobe }),
      false,
      JSON.stringify(options),
    );
  assert.equal(flights, 0);
});

test('the tile is the FULLY CONFIGURED experience: quakes and fires together', () => {
  // Owner ruling, 2026-08-23: the launcher optimizes for the configured app, so
  // ENVIRONMENTAL means live USGS earthquakes AND NASA FIRMS active fires.
  const environmental = FIRST_RUN_MISSIONS.environmental;
  assert.deepEqual(environmental.layerIds, ['earthquakes', 'local-firms']);

  // Keyless, FIRMS says so on its layer row and in the global chip (both
  // KEY REQUIRED), and the note says where the chip's ending comes from.
  const module = fs.readFileSync(
    new URL('./firstRunExperience.js', import.meta.url),
    'utf8',
  );
  const table = module.slice(
    module.indexOf('  environmental: Object.freeze({'),
    module.indexOf('  explore:'),
  );
  assert.match(table, /KEY REQUIRED/);
  assert.match(table, /src\/loadingFeedback\.js/);
  assert.match(table, /global status chip\s+\/\/\s+ends KEY REQUIRED/);
});

test('every visitor gets the same tile — there is no degraded keyless variant', async () => {
  // The mission does not branch on configuration: it asks for both layers for
  // everyone, and a keyless FIRMS reports its own state at its own row rather
  // than changing what the tile does.
  const spy = missionSpy({ layerResult: () => true });
  const outcome = await runFirstRunChoice('environmental', spy.deps);
  assert.equal(outcome.ok, true);
  assert.deepEqual(outcome.failedLayerIds, []);
  assert.deepEqual(spy.calls.layerIds, ['earthquakes', 'local-firms']);
  const module = fs.readFileSync(
    new URL('./firstRunExperience.js', import.meta.url),
    'utf8',
  );
  assert.doesNotMatch(
    module.slice(module.indexOf('export async function runFirstRunChoice')),
    /FIRMS_MAP_KEY|hasKey|keyless\s*\?/,
    'the mission must not fork on whether a key is configured',
  );
});

test('a refused layer fails the mission by name, and a stalled flight never does', async () => {
  const refused = missionSpy({ layerResult: (id) => id !== 'earthquakes' });
  const outcome = await runFirstRunChoice('environmental', refused.deps);
  assert.equal(outcome.ok, false);
  assert.deepEqual(outcome.failedLayerIds, ['earthquakes']);

  // The globe flight is framing. A cancelled or throwing flight is not a failure.
  const flightDown = missionSpy({
    globe: () => {
      throw new Error('cancelled');
    },
  });
  assert.equal(
    (await runFirstRunChoice('environmental', flightDown.deps)).ok,
    true,
  );
});

test('Explore manually touches nothing at all, and an unknown choice is inert', async () => {
  const spy = missionSpy();
  assert.equal((await runFirstRunChoice('explore', spy.deps)).ok, true);
  assert.deepEqual(spy.calls, { layerIds: [], globeFlights: 0 });
  assert.equal((await runFirstRunChoice('nope', spy.deps)).ok, false);
  assert.deepEqual(spy.calls, { layerIds: [], globeFlights: 0 });
});

// ── Defaults interplay: what a mission is allowed to persist ─────────────────

test('no mission writes a preference the visitor did not choose by picking it', () => {
  const module = fs.readFileSync(
    new URL('./firstRunExperience.js', import.meta.url),
    'utf8',
  );
  const code = module.slice(
    module.indexOf('export function shouldShowFirstRun'),
  );

  // Layer enables ARE durable in this app and a mission tile IS that choice, so
  // they run at the same origin a click on those rows uses.
  assert.match(code, /setEnabled\(layerId, true, \{ origin: 'user' \}\)/);

  // Detection is owned by the reasonable-defaults landing and, while Contacts is
  // active, by contactsDetectionPolicy. A mission has no opinion on any of it.
  for (const forbidden of [
    '_detectionUserOverridden',
    '_setDetectionMode',
    '_applyDetectionPreset',
    '_setDetectionAllocation',
    'setDetectionTuning',
    // 3D models and feather default to origin 'user' and would persist a choice
    // nobody made by picking a mission.
    '_setModels3dEnabled',
    '_setModels3dMode',
    '_setModels3dParams',
    'setFeather',
  ]) {
    assert.doesNotMatch(
      code,
      new RegExp(forbidden),
      `a mission must never touch ${forbidden}`,
    );
  }

  // No mission writes panel chrome: the globe missions open no panel at all,
  // and Space Missions' panel opens the way its layer row's switch opens it.
  assert.doesNotMatch(code, /setPanelCollapsed/);
  assert.doesNotMatch(code, /setContextMode/);
});

test('the decision table is written down where the next editor will read it', () => {
  const module = fs.readFileSync(
    new URL('./firstRunExperience.js', import.meta.url),
    'utf8',
  );
  assert.match(
    module,
    /MISSION → APP STATE, AND WHAT IT IS ALLOWED TO PERSIST/,
  );
  for (const row of ['TOUCHED, DURABLE', 'TOUCHED, SESSION', 'NOT TOUCHED']) {
    assert.ok(
      module.includes(row),
      `decision table is missing its "${row}" rows`,
    );
  }
  assert.match(module, /SHOW POLICY/);
});

// ── Markup, startup ordering, accessibility ─────────────────────────────────

test('markup, startup ordering and accessibility remain pinned', async () => {
  const html = await renderApplicationHtml(
    fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'),
  );
  const startup = fs.readFileSync(
    new URL('./app/startupChrome.js', import.meta.url),
    'utf8',
  );
  const css = readStylesheet(new URL('../style.css', import.meta.url));

  assert.match(
    html,
    /id="first-run-launcher" role="dialog"[^>]*aria-labelledby="first-run-title"[^>]*tabindex="-1"[^>]*hidden/,
  );
  assert.equal((html.match(/data-first-run-choice=/g) || []).length, 1);
  assert.match(html, /data-first-run-choice="explore"/);
  assert.doesNotMatch(html, /data-first-run-next/);
  assert.doesNotMatch(html, /data-first-run-mode="analyst"/);
  assert.ok(
    html.includes('<h2 id="first-run-title">Your window to the world</h2>'),
    'the 1-screen welcome headline uses the unified brand tagline',
  );
  assert.ok(
    html.includes('YOUR WINDOW TO THE WORLD'),
    'SceneChromeView uses the unified brand tagline',
  );
  assert.ok(
    html.includes(
      '<p id="first-run-description">It feels like a forbidden cockpit—then you realize the sources are public and the data is real.</p>',
    ),
    'the maintainer-authored first-run line stays verbatim',
  );
  assert.match(
    html,
    /data-first-run-status[^>]*role="status"[^>]*aria-live="polite"/,
  );
  assert.match(
    html,
    /<input type="checkbox" class="ui-checkbox__input" data-first-run-suppress\s*\/?>/,
  );

  assert.match(startup, /styleManager\.initialRestorePromise/);
  assert.match(
    startup,
    /loadingScreen\.classList\.add\('hidden'\);\s*revealAfterCover\(\);/,
  );
  assert.match(
    startup,
    /initializeWelcome\?\.\(\{ styleManager, dataManager \}\)/,
  );

  assert.match(css, /body\.ui-clean-view #first-run-launcher/);
  assert.match(css, /body\.recording-mode #first-run-launcher/);
  // Scoped, not a bare search: style.css has other reduced-motion blocks, and
  // matching one of THOSE would let the launcher's own opt-out be deleted.
  const reducedMotion = [
    ...css.matchAll(
      /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g,
    ),
  ].map((match) => match[1]);
  assert.ok(
    reducedMotion.some(
      (block) =>
        block.includes('#first-run-launcher') &&
        block.includes('.first-run-choices'),
    ),
    'the launcher must keep its OWN prefers-reduced-motion block, covering the card and the scrolling list',
  );
  // The card must be click-through until revealed and again while it fades out.
  const base = css.slice(
    css.indexOf('#first-run-launcher {'),
    css.indexOf('#first-run-launcher.visible'),
  );
  assert.match(base, /pointer-events: none/);
  assert.match(
    css,
    /#first-run-launcher\.visible \{[\s\S]*?pointer-events: auto/,
  );
  // The card is a flex column so its mission list can scroll on a short
  // viewport — and an AUTHOR `display` on this id outranks the UA's
  // `[hidden] { display: none }`, which would strand the card in the
  // accessibility tree until it is revealed or removed.
  assert.match(base, /display: flex/);
  assert.match(base, /max-height: calc\(100dvh/);
  assert.match(css, /#first-run-launcher\[hidden\] \{\s*display: none;\s*\}/);
  // Only the mission list may scroll: the heading, checkbox and status line
  // have to stay on screen at every height.
  const choicesBlock = css.match(/\.first-run-choices \{([^}]*)\}/)?.[1] || '';
  assert.match(choicesBlock, /min-height: 0;/);
  assert.match(choicesBlock, /overflow-y: auto;/);
});

test('reduced motion stops every first-run animation, however specific', () => {
  const css = fs.readFileSync(
    new URL('./ui/styles/first-run.css', import.meta.url),
    'utf8',
  );
  // Every rule that starts an infinite animation must be matched by a
  // reduced-motion rule at least as specific, or the animation keeps running.
  const reduced = [
    ...css.matchAll(
      /@media \(prefers-reduced-motion: reduce\) \{([\s\S]*?)\n\}/g,
    ),
  ]
    .map((m) => m[1])
    .join('\n');
  const squash = (selector) => selector.replace(/\s+/g, ' ').trim();
  const reducedSelectors = new Set(
    [...reduced.matchAll(/([^{}]+)\{[^}]*animation: none/g)].flatMap((m) =>
      m[1].split(/,(?![^(]*\))/).map(squash),
    ),
  );
  const animated = [
    ...css.matchAll(/([^{}@]+)\{[^}]*animation: [^;]*infinite/g),
  ]
    .flatMap((m) => m[1].split(/,(?![^(]*\))/).map(squash))
    .filter((selector) => !selector.startsWith('/*'));
  assert.ok(animated.length > 5, 'found the animated rules');
  const covered = (selector) => {
    if (reducedSelectors.has(selector)) return true;
    // An :is() group in the reduced block covers each of its members.
    return [...reducedSelectors].some((reducedSelector) => {
      const group = reducedSelector.match(/^(.*) :is\(([^)]*)\)$/);
      return (
        group &&
        group[2]
          .split(',')
          .map((part) => `${group[1]} ${part.trim()}`)
          .includes(selector)
      );
    });
  };
  const missing = animated.filter((selector) => !covered(selector));
  assert.deepEqual(missing, [], 'animations reduced motion leaves running');
});

test('the welcome backdrop softens the globe and rails without blocking pointer input', () => {
  const css = fs.readFileSync(
    new URL('./ui/styles/first-run.css', import.meta.url),
    'utf8',
  );
  const backdrop = css.match(/\.first-run-backdrop \{([^}]*)\}/)?.[1] || '';
  assert.match(backdrop, /background: rgba\(3, 8, 14, 0\.48\);/);
  assert.match(backdrop, /backdrop-filter: blur\(2px\);/);
  assert.match(backdrop, /pointer-events: none;/, 'click-through');
});

test('the Stories announcement waits behind the welcome card', () => {
  const css = fs.readFileSync(
    new URL('./ui/styles/first-run.css', import.meta.url),
    'utf8',
  );
  // Hidden, not consumed: the popup keeps its unseen state and appears once
  // the card is dismissed.
  assert.match(
    css,
    /body:is\(\.launcher-shown \*, #first-run-launcher\) #gev-stories #hPop,\s*body\.first-run-opening-stories #gev-stories #hPop \{\s*visibility: hidden;\s*pointer-events: none;\s*\}/,
  );
  // The selector only works while Stories still renders the popup as #hPop
  // inside #gev-stories.
  const stories = fs.readFileSync(
    new URL('./ui/views/StoriesView.vue', import.meta.url),
    'utf8',
  );
  const root = stories.indexOf('<div id="gev-stories"');
  const popup = stories.indexOf('id="hPop"');
  assert.ok(root >= 0, 'StoriesView renders #gev-stories');
  assert.ok(popup > root, 'StoriesView renders #hPop inside #gev-stories');
});

test('the card closes without a keyboard: the ESC hint is a button, kept on phones', async () => {
  const html = await renderApplicationHtml(
    fs.readFileSync(new URL('../index.html', import.meta.url), 'utf8'),
  );
  // The whole stylesheet, so a hide rule added in any other file is caught too.
  const css = readStylesheet(new URL('../style.css', import.meta.url));
  const header = html.slice(
    html.indexOf('class="first-run-header"'),
    html.indexOf('id="first-run-title"'),
  );
  assert.match(
    header,
    /<button type="button" class="[^"]*\bfirst-run-dismiss\b[^"]*" data-first-run-dismiss>/,
  );
  assert.match(header, />SKIP · ESC</);
  assert.match(header, />SKIP</);
  // It closes the way ESC does, through the one dismiss path, so the session
  // flag and focus handling are the same: firstRunLauncherView.test.mjs.
  // Phones used to hide the hint, leaving no way out but picking a mission.
  assert.doesNotMatch(css, /\.first-run-dismiss\s*\{[^}]*display:\s*none/);
  // A 44px touch target that does not add to the header row's height.
  assert.match(
    css,
    /\.first-run-dismiss::before \{[^}]*position: absolute;[^}]*height: 44px;/,
  );
  assert.doesNotMatch(css, /\.first-run-dismiss \{[^}]*min-height/);
  // Touch screens read SKIP rather than a key they do not have.
  assert.match(
    css,
    /@media \(hover: none\) and \(pointer: coarse\) \{\s*\.first-run-dismiss-key \{\s*display: none;/,
  );
});

test('a short landscape phone keeps the card inside the viewport', () => {
  const css = readStylesheet(new URL('../style.css', import.meta.url));
  // Above the tab bar, never taller than the space left between it and the top.
  assert.match(
    css,
    /body\.mobile-shell #first-run-launcher \{[^}]*bottom: calc\(5\.8rem \+ env\(safe-area-inset-bottom, 0px\)\);[^}]*max-height: calc\(100dvh - 6\.55rem - env\(safe-area-inset-bottom, 0px\)\);/,
  );
});

test('the launcher keeps focus, restores it, and never disables the focused button', () => {
  const module = fs.readFileSync(
    new URL('./firstRunExperience.js', import.meta.url),
    'utf8',
  );
  // aria-disabled, never the `disabled` property: disabling a focused button
  // drops the keyboard to <body> and strands the visitor outside the launcher
  // (firstRunLauncherView.test.mjs renders it).
  assert.doesNotMatch(module, /\.disabled = /);
  // Tab cycles inside the launcher once focus is in it, and ESC always
  // releases it.
  const keyboard = fs.readFileSync(
    new URL('./ui/surfaceKeyboard.js', import.meta.url),
    'utf8',
  );
  assert.match(module, /keyboard\.activate\(\)/);
  assert.match(module, /keyboard\.deactivate\(\{ restoreFocus \}\)/);
  assert.match(keyboard, /event\.key !== 'Tab'/);
  assert.match(keyboard, /event\.key === 'Escape'/);
  assert.match(keyboard, /target\?\.focus/);
  // Capture phase, so the app's global letter hotkeys cannot eat the launcher's keys.
  assert.match(keyboard, /addEventListener\('keydown', onKeyDown, true\)/);
});

test('the DISPLAY rail starts collapsed on a first run, and a stored choice wins', () => {
  const ui = fs.readFileSync(
    new URL('./ui/panelPositionControls.js', import.meta.url),
    'utf8',
  );
  // The rail opened by default to advertise HUD / DETECT / 3D. Those default ON
  // now, so it was opening to offer controls for things already happening —
  // while competing with the mission card for the one first impression there is.
  assert.match(
    ui,
    /if \(panelId === 'pp-toggles' && stored === null\) collapsed = true;/,
    'first run must leave DISPLAY collapsed',
  );
  // The first-run default may only apply when NOTHING is stored: a visitor who
  // opened the rail keeps it open, and one who closed it keeps it closed.
  const block = ui.slice(
    ui.indexOf(
      'stored = localStorage.getItem(this._panelCollapseStorageKey(panelId))',
    ),
  );
  const guard = block.slice(0, block.indexOf('panelEl.classList.toggle'));
  assert.match(guard, /if \(stored === '1'\) collapsed = true;/);
  assert.match(guard, /if \(stored === '0'\) collapsed = false;/);
  assert.ok(
    guard.indexOf("stored === '0'") < guard.indexOf('pp-toggles'),
    'the stored-state reads must come before the first-run default',
  );
});

// ── Voice: instruction-only, tool schema unchanged ─────────────────────

test('the voice TOOL SCHEMA matches the pinned contract — the mission mapping is instructions only', () => {
  // Analyst layers and the separate satellite-pass tool deliberately extend the schema.
  // Canonical serialization pins every tool name, description, property and
  // ordering while allowing source formatting. Derived from the unchanged
  // release schema before formatting (the previous source-byte pin passed).
  // show_street_level (street-level photos) is a later, separate tool, and
  // so are control_time (the world timeline) and filter_flights (the Flights
  // layer's categories, airlines and types).
  // Pin the complete production schema before projecting the first-run contract.
  // control_time and filter_flights add two tools, and move_camera says a
  // globe rotation from close in zooms out first. control_cockpit can name the
  // aircraft to ride and reports candidates; annotate_map flyTo and
  // resolve_area radiusM describe what they do. analyst_query and
  // control_cockpit add enableLayers, and control_time and filter_flights
  // describe their results. Action tools say they turn their layer on, and
  // control_cockpit and resolve_area's AREA_TIMEOUT describe what they do.
  // control_cockpit's aircraft says analyst_query can find one to name,
  // and that in Cockpit it switches the ride. Mapped installations expose
  // originalName to analyst queries. find_imagery's source gains s2 and
  // guidance for the size and sources-off refusals.
  // Extended spotlight_entities adds mode, layers, vesselCategory, flag,
  // minMagnitude, maxMagnitude, minFrpMw, maxFrpMw, and spatial region scoping.
  // Unified analyst_query.show replaces model-facing spotlight_entities and
  // legacy analyst_query.spotlight, adds vesselCategory and flag to ships,
  // and clarifies kind="region" vs kind="radius" and sortBy field names.
  // run_workflow adds one tool.
  assert.equal(
    crypto
      .createHash('sha256')
      .update(JSON.stringify(GEV_REALTIME_TOOLS))
      .digest('hex'),
    'a0264701610d87a4e79594c6ec53ce22a488c82d5ea71ff7fa334323fc34ef26',
    'the production voice tool contract changed',
  );
  const legacyTools = structuredClone(GEV_REALTIME_TOOLS).filter(
    (tool) =>
      ![
        'set_cyber_sonar',
        'resolve_area',
        'find_imagery',
        'osm_query',
        'show_street_level',
        'open_stories',
        'control_time',
        'filter_flights',
        'clear_spotlight',
        'run_workflow',
      ].includes(tool.name),
  );
  // Unified analyst_query adds `show`; strip it for the legacy pin.
  const analystProps = legacyTools.find((tool) => tool.name === 'analyst_query')
    .parameters.properties;
  assert.deepEqual(analystProps.show?.enum, [
    'list',
    'highlight',
    'only',
    'hide',
  ]);
  delete analystProps.show;
  const hudLayout = legacyTools.find((tool) => tool.name === 'set_hud')
    .parameters.properties.layout;
  assert.deepEqual(hudLayout.enum, ['tactical', 'minimal']);
  // Operator and then Cyber were retired; first-run missions still change
  // no tools.
  hudLayout.enum = ['tactical', 'operator', 'minimal'];
  const cameraMotion = legacyTools.find((tool) => tool.name === 'move_camera')
    .parameters.properties.motion;
  assert.deepEqual(cameraMotion.enum, [
    'orbit',
    'pan',
    'tilt',
    'rotate',
    'rotate_globe',
    'stop',
  ]);
  // Snow is retired from set_visual_style; restore it to keep the legacy pin.
  const visualStyle = legacyTools.find(
    (tool) => tool.name === 'set_visual_style',
  ).parameters.properties.style;
  assert.deepEqual(visualStyle.enum, [
    'normal',
    'retro',
    'surveillance',
    'thermal',
    'anime',
    'noir',
  ]);
  visualStyle.enum = [...visualStyle.enum, 'snow'];
  // Tilt to an angle adds pitchDeg and rewords direction; restore
  // the legacy camera fields to keep the pin.
  const cameraTool = legacyTools.find((tool) => tool.name === 'move_camera');
  // A globe rotation from close in zooms out first instead of refusing;
  // restore the legacy sentence.
  assert.ok(
    cameraTool.description.endsWith(' From close in it zooms out first.'),
  );
  cameraTool.description = cameraTool.description.replace(
    ' From close in it zooms out first.',
    ' It checks fit and may refuse.',
  );
  const camera = cameraTool.parameters.properties;
  assert.equal(camera.pitchDeg.type, 'number');
  delete camera.pitchDeg;
  camera.direction.description =
    'Required for pan/tilt/rotate; orbit/rotate_globe default right.';
  // Restore the legacy panel list and wording before checking the mission pin.
  const panel = legacyTools.find((tool) => tool.name === 'set_panel_open');
  const panels = panel.parameters.properties.panelId;
  const contextPanels = [
    'camera-settings',
    'space-missions-panel',
    'street-level-panel',
  ];
  for (const id of contextPanels) assert.ok(panels.enum.includes(id));
  panels.enum = panels.enum.filter((id) => !contextPanels.includes(id));
  // Restore the pre-Context descriptions and mode arguments for the upstream pin.
  panel.description =
    'Visual/Visual Presets/styles/filters/map sources=pp-toggles; Scenes/saved scenes=scene-panel; Voice Settings=voice-settings; voice control/Preview=voice-preview; Provider Settings/API keys=provider-settings. Voice panels exit Cockpit directly.';
  const contextMode = legacyTools.find(
    (tool) => tool.name === 'set_context_mode',
  );
  contextMode.description =
    'Enter/exit Contacts or Space Missions only when explicitly requested; opening Context alone uses set_panel_open.';
  contextMode.parameters.properties.mode.enum = [
    'off',
    'contacts',
    'flights',
    'space-missions',
    'missions',
  ];
  contextMode.parameters.properties.mode.description =
    'Use off to exit context mode.';
  legacyTools.find((tool) => tool.name === 'control_cctv').description =
    'CCTV camera operations: enable/disable the layer, select a camera by name, next/prev/nearest/focus, toggle coverage wedges / projection overlay / auto-hop, "viewshed" for color-coded per-camera coverage volumes, and "adjust" for the on-camera calibration gizmo.';
  // Cockpit entry can name the aircraft to ride, a later argument.
  delete legacyTools.find((tool) => tool.name === 'control_cockpit').parameters
    .properties.aircraft;
  // Cockpit entry and analyst queries can turn their layers that are off on,
  // a later argument.
  for (const name of ['control_cockpit', 'analyst_query'])
    delete legacyTools.find((tool) => tool.name === name).parameters.properties
      .enableLayers;
  const block = JSON.stringify(legacyTools);
  // Re-derived for the voice layer manifest (generated layer enums, alias and
  // field hints), point-and-ask's pointer/referent arguments and the prompt
  // consolidation (shorter analyst, annotate_map and ISS wording), plus the
  // referent-only track_entity alternative (kept out of the model-facing
  // schema, which may not carry top-level anyOf), and Contacts requested-radius
  // list descriptions; the missions still ride existing tools.
  // Street Level and GNSS extend the manifest; broadcast caveats describe tracked and analyst aircraft.
  // Air quality includes station fields. First-run missions add no tools.
  // Globe rotation adds one camera motion and its descriptions; Globe View
  // framing/default guidance updates only move_camera and mode descriptions.
  // Radio markup and the complete production-request comparison pin locality.
  // Panel adds timeout and named voice/provider targets; consolidated guidance
  // preserves the mission mapping and globe-rotation arguments.
  // S2 GhostMaps extends the generated layer enums; both feature contracts remain.
  // The layer alias hint leaves out aliases the layer id already spells.
  // The Tools panel adds one set_panel_open target; Sea Marks and Ski
  // Pistes extend the generated layer enums and alias hint; voice geometry
  // adds the analyst area scopes and the osm-places layer.
  // control_cockpit states the own-layer entry rule (Contacts not required).
  // Fire Perimeters queries add lastGrowthTime.
  // control_cockpit says entry can name the aircraft and reports candidates;
  // annotate_map flyTo says it accepts far places.
  // analyst_query names layersOff where it said off layers are turned on;
  // control_cockpit says an entry whose targetLayer is off fails with layerOff.
  // track_entity (fires) and frame_overhead say they turn their layer on;
  // control_cockpit's entry/exit and resolve_area's AREA_TIMEOUT describe
  // what they do. track_entity says a named layer that is off is turned on.
  // control_radio says what each action does (which ones make sound).
  // fly_to_location takes the place by name only; the city preset IDs are gone.
  // Mapped installations expose originalName to analyst queries.
  // analyst_query gains show (list|highlight|only|hide), AIS vesselCategory/flag,
  // and clearer kind="region" vs kind="radius" and sortBy hints;
  // spotlight_entities and legacy analyst_query.spotlight are hidden from model catalogs.
  assert.equal(block.length, 31831, 'serialized tool schema length drifted');
  assert.equal(
    crypto.createHash('sha256').update(block).digest('hex'),
    'b201073e696e625611355770f53ce9dec49a0d14ad20de2282fae382ce929073',
    'the first-run missions must ride EXISTING tools: no schema edit, no cache bust',
  );
  const instructions = fs.readFileSync(
    new URL('../server/providers/openai/instructions.js', import.meta.url),
    'utf8',
  );

  // ...and the mapping that makes them reachable by voice is one instruction
  // string, whose rollback is deleting that string. Anchored to a LIVE array
  // entry — a quote at the start of its own line — so commenting the paragraph
  // out reads as the removal it is, not as a passing substring match.
  assert.match(
    instructions,
    /\n\s+'NAMED VIEWS are shorthand/,
    'the mission mapping must be an active instruction entry, not commented out',
  );
  const mapping = instructions.slice(
    instructions.indexOf('NAMED VIEWS are shorthand'),
  );
  const paragraph = mapping.slice(0, mapping.indexOf("',\n"));
  for (const layerId of [
    'local-datacenters',
    'local-dams',
    'telegeography-submarine-cables',
    'local-firms',
    'earthquakes',
  ]) {
    assert.ok(
      paragraph.includes(layerId),
      `mapping must name the existing ${layerId} enum value`,
    );
  }
  assert.ok(paragraph.includes('zoom_to_globe'));
  assert.ok(paragraph.includes('set_layer_visibility'));
});

test('every layer a mission drives is already in the shipped set_layer_visibility enum', () => {
  const tool = GEV_REALTIME_TOOLS.find(
    (tool) => tool.name === 'set_layer_visibility',
  );
  const allowedLayers = tool.parameters.properties.layerId.enum;
  const missionLayerIds = Object.values(FIRST_RUN_MISSIONS).flatMap(
    (mission) => mission.layerIds || [],
  );
  assert.ok(missionLayerIds.length > 0);
  for (const layerId of missionLayerIds) {
    assert.ok(
      allowedLayers.includes(layerId),
      `${layerId} must already be an allowed enum value`,
    );
  }
});
