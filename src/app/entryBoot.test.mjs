import test from 'node:test';
import assert from 'node:assert/strict';
import { ShareLinkManager } from '../sharelink.js';
import {
  rearmFirstRunMission,
  shouldShowFirstRun,
} from '../firstRunExperience.js';
import { isCoreSmartLayersPaused } from './smartLayersPause.js';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';

// The live writer's own address: no author mark, so only the history entry
// says whether this page was reloaded or opened from a pasted link.
const LIVE_HASH =
  'v=2&lat=29.3769&lon=-59.9749&alt=46693&heading=360&pitch=-90&style=normal';
// A link `buildLink()` handed out: it stamps `at` into every long-form share.
const SHARE_HASH =
  'v=2&at=1758900000000&lat=10.0000&lon=20.0000&alt=800&style=nvg&l=e';

function storage() {
  const values = new Map();
  return {
    getItem: (key) => values.get(key) ?? null,
    setItem: (key, value) => values.set(key, value),
    removeItem: (key) => values.delete(key),
  };
}

function fakeViewer() {
  return {
    camera: {
      changed: { addEventListener: () => () => {} },
      positionCartographic: { latitude: 0, longitude: 0, height: 1000 },
      heading: 0,
      pitch: -Math.PI / 2,
      roll: 0,
    },
  };
}

function fakeDocument({ launcherShown = false } = {}) {
  const classes = (present = false) => ({ contains: () => present });
  const launcher = { hidden: !launcherShown, getClientRects: () => [] };
  const loading = { classList: classes(true) };
  return {
    hidden: false,
    body: { classList: classes(false) },
    documentElement: { classList: classes(false) },
    getElementById: (id) =>
      id === 'first-run-launcher'
        ? launcher
        : id === 'loading-screen'
          ? loading
          : null,
  };
}

/** A tab whose address and history entry look like the kind under test. */
function installEntry(t, { hash = '', state = null }) {
  const prior = { window: globalThis.window, history: globalThis.history };
  const target = new EventTarget();
  target.location = new URL(`http://localhost/${hash ? `#${hash}` : ''}`);
  globalThis.window = target;
  globalThis.history = { state };
  t.after(() => Object.assign(globalThis, prior));
}

/**
 * Boot every owner that reads the entry, from one parsed address: the share
 * parser, first launch's show decision, Smart Layers' pause gate with the
 * "a share authored elsewhere owns the view" fact `app/tools.js` hands it, and
 * the first-run re-arm. Each is the app's real function; only the tab, the card
 * and the storage are fakes.
 */
function bootEntry(t, { hash = '', state = null, choice = 'explore' }) {
  installEntry(t, { hash, state });
  const manager = new ShareLinkManager(bindFakeCesiumCamera(fakeViewer()));
  const parsed = manager.parseInitialHash();
  // ShareRestoration: any parsed address is share state; only one authored
  // elsewhere is an authored share, which is what the other owners read.
  const authored = Boolean(parsed) && Boolean(parsed.authoredShare);
  const styleManager = {
    hasAuthoredShareState: authored,
    _shareRestoration: { _navigatedShareRestoreActive: false },
  };
  const card = shouldShowFirstRun({
    // Exactly what initFirstRunExperience passes.
    hasShareState:
      styleManager?.hasAuthoredShareState ?? styleManager?.hasShareState,
    storage: storage(),
    sessionStorageRef: storage(),
    location: { search: '' },
  });
  const paused = isCoreSmartLayersPaused({
    doc: fakeDocument(),
    styleManager,
    initialSharePending: () => authored,
  });
  let rearms = 0;
  const woke = rearmFirstRunMission({
    choice,
    isAuthoredShare: authored,
    launcherVisible: false,
    rearm: () => {
      rearms += 1;
    },
  });
  return { parsed, authored, card, paused, woke, rearms };
}

test('every owner reads the entry the same way, for each kind of entry', (t) => {
  const kinds = [
    {
      kind: 'a bare address',
      hash: '',
      state: null,
      authored: false,
      card: true,
      paused: false,
      woke: true,
    },
    {
      // The bug this pins: the app's own long-form address parses as a share
      // state, but the live marker in the entry says this app wrote it.
      kind: 'a reload of the live address',
      hash: LIVE_HASH,
      state: { gevLiveView: true },
      authored: false,
      card: true,
      paused: false,
      woke: true,
    },
    {
      kind: 'an authored share link',
      hash: SHARE_HASH,
      state: null,
      authored: true,
      card: false,
      paused: true,
      woke: false,
    },
    {
      kind: 'a pasted link in a fresh entry',
      hash: LIVE_HASH,
      state: null,
      authored: true,
      card: false,
      paused: true,
      woke: false,
    },
  ];

  for (const expected of kinds) {
    const booted = bootEntry(t, expected);
    const why = expected.kind;
    assert.equal(booted.authored, expected.authored, `${why}: classification`);
    assert.equal(booted.card, expected.card, `${why}: first launch shows`);
    assert.equal(booted.paused, expected.paused, `${why}: Smart Layers pauses`);
    assert.equal(booted.woke, expected.woke, `${why}: first-run re-arm`);
    assert.equal(
      booted.rearms,
      expected.woke ? 1 : 0,
      `${why}: settle requests`,
    );
  }
});
