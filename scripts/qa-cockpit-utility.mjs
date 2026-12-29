#!/usr/bin/env node
/** Focused rendered proof for adaptive Cockpit Display/Radio layout. */
import { trafficFixtureResponse } from './traffic-fixtures.mjs';
import {
  COCKPIT_UTILITY_MIN_TOP_PX,
  COCKPIT_UTILITY_MIN_TOP_RATIO,
  COCKPIT_UTILITY_SIGNAL_GAP_PX,
} from '../src/ui/cockpitPresentation.js';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';
import { stubPlanespotters } from './qa-photo-stub.mjs';

const repoRoot = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
);
const shotsDir =
  process.env.QA_ARTIFACTS_DIR ||
  path.join(repoRoot, 'qa-shots', 'cockpit-utility');
const appUrl = process.env.QA_BASE_URL || 'http://localhost:4173';
const headful = process.argv.includes('--headful');
fs.mkdirSync(shotsDir, { recursive: true });

const chromeCandidates = [
  process.env.PUPPETEER_EXECUTABLE_PATH,
  await puppeteer.executablePath().catch(() => null),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
].filter(Boolean);
const executablePath = chromeCandidates.find((candidate) =>
  fs.existsSync(candidate),
);
const browser = await puppeteer.launch({
  headless: headful ? false : 'new',
  ...(executablePath ? { executablePath } : {}),
  // Metal is a macOS-only ANGLE backend; anywhere else it fails WebGL init.
  args: [
    ...(process.platform === 'darwin'
      ? ['--use-angle=metal', '--enable-gpu']
      : ['--use-gl=angle', '--use-angle=swiftshader']),
    ...(process.platform === 'darwin' ? [] : ['--no-sandbox']),
  ],
});
const page = await browser.newPage();
await stubPlanespotters(page);
const failures = [];
const consoleErrors = [];
const localHttpErrors = [];
page.on('console', (message) => {
  if (
    message.type() === 'error' &&
    !/Failed to load resource.*404/i.test(message.text())
  ) {
    const source = message.location()?.url;
    consoleErrors.push(
      source ? `${message.text()} [${source}]` : message.text(),
    );
  }
});
page.on('pageerror', (error) => consoleErrors.push(error.message));
page.on('response', (response) => {
  const url = new URL(response.url());
  const expectedOptionalTrackMiss =
    response.status() === 404 && url.pathname === '/api/flights/track';
  if (
    url.origin === new URL(appUrl).origin &&
    response.status() >= 400 &&
    !expectedOptionalTrackMiss
  ) {
    localHttpErrors.push(`${response.status()} ${url.pathname}`);
  }
});

const check = (name, passed, detail) => {
  console.log(
    `  [${passed ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`,
  );
  if (!passed) failures.push(name);
};

// Open Cockpit from the tracked aircraft's Context card.
async function openTrackedCard(target) {
  await target.evaluate(async () => {
    const { dataManager, styleManager } = window.__godsEyeView;
    const info = dataManager.layers.get('flights').module.getTrackedInfo();
    if (!info?.icao24)
      throw new Error('No tracked aircraft for the Context entry');
    const [{ applicationPinia }, { useEntityCardStore }] = await Promise.all([
      import('/src/ui/vueRuntime.js'),
      import('/src/ui/stores/entityCard.js'),
    ]);
    const cards = useEntityCardStore(applicationPinia());
    cards.select({ layerId: 'flights', id: info.icao24 }, { follow: false });
    styleManager.setPanelCollapsed('global-context-panel', false, {
      persist: false,
      syncShare: false,
    });
  });
  await target.waitForSelector(
    '#entity-card[data-layer="flights"] [data-entity-cockpit-entry]',
    { visible: true, timeout: 10_000 },
  );
}

async function enterFromCard(target) {
  await openTrackedCard(target);
  await target.click(
    '#entity-card[data-layer="flights"] [data-entity-cockpit-entry]',
  );
}

try {
  await page.setViewport({ width: 1440, height: 900, deviceScaleFactor: 1 });
  await page.setRequestInterception(true);
  const routeQaRequest = (request) => {
    const url = new URL(request.url());
    // These scenarios exercise Context lifecycle and keyboard ownership, not
    // live orbit accuracy. Reuse the tracking suite's fixed element sets so
    // CelesTrak outages cannot invalidate an otherwise clean UI run.
    if (
      url.origin === new URL(appUrl).origin &&
      ['/api/celestrak/active', '/api/celestrak/starlink'].includes(
        url.pathname,
      )
    ) {
      const dense = url.pathname.endsWith('/starlink');
      request.respond({
        status: 200,
        contentType: 'text/plain',
        body:
          (dense
            ? [
                'STARLINK-1007',
                '1 44713U 19074A   24001.50000000  .00016717  00000-0  10270-3 0  9004',
                '2 44713  53.0000 247.4627 0006703 130.5360 325.0288 15.06000000 12345',
              ]
            : [
                'ISS (ZARYA)',
                '1 25544U 98067A   24001.50000000  .00016717  00000-0  10270-3 0  9004',
                '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.49814310 12345',
              ]
          ).join('\n') + '\n',
      });
      return;
    }
    // Space Missions is toggled by the Context cancellation checks below.
    // Its catalog is unrelated to aircraft/Cockpit behavior; keep the network
    // error gate meaningful without depending on Launch Library availability.
    if (
      url.origin === new URL(appUrl).origin &&
      url.pathname === '/api/launches'
    ) {
      request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ results: [] }),
      });
      return;
    }
    if (url.hostname === 'terrain.reearth.land') {
      request.respond(trafficFixtureResponse(request)).catch((error) => {
        consoleErrors.push(`Terrain fixture: ${error.message}`);
      });
      return;
    }
    // This harness verifies UI/lifecycle behavior, not DEM accuracy. Keep an
    // unrelated upstream terrain outage out of the rendered interaction gate.
    if (
      url.origin === new URL(appUrl).origin &&
      url.pathname === '/api/terrain/heights'
    ) {
      const points = (url.searchParams.get('points') || '')
        .split(';')
        .filter(Boolean);
      request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          results: points.map((point) => {
            const [lon, lat] = point.split(',').map(Number);
            return { lon, lat, elevation: 0, geoid: 0, ellipsoid: 0 };
          }),
        }),
      });
      return;
    }
    if (
      url.origin === new URL(appUrl).origin &&
      url.pathname === '/api/vessels'
    ) {
      request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          rows: [],
          source: 'AISStream QA',
          status: 'live',
          error: null,
          refreshing: false,
          newestPositionAt: null,
          lastMessageAt: null,
        }),
      });
      return;
    }
    if (
      url.origin === new URL(appUrl).origin &&
      url.pathname === '/api/military'
    ) {
      request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ msg: 'No error', now: Date.now(), ac: [] }),
      });
      return;
    }
    if (
      url.origin === new URL(appUrl).origin &&
      url.pathname === '/api/flights/track'
    ) {
      request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ path: [] }),
      });
      return;
    }
    if (
      url.origin === new URL(appUrl).origin &&
      url.pathname === '/api/military-installations'
    ) {
      request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({
          elements: [],
          saturated: false,
          elementCap: 1_500,
          retrievedAt: new Date().toISOString(),
          status: 'ready',
        }),
      });
      return;
    }
    if (
      url.origin === new URL(appUrl).origin &&
      url.pathname === '/api/openai/hud-summary'
    ) {
      request.respond({
        status: 200,
        contentType: 'application/json',
        body: JSON.stringify({ summary: 'Cockpit utility QA' }),
      });
      return;
    }
    request.continue();
  };
  page.on('request', routeQaRequest);
  await page.goto(appUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 });
  await page.waitForFunction(() => window.__godsEyeView?.styleManager, {
    timeout: 60_000,
  });
  await page.waitForFunction(
    () =>
      document.getElementById('loading-screen')?.classList.contains('hidden'),
    { timeout: 60_000 },
  );
  const renderer = await page.evaluate(() => {
    const gl = window.__godsEyeView.viewer.scene.context._gl;
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      name: gl.getParameter(
        debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER,
      ),
      lost: gl.isContextLost(),
    };
  });
  check(
    'native GPU is live for the rendered Cockpit checks',
    !renderer.lost &&
      (process.platform !== 'darwin' ||
        !/swiftshader|llvmpipe|software/i.test(renderer.name)),
    JSON.stringify(renderer),
  );
  await page.waitForFunction(
    () =>
      typeof window.__gevQaRegisterLayer === 'function' &&
      typeof window.__gevQaUnregisterLayer === 'function',
  );
  await page.evaluate(() => {
    const manager = window.__godsEyeView.styleManager;
    const hud = document.getElementById('cockpit-hud');
    const signal = document.getElementById('cockpit-signal-stream');
    window.__qaCockpitUtilityPrior = {
      cockpit: document.body.classList.contains('cockpit-mode'),
      active: manager.cockpitView.active,
      hudHidden: hud.hidden,
      signalHidden: signal.hidden,
      hudVisible: manager.hud.visible,
      hudVariant: manager.hud.getVariant(),
      utilityTop: hud.style.getPropertyValue('--cockpit-utility-top'),
    };
  });
  const contactMissionHandoff = await page.evaluate(async () => {
    const { styleManager, dataManager } = window.__godsEyeView;
    // Launch Library is not contacted: the layer's own work is stubbed so the
    // check covers how layer toggles interact with Context.
    const stubMissions = (rocketEntry) => {
      const original = {
        initialized: rocketEntry.initialized,
        lifecycleState: rocketEntry.lifecycleState,
        init: rocketEntry.module.init,
        enable: rocketEntry.module.enable,
        update: rocketEntry.module.update,
        disable: rocketEntry.module.disable,
      };
      rocketEntry.initialized = true;
      rocketEntry.module.init = async () => true;
      rocketEntry.module.enable = async () => true;
      rocketEntry.module.update = async () => true;
      rocketEntry.module.disable = async () => true;
      return () => {
        rocketEntry.initialized = original.initialized;
        rocketEntry.lifecycleState = original.lifecycleState;
        rocketEntry.module.init = original.init;
        rocketEntry.module.enable = original.enable;
        rocketEntry.module.update = original.update;
        rocketEntry.module.disable = original.disable;
      };
    };
    const originalShowToast = styleManager._showToast;
    const toasts = [];
    styleManager._showToast = (message) => {
      toasts.push(String(message));
    };
    const restoreMissions = stubMissions(
      dataManager.layers.get('rocket-launches'),
    );
    try {
      if (styleManager._contextControls._contextMode)
        await styleManager._contextControls._selectContextMode(null);
      const flightsResult = await dataManager.setEnabled('flights', true, {
        origin: 'user',
      });
      const missionResult = await dataManager.setEnabled(
        'rocket-launches',
        true,
        { origin: 'user' },
      );
      await styleManager._waitForContextLayerSettlement();
      const together = {
        flightsResult,
        missionResult,
        mode: styleManager._contextControls._contextMode,
        missionsEnabled: dataManager.isEnabled('rocket-launches'),
        flightsOn: dataManager.isEffectivelyEnabled('flights'),
        snapshot: Boolean(
          styleManager._contextControls._contextSessionSnapshot,
        ),
        toasts: [...toasts],
      };
      const missionOff = await dataManager.setEnabled(
        'rocket-launches',
        false,
        { origin: 'user' },
      );
      await styleManager._waitForContextLayerSettlement();
      const modeAfterMissions = styleManager._contextControls._contextMode;
      const flightsOnAfter = dataManager.isEffectivelyEnabled('flights');
      const exitResult = await dataManager.setEnabled('flights', false, {
        origin: 'user',
      });
      return {
        ...together,
        missionOff,
        modeAfterMissions,
        flightsOnAfter,
        exitResult,
        modeAfterExit: styleManager._contextControls._contextMode,
      };
    } finally {
      restoreMissions();
      styleManager._showToast = originalShowToast;
    }
  });
  check(
    'Space Missions keeps Flights on without opening a Contacts session',
    contactMissionHandoff.flightsResult === true &&
      contactMissionHandoff.missionResult === true &&
      contactMissionHandoff.mode === null &&
      !contactMissionHandoff.snapshot &&
      contactMissionHandoff.flightsOn &&
      contactMissionHandoff.missionsEnabled &&
      contactMissionHandoff.toasts?.length === 0 &&
      contactMissionHandoff.missionOff === true &&
      contactMissionHandoff.modeAfterMissions === null &&
      contactMissionHandoff.flightsOnAfter &&
      contactMissionHandoff.exitResult === true &&
      contactMissionHandoff.modeAfterExit === null,
    JSON.stringify(contactMissionHandoff),
  );
  const cancelledMissionEntry = await page.evaluate(async () => {
    const styleManager = window.__godsEyeView.styleManager;
    const dataManager = window.__godsEyeView.dataManager;
    const rocketEntry = dataManager.layers.get('rocket-launches');
    if (!rocketEntry || dataManager.isEffectivelyEnabled('rocket-launches')) {
      return {
        exercised: false,
        reason: 'Space Missions was not in a clean OFF state',
      };
    }

    const siblingId = 'qa-cockpit-cancel-sibling';
    const siblingModule = {
      id: siblingId,
      name: 'QA cancellation sibling',
      icon: 'science',
      source: 'QA',
      updateInterval: -1,
      async init() {
        return true;
      },
      async enable() {
        return true;
      },
      async update() {
        return true;
      },
      async disable() {
        return true;
      },
      async destroy() {},
      getStats() {
        return { count: 1, status: 'live' };
      },
    };
    window.__gevQaRegisterLayer(dataManager, siblingModule);
    await dataManager.setEnabled(siblingId, true, { origin: 'programmatic' });

    const originalInitialized = rocketEntry.initialized;
    const originalLifecycle = rocketEntry.lifecycleState;
    const originalMethods = {
      init: rocketEntry.module.init,
      enable: rocketEntry.module.enable,
      update: rocketEntry.module.update,
      disable: rocketEntry.module.disable,
    };
    const originalShowToast = styleManager._showToast;
    const toasts = [];
    let releaseEnable;
    let markEnableStarted;
    const enableStarted = new Promise((resolve) => {
      markEnableStarted = resolve;
    });
    const enableGate = new Promise((resolve) => {
      releaseEnable = resolve;
    });
    rocketEntry.initialized = true;
    rocketEntry.module.enable = async () => {
      markEnableStarted();
      await enableGate;
      return true;
    };
    rocketEntry.module.update = async () => true;
    rocketEntry.module.disable = async () => true;
    styleManager._showToast = (message) => {
      toasts.push(String(message));
    };

    let transitionResult = null;
    let timedOut = false;
    try {
      const controller = new AbortController();
      const transition = dataManager.setEnabled('rocket-launches', true, {
        origin: 'user',
        signal: controller.signal,
      });
      await enableStarted;
      controller.abort(
        new DOMException('QA caller cancellation', 'AbortError'),
      );
      releaseEnable();
      transitionResult = await transition;
      const deadline = performance.now() + 5_000;
      while (performance.now() < deadline) {
        if (
          styleManager._contextControls._contextModeEntering === null &&
          styleManager._contextControls._contextSessionSnapshot === null &&
          dataManager.isEnabled(siblingId) &&
          !dataManager.isEffectivelyEnabled('rocket-launches')
        )
          break;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      timedOut = !(
        styleManager._contextControls._contextModeEntering === null &&
        styleManager._contextControls._contextSessionSnapshot === null &&
        dataManager.isEnabled(siblingId) &&
        !dataManager.isEffectivelyEnabled('rocket-launches')
      );
      return {
        exercised: true,
        transitionResult,
        timedOut,
        entering: styleManager._contextControls._contextModeEntering,
        snapshotRetained: Boolean(
          styleManager._contextControls._contextSessionSnapshot,
        ),
        siblingRestored: dataManager.isEnabled(siblingId),
        missionEffective: dataManager.isEffectivelyEnabled('rocket-launches'),
        toasts,
      };
    } finally {
      styleManager._showToast = originalShowToast;
      rocketEntry.module.init = originalMethods.init;
      rocketEntry.module.enable = originalMethods.enable;
      rocketEntry.module.update = originalMethods.update;
      rocketEntry.module.disable = originalMethods.disable;
      rocketEntry.initialized = originalInitialized;
      rocketEntry.lifecycleState = originalLifecycle;
      await dataManager.setEnabled(siblingId, false, {
        origin: 'programmatic',
      });
      await window.__gevQaUnregisterLayer(dataManager, siblingId);
    }
  });
  check(
    'a cancelled Space Missions start leaves its sibling layer on and opens no Context session',
    cancelledMissionEntry.exercised &&
      cancelledMissionEntry.transitionResult === false &&
      !cancelledMissionEntry.timedOut &&
      cancelledMissionEntry.entering === null &&
      !cancelledMissionEntry.snapshotRetained &&
      cancelledMissionEntry.siblingRestored &&
      !cancelledMissionEntry.missionEffective,
    JSON.stringify(cancelledMissionEntry),
  );
  check(
    'a cancelled Space Missions start stays silent',
    cancelledMissionEntry.exercised &&
      cancelledMissionEntry.toasts?.length === 0,
    JSON.stringify(cancelledMissionEntry.toasts || []),
  );
  const ordinaryMissionLayer = await page.evaluate(async () => {
    const { dataManager, styleManager } = window.__godsEyeView;
    const rocketEntry = dataManager.layers.get('rocket-launches');
    if (!rocketEntry || dataManager.isEffectivelyEnabled('rocket-launches')) {
      return {
        exercised: false,
        reason: 'Space Missions was not in a clean OFF state',
      };
    }
    // Launch Library is not contacted: the layer's own work is stubbed so the
    // check covers how layer toggles interact with Context.
    const stubMissions = (rocketEntry) => {
      const original = {
        initialized: rocketEntry.initialized,
        lifecycleState: rocketEntry.lifecycleState,
        init: rocketEntry.module.init,
        enable: rocketEntry.module.enable,
        update: rocketEntry.module.update,
        disable: rocketEntry.module.disable,
      };
      rocketEntry.initialized = true;
      rocketEntry.module.init = async () => true;
      rocketEntry.module.enable = async () => true;
      rocketEntry.module.update = async () => true;
      rocketEntry.module.disable = async () => true;
      return () => {
        rocketEntry.initialized = original.initialized;
        rocketEntry.lifecycleState = original.lifecycleState;
        rocketEntry.module.init = original.init;
        rocketEntry.module.enable = original.enable;
        rocketEntry.module.update = original.update;
        rocketEntry.module.disable = original.disable;
      };
    };
    const siblingId = '__qa_space_missions_sibling__';
    window.__gevQaRegisterLayer(dataManager, {
      id: siblingId,
      name: 'QA Space Missions sibling',
      icon: 'science',
      source: 'QA',
      updateInterval: -1,
      async init() {
        return true;
      },
      async enable() {
        return true;
      },
      async update() {
        return true;
      },
      async disable() {
        return true;
      },
      async destroy() {},
      getStats() {
        return { count: 1, status: 'live' };
      },
    });
    await dataManager.setEnabled(siblingId, true, { origin: 'programmatic' });
    const restoreMissions = stubMissions(rocketEntry);
    try {
      const results = {};
      for (const origin of ['user', 'voice', 'programmatic']) {
        const on = await dataManager.setEnabled('rocket-launches', true, {
          origin,
        });
        await styleManager._waitForContextLayerSettlement();
        const during = {
          on,
          mode: styleManager._contextControls._contextMode,
          snapshot: Boolean(
            styleManager._contextControls._contextSessionSnapshot,
          ),
          siblingOn: dataManager.isEffectivelyEnabled(siblingId),
        };
        const off = await dataManager.setEnabled('rocket-launches', false, {
          origin,
        });
        await styleManager._waitForContextLayerSettlement();
        results[origin] = {
          ...during,
          off,
          siblingOnAfter: dataManager.isEffectivelyEnabled(siblingId),
          snapshotAfter: Boolean(
            styleManager._contextControls._contextSessionSnapshot,
          ),
        };
      }
      return { exercised: true, results };
    } finally {
      restoreMissions();
      await dataManager.setEnabled(siblingId, false, {
        origin: 'programmatic',
      });
      await window.__gevQaUnregisterLayer(dataManager, siblingId);
    }
  });
  check(
    'Space Missions preserves sibling layers for user, voice and programmatic toggles',
    ordinaryMissionLayer.exercised &&
      Object.values(ordinaryMissionLayer.results || {}).length === 3 &&
      Object.values(ordinaryMissionLayer.results).every(
        (entry) =>
          entry.on === true &&
          entry.mode === null &&
          !entry.snapshot &&
          entry.siblingOn &&
          entry.off === true &&
          entry.siblingOnAfter &&
          !entry.snapshotAfter,
      ),
    JSON.stringify(ordinaryMissionLayer),
  );
  await page.evaluate(() =>
    window.__godsEyeView.dataManager.setEnabled('flights', true, {
      origin: 'user',
    }),
  );
  await page.waitForFunction(
    () => {
      const layer =
        window.__godsEyeView?.dataManager?.layers?.get('flights')?.module;
      return (layer?.getAllPositions?.(500) || []).some(
        (candidate) => Number(candidate.altitudeM) > 1_000,
      );
    },
    { timeout: 60_000 },
  );
  const tracked = await page.evaluate(() => {
    const layer =
      window.__godsEyeView.dataManager.layers.get('flights')?.module;
    const candidates = layer?.getAllPositions?.(500) || [];
    const airborne = candidates.find(
      (candidate) => Number(candidate.altitudeM) > 1_000,
    );
    return {
      id: airborne?.id || null,
      tracked: Boolean(airborne && layer.trackById?.(airborne.id)),
    };
  });
  check(
    'real airborne flight is tracked before Contacts activation',
    tracked.tracked,
    JSON.stringify(tracked),
  );
  await page.waitForFunction(
    async () => {
      const { followedOf } = await import('/src/data/followed.js');
      return Boolean(followedOf(window.__godsEyeView.viewer)?.entity?.position);
    },
    { timeout: 10_000 },
  );
  const preselectedContactAdoption = await page.evaluate(async () => {
    const { followedOf } = await import('/src/data/followed.js');
    const { styleManager, dataManager, viewer } = window.__godsEyeView;
    const flights = dataManager.layers.get('flights')?.module;
    await dataManager.setEnabled('military', true, { origin: 'programmatic' });
    const before = flights?.getTrackedInfo?.() || null;
    const followedBefore = followedOf(viewer);
    const blockerId = '__qa_slow_contacts_sibling__';
    const gateTimeoutMs = 5_000;
    // The transition settles behind real dependency enables (network-bound), so its
    // guard matches the harness's other network waits — a hang stop, not a budget.
    const settleTimeoutMs = 60_000;
    let releaseDisable = () => {};
    let reportDisableStarted = () => {};
    const disableGate = new Promise((resolve) => {
      releaseDisable = resolve;
    });
    const disableStarted = new Promise((resolve) => {
      reportDisableStarted = resolve;
    });
    // Every await in this probe is bounded: the gated sibling teardown is the
    // behaviour under test, so a no-show has to fail the check with evidence
    // rather than hang the whole harness on an unresolved promise.
    const settleWithin = (promise, ms) =>
      Promise.race([
        promise.then(
          (value) => ({ settled: true, value }),
          (error) => ({
            settled: true,
            value: `error: ${String(error?.message || error)}`,
          }),
        ),
        new Promise((resolve) => {
          setTimeout(() => resolve({ settled: false, value: null }), ms);
        }),
      ]);
    window.__gevQaRegisterLayer(dataManager, {
      id: blockerId,
      name: 'QA slow Contacts sibling',
      icon: 'science',
      source: 'QA',
      updateInterval: -1,
      async init() {
        return true;
      },
      async enable() {
        return true;
      },
      async update() {
        return true;
      },
      async disable() {
        reportDisableStarted();
        await disableGate;
        return true;
      },
      async destroy() {},
      getStats() {
        return { count: 1, status: 'live' };
      },
    });
    let deferCleanup = false;
    try {
      const blockerEntry = dataManager.layers.get(blockerId);
      blockerEntry.initialized = true;
      await dataManager.setEnabled(blockerId, true, { origin: 'programmatic' });
      const transition =
        styleManager._contextControls._selectContextMode('flights');
      const disableStart = await settleWithin(disableStarted, gateTimeoutMs);
      if (!disableStart.settled) {
        releaseDisable();
        const abandoned = await settleWithin(transition, settleTimeoutMs);
        return {
          disableObserved: false,
          beforeId: before?.icao24 || null,
          timeoutReason:
            `QA blocker disable() never started within ${gateTimeoutMs}ms — ` +
            'the Contacts transition never tore its sibling down, so the pending-window ' +
            'probe could not be exercised',
          transitionSettled: abandoned.settled,
          transitionResult: abandoned.value,
        };
      }
      styleManager.cockpitView.syncEntry();
      const pending = {
        changing: styleManager._contextControls._contextModeChanging,
        entryUnavailable:
          styleManager.cockpitView.presence.entryAvailable === false,
        enterResult: styleManager.cockpitView.enter(),
        trackerPreserved:
          Boolean(followedBefore) && followedOf(viewer) === followedBefore,
      };
      releaseDisable();
      const settleStartedAt = performance.now();
      const settledTransition = await settleWithin(transition, settleTimeoutMs);
      const settleMs = Math.round(performance.now() - settleStartedAt);
      styleManager.cockpitView.syncEntry();
      const awareness = dataManager.layers.get('military-awareness')?.module;
      const snapshot = awareness?.getContextSnapshot?.() || null;
      const trackedInfo = flights?.getTrackedInfo?.() || null;
      deferCleanup = true;
      return {
        disableObserved: true,
        beforeId: before?.icao24 || null,
        pending,
        transitionSettled: settledTransition.settled,
        transitionResult: settledTransition.value,
        settleMs,
        subject: snapshot?.subject
          ? {
              layerId: snapshot.subject.layerId,
              id: snapshot.subject.id,
            }
          : null,
        navigation: snapshot?.navigation || null,
        afterId: trackedInfo?.icao24 || null,
        viewerTrackedId: followedOf(viewer)?.key || null,
        awarenessEnabled:
          dataManager.isEffectivelyEnabled('military-awareness'),
        retiredPanelAbsent:
          document.getElementById('military-awareness-panel') === null,
        entryAvailableAfterSettlement:
          styleManager.cockpitView.presence.entryAvailable === true,
        blockerStillRegistered: dataManager.layers.has(blockerId),
        blockerEffectivelyOff: !dataManager.isEffectivelyEnabled(blockerId),
      };
    } finally {
      // Never leave the injected layer (or a gated disable) behind — a failed
      // probe must not poison the checks that run after it.
      releaseDisable();
      if (!deferCleanup && dataManager.layers.has(blockerId)) {
        if (styleManager._contextControls._contextSessionSnapshot)
          await styleManager._contextControls._selectContextMode(null);
        await window.__gevQaUnregisterLayer(dataManager, blockerId);
        styleManager.cockpitView.syncEntry();
      }
    }
  });
  check(
    'Contacts blocks early Cockpit entry, then adopts the already tracked flight after settlement',
    preselectedContactAdoption.disableObserved &&
      preselectedContactAdoption.transitionSettled &&
      preselectedContactAdoption.beforeId &&
      preselectedContactAdoption.pending?.changing &&
      preselectedContactAdoption.pending.entryUnavailable &&
      preselectedContactAdoption.pending.enterResult === false &&
      preselectedContactAdoption.pending.trackerPreserved &&
      preselectedContactAdoption.transitionResult === true &&
      preselectedContactAdoption.subject?.layerId === 'flights' &&
      String(preselectedContactAdoption.subject.id).toLowerCase() ===
        String(preselectedContactAdoption.beforeId).toLowerCase() &&
      String(preselectedContactAdoption.afterId).toLowerCase() ===
        String(preselectedContactAdoption.beforeId).toLowerCase() &&
      String(preselectedContactAdoption.viewerTrackedId).toLowerCase() ===
        `flights:${String(preselectedContactAdoption.beforeId).toLowerCase()}` &&
      preselectedContactAdoption.navigation?.canPrevious === false &&
      typeof preselectedContactAdoption.navigation?.canNext === 'boolean' &&
      preselectedContactAdoption.awarenessEnabled &&
      preselectedContactAdoption.retiredPanelAbsent &&
      preselectedContactAdoption.entryAvailableAfterSettlement &&
      preselectedContactAdoption.blockerStillRegistered &&
      preselectedContactAdoption.blockerEffectivelyOff,
    JSON.stringify(preselectedContactAdoption),
  );
  // Hold the real installations fetch on a fresh page. Read its authoritative
  // awareness snapshot while entry is pending, then check the rendered Cockpit
  // cohort once activation settles.
  const readinessPage = await browser.newPage();
  await stubPlanespotters(readinessPage);
  let deferredInstallationReadiness;
  try {
    await readinessPage.setViewport({ width: 1440, height: 900 });
    readinessPage.on('pageerror', (error) => consoleErrors.push(error.message));
    await readinessPage.setRequestInterception(true);
    readinessPage.on('request', (request) => {
      const url = new URL(request.url());
      if (
        url.origin === new URL(appUrl).origin &&
        url.pathname === '/api/flights'
      ) {
        const now = Math.floor(Date.now() / 1000);
        request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({
            time: now,
            states: [
              [
                'aaa051',
                'QA051',
                'Synthetic',
                now,
                now,
                -97.7431,
                30.2672,
                9000,
                false,
                230,
                90,
                0,
                null,
                9000,
                null,
                false,
                0,
              ],
            ],
          }),
        });
        return;
      }
      routeQaRequest(request);
    });
    const readinessUrl = new URL(appUrl);
    readinessUrl.searchParams.set('welcome', '0');
    await readinessPage.goto(readinessUrl.href, {
      waitUntil: 'domcontentloaded',
    });
    await readinessPage.waitForFunction(
      () =>
        window.__godsEyeView?.dataManager &&
        document.getElementById('loading-screen')?.classList.contains('hidden'),
      { timeout: 60000 },
    );
    await readinessPage.evaluate(async () => {
      const manager = window.__godsEyeView.dataManager;
      await manager.setEnabled('flights', true, { origin: 'user' });
      if (!manager.layers.get('flights').module.trackById('aaa051')) {
        throw new Error('First-fetch fixture aircraft was not tracked');
      }
      if (
        manager.layers.get('military-installations').module.getStats()
          .lastUpdate != null
      ) {
        throw new Error(
          'First-fetch fixture already has an installation snapshot',
        );
      }
    });
    deferredInstallationReadiness = await readinessPage.evaluate(async () => {
      const { styleManager, dataManager } = window.__godsEyeView;
      const entry = dataManager.layers.get('military-installations');
      if (!entry?.module)
        return { exercised: false, reason: 'military-installations missing' };
      const settleWithin = (promise, ms) =>
        Promise.race([
          promise.then(
            (value) => ({ settled: true, value }),
            (error) => ({
              settled: true,
              value: `error: ${String(error?.message || error)}`,
            }),
          ),
          new Promise((resolve) => {
            setTimeout(() => resolve({ settled: false, value: null }), ms);
          }),
        ]);
      // Read the pending feed from the awareness snapshot before Cockpit entry.
      const row = () =>
        dataManager.layers
          .get('military-awareness')
          .module.getContextSnapshot()
          ?.cohorts?.find((cohort) => cohort.id === 'military-installations');
      const installationCount = () =>
        row() ? String(row().count ?? '?') : null;
      const installationReason = () => row()?.reason || '';

      const realFetch = window.fetch;
      let released = false;
      let requestSeen = false;
      let transition = null;
      try {
        await styleManager._contextControls._selectContextMode(null);
        await dataManager.setEnabled('military-installations', false, {
          origin: 'programmatic',
        });

        // Hold the first Overpass request open, honouring the module's own
        // AbortSignal so its camera-settle abort/refetch behaves as it does live.
        window.fetch = (input, init) => {
          const raw =
            typeof input === 'string' || input instanceof URL
              ? String(input)
              : input?.url;
          let url = null;
          try {
            url = new URL(raw, window.location.href);
          } catch {
            return realFetch(input, init);
          }
          if (url.pathname !== '/api/military-installations')
            return realFetch(input, init);
          requestSeen = true;
          const signal = init?.signal;
          return new Promise((resolve, reject) => {
            let done = false;
            const fail = () => {
              if (done) return;
              done = true;
              const error = new Error('aborted');
              error.name = 'AbortError';
              reject(error);
            };
            if (signal) {
              if (signal.aborted) return fail();
              signal.addEventListener('abort', fail, { once: true });
            }
            const tick = () => {
              if (done) return;
              if (released) {
                done = true;
                resolve(
                  new Response(
                    JSON.stringify({
                      elements: [],
                      retrievedAt: new Date().toISOString(),
                    }),
                    {
                      status: 200,
                      headers: { 'Content-Type': 'application/json' },
                    },
                  ),
                );
                return;
              }
              setTimeout(tick, 100);
            };
            tick();
          });
        };

        transition =
          styleManager._contextControls._selectContextMode('flights');
        // The activation promise stays pending while the first fetch is out.
        // Its snapshot must identify that missing answer without inventing 0.
        const started = await settleWithin(
          (async () => {
            for (let i = 0; i < 100 && !(requestSeen && row()); i++) {
              await new Promise((resolve) => setTimeout(resolve, 100));
            }
            return requestSeen && Boolean(row());
          })(),
          12_000,
        );
        styleManager.cockpitView.syncEntry();
        const pendingLifecycle = dataManager.getLayerLifecycleState(
          'military-installations',
        );
        const pendingCount = installationCount();
        const pendingReason = installationReason();

        // THE WINDOW: first request outstanding, snapshot live. Sampled more than
        // once — the field report was a panel sitting on a fabricated 0 for ~13 s,
        // so a single lucky read is not evidence.
        const fetchingCounts = [];
        const fetchingReasons = [];
        for (let i = 0; i < 6; i++) {
          fetchingCounts.push(installationCount());
          fetchingReasons.push(installationReason());
          await new Promise((resolve) => setTimeout(resolve, 250));
        }

        released = true;
        const contacts = await settleWithin(transition, 20_000);
        styleManager.cockpitView.syncEntry();
        // Measured AFTER activation settles, not during it. The sibling pin above
        // ("Contacts blocks early Cockpit entry, then adopts the already tracked
        // flight after settlement") establishes that Contacts blocks entry
        // while the transition is changing — that is the designed contract, and
        // asserting the opposite (as this scenario used to) could never pass.
        // What matters is that a slow dependency does not lock it away for good.
        const cockpitAvailableAfterActivation =
          styleManager.cockpitView.presence.entryAvailable === true;
        const installed = await settleWithin(
          (async () => {
            while (
              dataManager.getLayerLifecycleState('military-installations')
                ?.lifecycleState !== 'enabled'
            ) {
              await new Promise((resolve) => setTimeout(resolve, 50));
            }
            await new Promise((resolve) => setTimeout(resolve, 200));
            return true;
          })(),
          20_000,
        );
        const answered = await settleWithin(
          (async () => {
            for (
              let i = 0;
              i < 60 && !/^\d+$/.test(String(installationCount()));
              i++
            ) {
              await new Promise((resolve) => setTimeout(resolve, 150));
            }
            return true;
          })(),
          12_000,
        );

        return {
          exercised: true,
          started,
          contacts,
          pendingLifecycle,
          pendingCount,
          pendingReason,
          cockpitAvailableAfterActivation,
          installed,
          settledLifecycle: dataManager.getLayerLifecycleState(
            'military-installations',
          ),
          fetchingCounts,
          fetchingReasons,
          answered,
          settledCount: installationCount(),
          settledReason: installationReason(),
        };
      } finally {
        released = true;
        window.fetch = realFetch;
        if (transition) await settleWithin(transition, 20_000);
        if (styleManager._contextControls._contextMode !== 'flights') {
          await settleWithin(
            styleManager._contextControls._selectContextMode('flights'),
            15_000,
          );
        }
      }
    });
    await enterFromCard(readinessPage);
    await readinessPage.waitForSelector(
      '#cockpit-context:not([hidden]) [data-context-cohort="military-installations"]',
      { visible: true, timeout: 10_000 },
    );
    deferredInstallationReadiness.renderedCount = await readinessPage.$eval(
      '[data-context-cohort="military-installations"] strong',
      (node) => node.textContent.trim(),
    );
  } finally {
    await readinessPage.close();
    await page.bringToFront();
  }
  // Missing counts remain unknown until a provider answers. The rendered
  // Cockpit consumer must agree with the settled snapshot.
  const readsUnknown = (value) =>
    typeof value === 'string' && value.length > 0 && !/^\d/.test(value);
  const readsNumber = (value) =>
    typeof value === 'string' && /^\d+$/.test(value);
  // Loading has explicit copy since the installations reliability update.
  // Keep the numeric/count gates below: wording alone never proves readiness.
  const readsPendingReason = (value) =>
    /unavailable|stale|Mapped sites not loaded|Fetching mapped sites…/i.test(
      String(value),
    );
  check(
    'mapped installations load during Contacts activation without a false all-clear or a locked Cockpit',
    deferredInstallationReadiness.exercised &&
      deferredInstallationReadiness.started?.settled &&
      deferredInstallationReadiness.contacts?.settled &&
      deferredInstallationReadiness.contacts.value === true &&
      deferredInstallationReadiness.pendingLifecycle?.lifecycleState ===
        'enabling' &&
      readsUnknown(deferredInstallationReadiness.pendingCount) &&
      readsPendingReason(deferredInstallationReadiness.pendingReason) &&
      deferredInstallationReadiness.cockpitAvailableAfterActivation &&
      deferredInstallationReadiness.installed?.settled,
    JSON.stringify(deferredInstallationReadiness),
  );
  check(
    'the awareness snapshot never reports a numeric count while installations are still fetching',
    deferredInstallationReadiness.exercised &&
      deferredInstallationReadiness.pendingLifecycle?.lifecycleState ===
        'enabling' &&
      Array.isArray(deferredInstallationReadiness.fetchingCounts) &&
      deferredInstallationReadiness.fetchingCounts.length > 0 &&
      deferredInstallationReadiness.fetchingCounts.every(readsUnknown) &&
      Array.isArray(deferredInstallationReadiness.fetchingReasons) &&
      deferredInstallationReadiness.fetchingReasons.every(readsPendingReason),
    JSON.stringify({
      settledLifecycle: deferredInstallationReadiness.settledLifecycle,
      fetchingCounts: deferredInstallationReadiness.fetchingCounts,
      fetchingReasons: deferredInstallationReadiness.fetchingReasons,
    }),
  );
  check(
    'the mapped-installations count appears once the first fetch actually answers',
    deferredInstallationReadiness.exercised &&
      deferredInstallationReadiness.answered?.settled &&
      readsNumber(deferredInstallationReadiness.settledCount) &&
      deferredInstallationReadiness.renderedCount ===
        deferredInstallationReadiness.settledCount &&
      !readsPendingReason(deferredInstallationReadiness.settledReason),
    JSON.stringify({
      answered: deferredInstallationReadiness.answered,
      settledCount: deferredInstallationReadiness.settledCount,
    }),
  );
  const locationContactHandoff = await page.evaluate(async () => {
    const { followedOf } = await import('/src/data/followed.js');
    const { styleManager, dataManager, viewer } = window.__godsEyeView;
    const awareness = dataManager.layers.get('military-awareness')?.module;
    const before = awareness?.getContextSnapshot?.()?.subject || null;
    styleManager._locationControls.chooseCity('nyc');
    await new Promise((resolve) => setTimeout(resolve, 3600));
    const after = awareness?.getContextSnapshot?.()?.subject || null;
    const released = !followedOf(viewer);
    const refocused = awareness?.focusCurrent?.() === true;
    await new Promise((resolve) => setTimeout(resolve, 120));
    const owningLayer =
      after?.layerId === 'militaryFlights'
        ? 'military-flights'
        : after?.layerId;
    const trackedInfo =
      dataManager.layers.get(owningLayer)?.module?.getTrackedInfo?.() || null;
    return {
      before: before ? { layerId: before.layerId, id: before.id } : null,
      after: after ? { layerId: after.layerId, id: after.id } : null,
      mode: styleManager._contextControls._contextMode,
      released,
      refocused,
      trackedId: trackedInfo?.icao24 || trackedInfo?.id || null,
    };
  });
  check(
    'Location moves independently while Contact selection persists and Focus restores it',
    locationContactHandoff.before?.id &&
      locationContactHandoff.after?.id === locationContactHandoff.before.id &&
      locationContactHandoff.after?.layerId ===
        locationContactHandoff.before.layerId &&
      locationContactHandoff.mode === 'flights' &&
      locationContactHandoff.released &&
      locationContactHandoff.refocused &&
      String(locationContactHandoff.trackedId).toLowerCase() ===
        String(locationContactHandoff.before.id).toLowerCase(),
    JSON.stringify(locationContactHandoff),
  );
  const zoomedOutContactRefocus = await page.evaluate(async () => {
    const { followedOf } = await import('/src/data/followed.js');
    const { dataManager, viewer } = window.__godsEyeView;
    const awareness = dataManager.layers.get('military-awareness')?.module;
    const before = awareness?.getContextSnapshot?.()?.subject || null;
    const followedBefore = followedOf(viewer);
    viewer.camera.zoomOut(1_500_000);
    const cameraRange = () =>
      Math.hypot(
        viewer.camera.position.x,
        viewer.camera.position.y,
        viewer.camera.position.z,
      );
    const zoomedRange = cameraRange();
    const refocused = awareness?.focusCurrent?.() === true;
    // The follow frame commits in Cesium preUpdate. A fixed 180ms delay can
    // sample before that frame on a busy software renderer.
    const frameDeadline = performance.now() + 5000;
    while (cameraRange() >= 50_000 && performance.now() < frameDeadline) {
      await new Promise((resolve) => setTimeout(resolve, 25));
    }
    const focusedRange = cameraRange();
    const after = awareness?.getContextSnapshot?.()?.subject || null;
    return {
      before: before ? { layerId: before.layerId, id: before.id } : null,
      after: after ? { layerId: after.layerId, id: after.id } : null,
      sameTarget:
        Boolean(followedBefore) && followedOf(viewer) === followedBefore,
      refocused,
      zoomedRange: Math.round(zoomedRange),
      focusedRange: Math.round(focusedRange),
    };
  });
  check(
    'Contact Focus restores the canonical follow frame after a manual zoom-out',
    zoomedOutContactRefocus.before?.id &&
      zoomedOutContactRefocus.after?.id === zoomedOutContactRefocus.before.id &&
      zoomedOutContactRefocus.after?.layerId ===
        zoomedOutContactRefocus.before.layerId &&
      zoomedOutContactRefocus.sameTarget &&
      zoomedOutContactRefocus.refocused &&
      zoomedOutContactRefocus.zoomedRange > 1_000_000 &&
      zoomedOutContactRefocus.focusedRange < 50_000,
    JSON.stringify(zoomedOutContactRefocus),
  );
  await enterFromCard(page);
  await page.waitForFunction(
    () =>
      document.body.classList.contains('cockpit-mode') &&
      window.__godsEyeView.styleManager.cockpitView.active &&
      !document.getElementById('cockpit-hud').hidden,
    { timeout: 10_000 },
  );
  await page.waitForFunction(
    () => {
      // Require the node: `!missing?.hidden` is vacuously true, so a dropped
      // #cockpit-context would sail past this gate instead of failing here.
      const context = document.getElementById('cockpit-context');
      return Boolean(context) && !context.hidden;
    },
    { timeout: 10_000 },
  );
  const firstCockpitContact = await page.evaluate(() => {
    const awareness =
      window.__godsEyeView.dataManager.layers.get('military-awareness')?.module;
    const snapshot = awareness?.getContextSnapshot?.() || null;
    const context = document.getElementById('cockpit-context');
    const subjectText =
      document.getElementById('cockpit-context-subject')?.textContent || '';
    const previous = document.getElementById('cockpit-context-previous');
    const next = document.getElementById('cockpit-context-next');
    const signalText =
      document.getElementById('cockpit-signal-list')?.textContent || '';
    return {
      subject: snapshot?.subject
        ? {
            layerId: snapshot.subject.layerId,
            id: snapshot.subject.id,
            label: snapshot.subject.label,
          }
        : null,
      contextVisible: Boolean(
        context &&
        !context.hidden &&
        getComputedStyle(context).display !== 'none',
      ),
      subjectText,
      previousDisabled: previous?.disabled,
      nextDisabled: next?.disabled,
      navigation: snapshot?.navigation || null,
      contextStandby: signalText.includes('CONTEXT STANDBY'),
    };
  });
  check(
    'first Cockpit entry shows matching Contact Previous/Next controls',
    firstCockpitContact.contextVisible &&
      firstCockpitContact.subject?.layerId === 'flights' &&
      String(firstCockpitContact.subject.id).toLowerCase() ===
        String(tracked.id).toLowerCase() &&
      firstCockpitContact.subjectText.startsWith(
        `${firstCockpitContact.subject.label} ·`,
      ) &&
      firstCockpitContact.previousDisabled ===
        !firstCockpitContact.navigation?.canPrevious &&
      firstCockpitContact.nextDisabled ===
        !firstCockpitContact.navigation?.canNext &&
      !firstCockpitContact.contextStandby,
    JSON.stringify(firstCockpitContact),
  );
  // Owner playtest 2026-08-18: "when you click on Contacts, detections should
  // just turn on, and they should stay on in Cockpit or in third-person
  // tracking inside Contacts or inside Cockpit, both… when I leave the Cockpit,
  // detections go off" — that last part being the bug. Driven through the REAL
  // context-mode transaction and the REAL CockpitViewController with a live
  // tracked flight: the one path a Node unit test cannot boot.
  const contactsDetection = await page.evaluate(async () => {
    const { styleManager } = window.__godsEyeView;
    const cockpit = styleManager.cockpitView;
    const mode = () => styleManager.getDetectionState().detectionMode;
    const density = () => styleManager.getDetectionState().densityPct;
    const settle = (ms = 160) =>
      new Promise((resolve) => setTimeout(resolve, ms));
    // Cockpit entry needs an auto-focused subject, which arrives a beat after
    // the Contacts transaction settles. Bounded so a stall fails the check
    // rather than hanging the harness.
    const enterCockpit = async () => {
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (cockpit.enter() === true) return true;
        await settle(200);
      }
      return false;
    };
    const originalOverridden = styleManager._detectionUserOverridden;

    // Start from outside both, so activation is a real edge.
    cockpit.exit({ restoreTracking: true });
    await settle();
    await styleManager._contextControls._selectContextMode(null);
    await settle(400);
    const cleanupSnapshotCleared =
      styleManager._contextControls._contextSessionSnapshot === null;
    const cleanupBlockerId = '__qa_slow_contacts_sibling__';
    const cleanupUnregistered = await window.__gevQaUnregisterLayer(
      window.__godsEyeView.dataManager,
      cleanupBlockerId,
    );
    const cleanupBlockerAbsent =
      !window.__godsEyeView.dataManager.layers.has(cleanupBlockerId);
    // Adversarial precondition: detection explicitly OFF at a NON-tactical
    // density, and the operator already flagged as having overridden detection
    // this session — the flag that suppresses the military-style auto-enable.
    styleManager.setDetection({ enabled: false, densityPct: 25 });
    await settle();
    const beforeContacts = mode();
    const overriddenBeforeContacts = styleManager._detectionUserOverridden;

    // 1. Activating Contacts forces the tactical preset on.
    const contactsOn =
      await styleManager._contextControls._selectContextMode('flights');
    await settle(400);
    const afterContactsOn = mode();
    const afterContactsOnDensity = density();

    // 2. Cockpit enter and exit are moves WITHIN the session: detection unchanged.
    const entered = await enterCockpit();
    await settle();
    const insideCockpit = mode();
    styleManager._setCockpitDisclosure('display', true);
    await settle();
    const retro = document.querySelector(
      '#cockpit-display-panel .visual-presets__style[data-style="retro"]',
    );
    if (!retro?.checkVisibility()) throw new Error('Missing Visual retro tile');
    retro.click();
    await settle();
    const pickedLook = cockpit.visionMode;
    const afterVisionCycle = mode();
    cockpit.setVisionMode('optical');
    await settle();
    const exited = cockpit.exit({ restoreTracking: true }) === true;
    await settle();
    const afterCockpitExit = mode();
    const afterCockpitExitDensity = density();

    // 3. A manual off during the session holds — even across a cockpit re-entry.
    document.getElementById('detection-toggle')?.click();
    await settle();
    const afterManualOff = mode();
    const reentered = await enterCockpit();
    await settle();
    const afterCockpitReentry = mode();
    cockpit.exit({ restoreTracking: true });
    await settle();

    // 4. Deactivating Contacts restores the pre-Contacts state.
    await styleManager._contextControls._selectContextMode(null);
    await settle(400);
    const afterContactsOff = mode();
    const afterContactsOffDensity = density();
    // The operator's next manual enable must come back at THEIR profile, not
    // the tactical density Contacts stamped on.
    document.getElementById('detection-toggle')?.click();
    await settle();
    const manualEnableMode = mode();
    const manualEnableDensity = density();
    styleManager.setDetection({ enabled: false });
    await settle();

    // Leave the session exactly as the following checks expect it.
    const restoredContacts =
      await styleManager._contextControls._selectContextMode('flights');
    await settle(400);
    const restoredCockpit = await enterCockpit();
    styleManager._detectionUserOverridden = originalOverridden;
    await settle();
    return {
      beforeContacts,
      overriddenBeforeContacts,
      contactsOn,
      afterContactsOn,
      afterContactsOnDensity,
      entered,
      insideCockpit,
      afterVisionCycle,
      pickedLook,
      exited,
      afterCockpitExit,
      afterCockpitExitDensity,
      afterManualOff,
      reentered,
      afterCockpitReentry,
      afterContactsOff,
      afterContactsOffDensity,
      manualEnableMode,
      manualEnableDensity,
      restoredContacts,
      restoredCockpit,
      cockpitActive: cockpit.active,
      cleanupSnapshotCleared,
      cleanupUnregistered,
      cleanupBlockerAbsent,
    };
  });
  check(
    'Contacts owns detection: activation forces the tactical preset, cockpit transitions leave it alone, deactivation restores',
    contactsDetection.contactsOn === true &&
      contactsDetection.entered &&
      contactsDetection.exited &&
      contactsDetection.reentered &&
      contactsDetection.restoredContacts === true &&
      contactsDetection.restoredCockpit &&
      contactsDetection.cockpitActive &&
      contactsDetection.cleanupSnapshotCleared &&
      contactsDetection.cleanupUnregistered &&
      contactsDetection.cleanupBlockerAbsent &&
      contactsDetection.beforeContacts === 'OFF' &&
      contactsDetection.overriddenBeforeContacts === true &&
      // Activation forces the military look — Dense @ 75%, not the 25% the
      // operator was sitting at, and regardless of the override flag.
      contactsDetection.afterContactsOn === 'DENSE' &&
      contactsDetection.afterContactsOnDensity === 75 &&
      // Cockpit is a move WITHIN Contacts: enter, a picked look and — the actual
      // bug — EXIT must all leave detection exactly where it was.
      contactsDetection.insideCockpit === 'DENSE' &&
      contactsDetection.pickedLook === 'crt' &&
      contactsDetection.afterVisionCycle === 'DENSE' &&
      contactsDetection.afterCockpitExit === 'DENSE' &&
      contactsDetection.afterCockpitExitDensity === 75 &&
      // A manual off holds for the session, including across a cockpit re-entry.
      contactsDetection.afterManualOff === 'OFF' &&
      contactsDetection.afterCockpitReentry === 'OFF' &&
      // Leaving Contacts restores the pre-Contacts state — mode AND density, so
      // the operator's next manual enable returns their own 25% profile rather
      // than the tactical 75% Contacts stamped on.
      contactsDetection.afterContactsOff === 'OFF' &&
      contactsDetection.afterContactsOffDensity === 25 &&
      contactsDetection.manualEnableMode === 'SPARSE' &&
      contactsDetection.manualEnableDensity === 25,
    JSON.stringify(contactsDetection),
  );
  const densityNavigation = await page.evaluate(async () => {
    const { followedOf } = await import('/src/data/followed.js');
    const { styleManager, dataManager, viewer } = window.__godsEyeView;
    const cockpit = styleManager.cockpitView;
    const awareness = dataManager.layers.get('military-awareness')?.module;
    const settle = (ms = 260) =>
      new Promise((resolve) => setTimeout(resolve, ms));
    const snapshot = (step) => {
      const context = awareness?.getContextSnapshot?.() || null;
      const tracker = followedOf(viewer) || cockpit.trackedFollow;
      return {
        step,
        cockpitActive: cockpit.active,
        bodyCockpit: document.body.classList.contains('cockpit-mode'),
        contextMode: styleManager._contextControls._contextMode,
        contextChanging: styleManager._contextControls._contextModeChanging,
        subject: context?.subject
          ? `${context.subject.layerId}:${context.subject.id}`
          : null,
        tracked: tracker?.key || null,
        density: styleManager.getDetectionState().densityPct,
        detectionMode: styleManager.getDetectionState().detectionMode,
        installations: dataManager.getLayerLifecycleState(
          'military-installations',
        ),
      };
    };
    const setDensityFromUi = (value) => {
      const slider = document.getElementById('detection-density-slider');
      slider.value = String(value);
      slider.dispatchEvent(new Event('input', { bubbles: true }));
    };

    const states = [snapshot('before')];
    setDensityFromUi(25);
    states.push(snapshot('sparse'));
    document.getElementById('cockpit-context-next')?.click();
    await settle(1700);
    states.push(snapshot('ui-next'));
    setDensityFromUi(75);
    document.getElementById('cockpit-context-previous')?.click();
    await settle(1700);
    states.push(snapshot('ui-previous'));
    const voiceNext = styleManager.controlCockpit('next');
    await settle(1700);
    states.push(snapshot('voice-next'));
    const voicePrevious = styleManager.controlCockpit('previous');
    await settle(1700);
    states.push(snapshot('voice-previous'));

    const exited = cockpit.exit({ restoreTracking: true }) === true;
    await settle(100);
    const mapBefore = snapshot('map-before');
    const mapNext = awareness?.navigateNext?.({ origin: 'user' }) === true;
    await settle();
    const mapAfterNext = snapshot('map-next');
    const mapPrevious =
      awareness?.navigatePrevious?.({ origin: 'user' }) === true;
    await settle();
    const mapAfterPrevious = snapshot('map-previous');
    const reentered = cockpit.enter() === true;
    await settle(100);
    states.push(snapshot('reentered'));
    return {
      states,
      voiceNext: voiceNext.ok,
      voicePrevious: voicePrevious.ok,
      exited,
      mapBefore,
      mapNext,
      mapAfterNext,
      mapPrevious,
      mapAfterPrevious,
      reentered,
    };
  });
  const cockpitStatesStable = densityNavigation.states.every(
    (state) =>
      state.cockpitActive &&
      state.bodyCockpit &&
      state.contextMode === 'flights' &&
      !state.contextChanging &&
      state.subject &&
      state.tracked,
  );
  check(
    'Dense/Sparse UI and voice Next/Previous keep Cockpit active and standard Flights tracking stable',
    cockpitStatesStable &&
      densityNavigation.states.find(({ step }) => step === 'sparse')
        ?.density === 25 &&
      densityNavigation.states.find(({ step }) => step === 'ui-next')
        ?.density === 25 &&
      densityNavigation.states.find(({ step }) => step === 'ui-previous')
        ?.density === 75 &&
      densityNavigation.voiceNext &&
      densityNavigation.voicePrevious &&
      densityNavigation.exited &&
      !densityNavigation.mapBefore.cockpitActive &&
      densityNavigation.mapBefore.contextMode === 'flights' &&
      densityNavigation.mapNext &&
      densityNavigation.mapAfterNext.tracked &&
      densityNavigation.mapPrevious &&
      densityNavigation.mapAfterPrevious.tracked &&
      densityNavigation.reentered,
    JSON.stringify(densityNavigation),
  );
  const cockpitExitOwnership = await page.evaluate(async () => {
    const { followedOf } = await import('/src/data/followed.js');
    const { styleManager, dataManager, viewer } = window.__godsEyeView;
    const awareness = dataManager.layers.get('military-awareness')?.module;
    const followed =
      followedOf(viewer) || styleManager.cockpitView.trackedFollow;
    const nextFrame = () =>
      new Promise((resolve, reject) => {
        const timer = setTimeout(() => {
          remove();
          reject(
            new Error('Cockpit camera ownership check did not render a frame'),
          );
        }, 5000);
        const remove = viewer.scene.postRender.addEventListener(() => {
          remove();
          clearTimeout(timer);
          resolve();
        });
      });
    // Let revoked listeners retire before comparing ownership across exit.
    await nextFrame();
    const listenersBeforeExit = viewer.scene.preUpdate.numberOfListeners;
    const exited = styleManager.cockpitView.exit() === true;
    await nextFrame();
    const listenersAfterExit = viewer.scene.preUpdate.numberOfListeners;
    const refocused = awareness?.focusCurrent?.() === true;
    await nextFrame();
    return {
      exited,
      refocused,
      sameTarget: Boolean(followed) && followedOf(viewer) === followed,
      listenersBeforeExit,
      listenersAfterExit,
      listenersAfterFocus: viewer.scene.preUpdate.numberOfListeners,
    };
  });
  check(
    'Cockpit exit and later Contact Focus retain one source-owned camera-frame listener',
    cockpitExitOwnership.exited &&
      cockpitExitOwnership.refocused &&
      cockpitExitOwnership.sameTarget &&
      cockpitExitOwnership.listenersAfterExit ===
        cockpitExitOwnership.listenersBeforeExit + 1 &&
      cockpitExitOwnership.listenersAfterFocus ===
        cockpitExitOwnership.listenersAfterExit,
    JSON.stringify(cockpitExitOwnership),
  );
  await openTrackedCard(page);
  const cockpitPanelRoundTrip = await page.evaluate(async () => {
    const manager = window.__godsEyeView.styleManager;
    const panelIds = [
      'data-panel',
      'scene-panel',
      'pp-toggles',
      'global-context-panel',
    ];
    const read = () =>
      Object.fromEntries(
        panelIds.map((panelId) => [
          panelId,
          document.getElementById(panelId)?.classList.contains('collapsed'),
        ]),
      );
    const desired = new Map([
      ['data-panel', false],
      ['scene-panel', true],
      ['pp-toggles', true],
      ['global-context-panel', false],
    ]);
    for (const [panelId, collapsed] of desired) {
      manager.setPanelCollapsed(panelId, collapsed, {
        persist: false,
        syncShare: false,
      });
    }
    const before = read();
    const entry = document.querySelector('[data-entity-cockpit-entry]');
    if (!entry) throw new Error('The displayed aircraft has no Cockpit action');
    entry.click();
    for (let i = 0; i < 100 && !manager.cockpitView.active; i++) {
      await new Promise((resolve) => setTimeout(resolve, 20));
    }
    if (!manager.cockpitView.active)
      throw new Error('Context Cockpit action did not enter');
    const during = read();
    manager.setPanelCollapsed('data-panel', false, {
      persist: false,
      syncShare: false,
    });
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    const dataRect = document
      .getElementById('data-panel')
      ?.getBoundingClientRect();
    const contactRect = document
      .getElementById('cockpit-context')
      ?.getBoundingClientRect();
    const clearancePx =
      dataRect && contactRect ? contactRect.top - dataRect.bottom : null;
    const contactAutoCollapsed = manager.cockpitView.contextCollapsed === true;
    manager.setPanelCollapsed('data-panel', true, {
      persist: false,
      syncShare: false,
    });
    const contactAutoRestored = manager.cockpitView.contextCollapsed === false;
    manager.cockpitView.setContextCollapsed(true);
    manager.setPanelCollapsed('data-panel', false, {
      persist: false,
      syncShare: false,
    });
    manager.setPanelCollapsed('data-panel', true, {
      persist: false,
      syncShare: false,
    });
    const manualContactCollapseRetained =
      manager.cockpitView.contextCollapsed === true;
    manager.cockpitView.setContextCollapsed(false);
    const exited = manager.cockpitView.exit() === true;
    await new Promise((resolve) => setTimeout(resolve, 80));
    return {
      before,
      during,
      after: read(),
      exited,
      clearancePx,
      contactAutoCollapsed,
      contactAutoRestored,
      manualContactCollapseRetained,
    };
  });
  check(
    'Cockpit temporarily collapses standard panels and restores the exact map layout on exit',
    cockpitPanelRoundTrip.exited &&
      Object.values(cockpitPanelRoundTrip.during).every(Boolean) &&
      JSON.stringify(cockpitPanelRoundTrip.after) ===
        JSON.stringify(cockpitPanelRoundTrip.before) &&
      Number.isFinite(cockpitPanelRoundTrip.clearancePx) &&
      cockpitPanelRoundTrip.clearancePx >= 0 &&
      cockpitPanelRoundTrip.contactAutoCollapsed &&
      cockpitPanelRoundTrip.contactAutoRestored &&
      cockpitPanelRoundTrip.manualContactCollapseRetained,
    JSON.stringify(cockpitPanelRoundTrip),
  );
  await enterFromCard(page);
  await page.waitForFunction(
    () =>
      document.body.classList.contains('cockpit-mode') &&
      window.__godsEyeView.styleManager.cockpitView.active,
    { timeout: 10_000 },
  );
  await page.evaluate(() => {
    const manager = window.__godsEyeView.styleManager;
    manager._setCockpitDisclosure('display', false);
    manager._setCockpitDisclosure('radio', false);
  });

  const dmhLocalInfo = await page.evaluate(async () => {
    const cockpit = window.__godsEyeView.styleManager.cockpitView;
    const previous = cockpit.regionalBrief;
    const previousPage = cockpit.briefPageIndex;
    const info = { latitude: -25.28, longitude: -57.63 };
    const fixture = {
      status: 'partial',
      articles: [],
      place: { label: 'DMH QA' },
      weather: { temperatureC: 24, weatherCode: 3 },
      stationObservation: {
        stationName: 'ASUNCION QA',
        distanceM: 1234,
        observedAt: new Date().toISOString(),
        temperatureC: 0,
        humidityPct: 0,
        windKph: 0,
        windDirectionDeg: 0,
      },
    };
    try {
      cockpit.regionalBrief = fixture;
      cockpit.renderRegionalBrief(fixture, info);
      cockpit.showBriefPage(2);
      await new Promise(requestAnimationFrame);
      const station = document.getElementById('cockpit-local-observation');
      const observed =
        !station.hidden &&
        station.textContent.includes('DMH / DINAC') &&
        station.textContent.includes('ASUNCION QA · 1.2 KM') &&
        station.textContent.includes('0.0°C · RH 0% · WIND 0 KM/H') &&
        station.textContent.includes('UTC') &&
        document.getElementById('cockpit-local-temperature').textContent ===
          '24°C';
      cockpit.renderRegionalBrief(
        {
          ...fixture,
          stationObservation: {
            ...fixture.stationObservation,
            observedAt: new Date(Date.now() - 91 * 60000).toISOString(),
          },
        },
        info,
      );
      await new Promise(requestAnimationFrame);
      const expired = station.hidden && !station.textContent;
      cockpit.renderRegionalBrief(fixture, info);
      cockpit.renderRegionalBriefStatus('loading', info);
      await new Promise(requestAnimationFrame);
      return {
        observed,
        expired,
        cleared: station.hidden && !station.textContent,
      };
    } finally {
      cockpit.regionalBrief = previous;
      if (previous)
        cockpit.renderRegionalBrief(previous, previous.coordinates || info);
      else cockpit.renderRegionalBriefStatus('loading', info);
      cockpit.showBriefPage(previousPage);
      await new Promise(requestAnimationFrame);
    }
  });
  check(
    'Local Info separates DMH observations and clears expired or previous-subject readings',
    dmhLocalInfo.observed && dmhLocalInfo.expired && dmhLocalInfo.cleared,
    dmhLocalInfo,
  );

  const smnLocalInfo = await page.evaluate(async () => {
    const cockpit = window.__godsEyeView.styleManager.cockpitView;
    const previous = cockpit.regionalBrief;
    const previousPage = cockpit.briefPageIndex;
    const info = { latitude: -27.37, longitude: -55.9 };
    const text = (id) => document.getElementById(id)?.textContent || '';
    const fixture = {
      status: 'partial',
      articles: [],
      place: { label: 'SMN QA' },
      stationObservation: {
        stationName: 'ENCARNACION QA',
        distanceM: 2000,
        observedAt: new Date().toISOString(),
        temperatureC: 0,
        humidityPct: 0,
        windKph: 0,
      },
      weather: {
        source: 'smn',
        temperatureC: 18.5,
        conditionText: 'Cubierto',
        reportedAt: '2026-10-15T03:00',
        station: { id: '87178', name: 'POSADAS AERO', distanceKm: 6.747 },
      },
    };
    try {
      cockpit.regionalBrief = fixture;
      cockpit.renderRegionalBrief(fixture, info);
      cockpit.showBriefPage(2);
      await new Promise(requestAnimationFrame);
      const station = document.getElementById('cockpit-local-weather-station');
      const observed =
        station &&
        !station.hidden &&
        station.textContent.includes('POSADAS AERO · 6.7 KM FROM QUERY') &&
        station.href === 'https://www.smn.gob.ar/descarga-de-datos' &&
        text('cockpit-local-weather-time').includes('TIME ZONE UNSPECIFIED') &&
        !text('cockpit-local-weather-time').includes('UTC') &&
        text('cockpit-local-precipitation') === '—' &&
        text('cockpit-brief-source').includes('SMN STATION OBSERVATION') &&
        text('cockpit-brief-source').includes('DMH / DINAC') &&
        text('cockpit-local-observation').includes('ENCARNACION QA') &&
        text('cockpit-local-observation').includes('0.0°C');
      cockpit.renderRegionalBrief(
        { ...fixture, weather: { temperatureC: 20, weatherCode: 0 } },
        info,
      );
      await new Promise(requestAnimationFrame);
      const fallback =
        station.hidden &&
        !station.textContent &&
        text('cockpit-local-weather-source') === 'OPEN-METEO' &&
        !document.getElementById('cockpit-local-observation').hidden &&
        text('cockpit-local-observation').includes('ENCARNACION QA');
      cockpit.renderRegionalBriefStatus('loading', info);
      await new Promise(requestAnimationFrame);
      return {
        observed,
        fallback,
        cleared:
          text('cockpit-local-temperature') === '—' &&
          document.getElementById('cockpit-local-observation').hidden &&
          !text('cockpit-local-observation'),
      };
    } finally {
      cockpit.regionalBrief = previous;
      if (previous)
        cockpit.renderRegionalBrief(previous, previous.coordinates || info);
      else cockpit.renderRegionalBriefStatus('loading', info);
      cockpit.showBriefPage(previousPage);
      await new Promise(requestAnimationFrame);
    }
  });
  check(
    'Local Info keeps SMN and DMH independent through model fallback and subject change',
    smnLocalInfo.observed && smnLocalInfo.fallback && smnLocalInfo.cleared,
    smnLocalInfo,
  );

  // The Cockpit's look is picked in its Visual popover, with the look tiles
  // the main page's Visual panel shows (VisualLooks): six tiles, keys 1 to 6.
  const visionCycle = await page.evaluate(async () => {
    const manager = window.__godsEyeView.styleManager;
    const cockpit = manager.cockpitView;
    const tiles = () => [
      ...document.querySelectorAll(
        '#cockpit-display-panel [data-cockpit-display-slot="look"] .visual-presets__style',
      ),
    ];
    const settle = (ms = 900) =>
      new Promise((resolve) => setTimeout(resolve, ms));
    const rendered = () => new Promise((resolve) => setTimeout(resolve, 0));
    const intensities = () =>
      Object.fromEntries(
        Object.entries(manager.stages || {}).map(([name, stage]) => [
          name,
          stage.uniforms?.intensity,
        ]),
      );
    const read = (picked = null) => {
      const pressed = tiles().filter(
        (tile) => tile.getAttribute('aria-pressed') === 'true',
      );
      return {
        mode: cockpit.visionMode,
        pressed: pressed.map((tile) => tile.dataset.style),
        label: pressed[0]
          ?.querySelector('.visual-presets__label')
          ?.textContent?.trim(),
        displayOpen: document
          .getElementById('cockpit-display-toggle-btn')
          ?.getAttribute('aria-expanded'),
        radioOpen: document
          .getElementById('cockpit-radio-toggle-btn')
          ?.getAttribute('aria-expanded'),
        parametersActive: document
          .getElementById('param-slider-panel')
          ?.classList.contains('active'),
        parametersCollapsed: document
          .getElementById('param-slider-panel')
          ?.classList.contains('collapsed'),
        signalCollapsed: cockpit.signalCollapsed,
        focusRetained: !picked || document.activeElement === picked,
        activeStyle: manager.activeStyle,
        intensities: intensities(),
      };
    };
    const reenter = async () => {
      cockpit.exit({ restoreTracking: true });
      await settle();
      for (let attempt = 0; attempt < 40; attempt += 1) {
        if (cockpit.enter() === true) return true;
        await settle(200);
      }
      return false;
    };
    manager._setCockpitDisclosure('radio', false);
    cockpit.setVisionMode('optical');
    // The tiles are in the Visual popover, which its launcher opens.
    const launcher = document.getElementById('cockpit-display-toggle-btn');
    if (launcher.getAttribute('aria-expanded') !== 'true') launcher.click();
    await rendered();
    const order = tiles().map((tile) => tile.dataset.style);
    const keys = tiles().map((tile) => tile.getAttribute('aria-keyshortcuts'));
    const shown =
      tiles().length === 6 &&
      tiles().every(
        (tile) =>
          tile.checkVisibility() && tile.getBoundingClientRect().width > 0,
      );
    if (!shown) throw new Error('Expected six visible Visual tiles');
    const states = [read()];
    for (const style of [
      'thermal',
      'surveillance',
      'retro',
      'noir',
      'anime',
      'normal',
    ]) {
      const picked = tiles().find((tile) => tile.dataset.style === style);
      picked.focus({ preventScroll: true });
      picked.click();
      await rendered();
      states.push(read(picked));
    }
    const originalStyle = manager.activeStyle;
    // A Noir map preset: Cockpit enters on Noir, Normal clears every shader
    // without changing the map preset, and Exit Cockpit restores Noir.
    cockpit.exit({ restoreTracking: true });
    manager.setStyle('noir');
    await settle();
    const enteredOnNoir = await reenter();
    await rendered();
    const entryNoir = read();
    cockpit.setVisionMode('optical');
    await rendered();
    const normalInsideNoir = read();
    cockpit.setVisionMode('crt');
    await rendered();
    const cockpitOnlyCrt = read();
    const exitedNoir = cockpit.exit({ restoreTracking: true }) === true;
    await settle();
    const restoredNoir = { ...read(), cockpitActive: cockpit.active };
    manager.setStyle(originalStyle);
    await settle();
    const reentered = await reenter();
    cockpit.setVisionMode('optical');
    await rendered();
    document.activeElement?.blur?.();
    return {
      order,
      keys,
      shown,
      states,
      enteredOnNoir,
      entryNoir,
      normalInsideNoir,
      cockpitOnlyCrt,
      exitedNoir,
      restoredNoir,
      reentered,
    };
  });
  const cycleModes = [
    'optical',
    'thermal',
    'nvg',
    'crt',
    'noir',
    'anime',
    'optical',
  ];
  const cycleLooks = [
    'normal',
    'thermal',
    'surveillance',
    'retro',
    'noir',
    'anime',
    'normal',
  ];
  const cycleLabels = [
    'Normal',
    'FLIR',
    'NVG',
    'CRT',
    'Noir',
    'Anime',
    'Normal',
  ];
  check(
    'the Cockpit look picker shows Normal, FLIR, NVG, CRT, Noir and Anime with keys 1 to 6, and presses the one picked',
    visionCycle.shown &&
      JSON.stringify(visionCycle.order) ===
        JSON.stringify(cycleLooks.slice(0, 6)) &&
      JSON.stringify(visionCycle.keys) ===
        JSON.stringify(['1', '2', '3', '4', '5', '6']) &&
      JSON.stringify(visionCycle.states.map((state) => state.mode)) ===
        JSON.stringify(cycleModes) &&
      visionCycle.states.every(
        (state, index) =>
          JSON.stringify(state.pressed) === JSON.stringify([cycleLooks[index]]),
      ) &&
      JSON.stringify(visionCycle.states.map((state) => state.label)) ===
        JSON.stringify(cycleLabels),
    JSON.stringify({
      order: visionCycle.order,
      keys: visionCycle.keys,
      shown: visionCycle.shown,
      states: visionCycle.states.map(({ mode, pressed, label }) => ({
        mode,
        pressed,
        label,
      })),
    }),
  );
  check(
    'a picked look keeps Visual open with its parameters for every temporary treatment, and focus on its tile',
    visionCycle.states
      .slice(1, 6)
      .every((state) => state.displayOpen === 'true') &&
      visionCycle.states
        .slice(1, 6)
        .every((state) => state.radioOpen === 'false') &&
      visionCycle.states.slice(1, 6).every((state) => state.parametersActive) &&
      visionCycle.states
        .slice(1, 6)
        .every((state) => !state.parametersCollapsed) &&
      visionCycle.states.slice(1, 6).every((state) => state.signalCollapsed) &&
      visionCycle.states.every((state) => state.focusRetained),
    JSON.stringify(visionCycle.states),
  );
  check(
    'each Cockpit vision mode drives only its own shader and Normal clears them all',
    visionCycle.states.slice(1, 6).every((state) => {
      const target = {
        crt: 'retro',
        nvg: 'surveillance',
        thermal: 'thermal',
        anime: 'anime',
        noir: 'noir',
      }[state.mode];
      return Object.entries(state.intensities).every(([name, value]) =>
        name === target ? value > 0 : value === 0,
      );
    }) &&
      Object.values(visionCycle.states[6].intensities).every(
        (value) => value === 0,
      ),
    JSON.stringify(
      visionCycle.states.map(({ mode, intensities }) => ({
        mode,
        intensities,
      })),
    ),
  );
  check(
    'Cockpit enters on the Noir map preset, Normal clears it, and Exit Cockpit restores it',
    visionCycle.enteredOnNoir &&
      visionCycle.entryNoir?.mode === 'noir' &&
      visionCycle.entryNoir?.label === 'Noir' &&
      visionCycle.normalInsideNoir?.mode === 'optical' &&
      visionCycle.normalInsideNoir?.label === 'Normal' &&
      visionCycle.normalInsideNoir?.activeStyle === 'noir' &&
      Object.values(visionCycle.normalInsideNoir?.intensities || {}).every(
        (value) => value === 0,
      ) &&
      visionCycle.cockpitOnlyCrt?.mode === 'crt' &&
      visionCycle.cockpitOnlyCrt?.activeStyle === 'noir' &&
      visionCycle.exitedNoir &&
      !visionCycle.restoredNoir?.cockpitActive &&
      visionCycle.restoredNoir?.activeStyle === 'noir' &&
      visionCycle.restoredNoir?.intensities?.noir === 1 &&
      visionCycle.restoredNoir?.intensities?.retro === 0 &&
      visionCycle.reentered,
    JSON.stringify(visionCycle),
  );
  // The look keys work in Cockpit as they do on the main page.
  for (const [index, expected] of cycleModes.entries()) {
    const key = String((index % 6) + 1);
    await page.keyboard.press(key);
    const mode = await page.evaluate(
      () => window.__godsEyeView.styleManager.cockpitView.visionMode,
    );
    check(
      `key ${key} picks ${cycleLabels[index]} in Cockpit`,
      mode === expected,
      mode,
    );
  }
  await page.evaluate(() =>
    window.__godsEyeView.styleManager.cockpitView.setVisionMode('noir'),
  );
  await page.screenshot({ path: path.join(shotsDir, 'vision-noir.png') });
  await page.evaluate(() =>
    window.__godsEyeView.styleManager.cockpitView.setVisionMode('optical'),
  );

  const originalViewport = page.viewport();
  await page.setViewport({ ...originalViewport, height: 1100 });
  const desktopState = async (variant, openKind) =>
    page.evaluate(
      async ({ variantName, kind }) => {
        const manager = window.__godsEyeView.styleManager;
        const hud = document.getElementById('cockpit-hud');
        const signal = document.getElementById('cockpit-signal-stream');
        const utility = document.getElementById('cockpit-utility-controls');
        const display = document.getElementById('cockpit-display-toggle-btn');
        const radio = document.getElementById('cockpit-radio-toggle-btn');
        const displayControl = display.closest('.cockpit-utility-control');
        const radioControl = radio.closest('.cockpit-utility-control');
        manager._setCockpitDisclosure('display', false);
        manager._setCockpitDisclosure('radio', false);
        if (variantName === 'off') manager.hud.setMode('off');
        else {
          manager._setHudVariant(variantName);
          manager.hud.setMode('on');
        }
        manager._updateHudButtonState();
        await new Promise((resolve) => setTimeout(resolve, 360));
        if (!manager.cockpitView.active)
          throw new Error('Tracked Cockpit session ended');
        // Cockpit owns --cockpit-utility-top and republishes it every layout tick,
        // so the corridor is driven through its real input: how far up the briefing
        // card reaches. A short card leaves the strip a roomy corridor.
        const priorSignalMaxHeight = signal.style.maxHeight;
        signal.style.maxHeight = '150px';
        manager._setCockpitDisclosure(kind, true);
        // Let Vue render the disclosure, but not the scheduled layout frame: the
        // first syncSignalLayout below must be the first pass.
        await Promise.resolve();
        // One pass must be enough. Record the result of the FIRST layout call, then
        // confirm a second changes nothing, so a convergence regression cannot hide
        // behind a repeated call.
        manager.cockpitView.syncSignalLayout();
        await Promise.resolve();
        const firstPassTop = hud.style.getPropertyValue(
          '--cockpit-utility-top',
        );
        const firstPassPrimaryOnly = utility.classList.contains(
          'layout-primary-only',
        );
        manager.cockpitView.syncSignalLayout();
        await Promise.resolve();
        const signalTop = signal.getBoundingClientRect().top;
        const expanded = kind === 'display' ? displayControl : radioControl;
        const sibling = document.querySelector(
          `[data-cockpit-rail-item="${kind === 'display' ? 'radio' : 'display'}"]`,
        );
        const siblingBox = sibling.getBoundingClientRect();
        const siblingHit = document.elementFromPoint(
          siblingBox.left + siblingBox.width / 2,
          siblingBox.top + siblingBox.height / 2,
        );
        const state = {
          variant: variantName,
          kind,
          signalTop: Math.round(signalTop),
          firstPassTop,
          idempotent:
            firstPassTop ===
              hud.style.getPropertyValue('--cockpit-utility-top') &&
            firstPassPrimaryOnly ===
              utility.classList.contains('layout-primary-only'),
          utilityTop: hud.style.getPropertyValue('--cockpit-utility-top'),
          primaryOnly: utility.classList.contains('layout-primary-only'),
          expandedRect: expanded.getBoundingClientRect().toJSON(),
          siblingRect: sibling.getBoundingClientRect().toJSON(),
          siblingDisplay: getComputedStyle(sibling).display,
          siblingAccessible: !sibling.closest('[aria-hidden="true"]'),
          siblingExpanded: sibling.getAttribute('aria-expanded'),
          siblingHit: Boolean(siblingHit && sibling.contains(siblingHit)),
          contained: expanded.getBoundingClientRect().bottom <= signalTop - 7,
        };
        sibling.focus({ preventScroll: true });
        sibling.click();
        await Promise.resolve();
        state.railSwitchWorks =
          sibling.getAttribute('aria-expanded') === 'true' &&
          !expanded.classList.contains('is-expanded') &&
          (kind === 'display'
            ? radioControl
            : displayControl
          ).getBoundingClientRect().width > 0 &&
          document.activeElement === sibling;
        signal.style.maxHeight = priorSignalMaxHeight;
        manager.cockpitView.syncSignalLayout();
        await Promise.resolve();
        return state;
      },
      { variantName: variant, kind: openKind },
    );

  for (const variant of ['off', 'minimal', 'tactical']) {
    for (const kind of ['display', 'radio']) {
      const state = await desktopState(variant, kind);
      check(
        `${variant} ${kind} keeps the other utility reachable through its rail in a roomy corridor`,
        !state.primaryOnly &&
          state.expandedRect.width > 0 &&
          state.siblingRect.width > 0 &&
          state.siblingRect.height > 0 &&
          state.siblingDisplay !== 'none' &&
          state.siblingAccessible &&
          state.siblingHit &&
          state.siblingExpanded === 'false' &&
          state.railSwitchWorks &&
          state.contained,
        JSON.stringify(state),
      );
      check(
        `${variant} ${kind} settles the strip anchor in one layout pass`,
        state.idempotent && state.firstPassTop === state.utilityTop,
        `first=${state.firstPassTop} settled=${state.utilityTop}`,
      );
    }
  }
  await page.screenshot({ path: path.join(shotsDir, 'roomy-desktop.png') });
  check(
    'roomy screenshot remains in a real Cockpit session',
    await page.evaluate(
      () =>
        document.body.classList.contains('cockpit-mode') &&
        window.__godsEyeView.styleManager.cockpitView.active &&
        getComputedStyle(document.getElementById('cockpit-utility-controls'))
          .display !== 'none',
    ),
  );

  const portalScroll = await page.evaluate(async () => {
    const manager = window.__godsEyeView.styleManager;
    const standard = document.getElementById('pp-toggles');
    const cockpit = document.getElementById('cockpit-display-panel');
    const waitFrames = () =>
      new Promise((resolve) =>
        requestAnimationFrame(() => requestAnimationFrame(resolve)),
      );
    const priorStandardMaxHeight = standard.style.maxHeight;
    const priorStandardHeight = standard.style.height;
    const priorStandardOverflow = standard.style.overflowY;
    const priorCockpitMaxHeight = cockpit.style.maxHeight;
    const priorCockpitHeight = cockpit.style.height;
    const priorCockpitOverflow = cockpit.style.overflowY;
    const standardWasCollapsed = standard.classList.contains('collapsed');
    manager._setCockpitDisplayPortalActive(false);
    document.body.classList.remove('cockpit-mode');
    await waitFrames();
    manager._presentPanel(standard, { collapsed: false });
    standard.style.height = '120px';
    standard.style.maxHeight = '120px';
    standard.style.overflowY = 'auto';
    standard.scrollTop = Math.min(
      80,
      standard.scrollHeight - standard.clientHeight,
    );
    await waitFrames();
    const standardBefore = standard.scrollTop;
    document.body.classList.add('cockpit-mode');
    manager._setCockpitDisplayPortalActive(true);
    manager._setCockpitDisclosure('display', true);
    await waitFrames();
    cockpit.style.height = '120px';
    cockpit.style.maxHeight = '120px';
    cockpit.style.overflowY = 'auto';
    cockpit.scrollTop = Math.min(
      60,
      cockpit.scrollHeight - cockpit.clientHeight,
    );
    await waitFrames();
    const cockpitBefore = cockpit.scrollTop;
    document.body.classList.remove('cockpit-mode');
    manager._setCockpitDisplayPortalActive(false);
    await waitFrames();
    const standardAfter = standard.scrollTop;
    const standardSaved = manager._standardDisplayScrollTop;
    const standardClientHeight = standard.clientHeight;
    const standardScrollHeight = standard.scrollHeight;
    document.body.classList.add('cockpit-mode');
    manager._setCockpitDisplayPortalActive(true);
    manager._setCockpitDisclosure('display', true);
    await waitFrames();
    const cockpitAfter = cockpit.scrollTop;
    standard.style.height = priorStandardHeight;
    standard.style.maxHeight = priorStandardMaxHeight;
    standard.style.overflowY = priorStandardOverflow;
    cockpit.style.height = priorCockpitHeight;
    cockpit.style.maxHeight = priorCockpitMaxHeight;
    cockpit.style.overflowY = priorCockpitOverflow;
    manager._presentPanel(standard, { collapsed: standardWasCollapsed });
    return {
      standardBefore,
      standardAfter,
      standardSaved,
      standardClientHeight,
      standardScrollHeight,
      cockpitBefore,
      cockpitAfter,
    };
  });
  check(
    'Display portal round trip preserves standard and Cockpit scroll owners',
    portalScroll.standardBefore > 0 &&
      portalScroll.cockpitBefore > 0 &&
      portalScroll.standardAfter === portalScroll.standardBefore &&
      portalScroll.cockpitAfter === portalScroll.cockpitBefore,
    JSON.stringify(portalScroll),
  );

  const boundary = await page.evaluate(
    async ({ floor, ratio, gap }) => {
      const manager = window.__godsEyeView.styleManager;
      const hud = document.getElementById('cockpit-hud');
      const signal = document.getElementById('cockpit-signal-stream');
      const utility = document.getElementById('cockpit-utility-controls');
      const display = document.getElementById('cockpit-display-toggle-btn');
      const radio = document.getElementById('cockpit-radio-toggle-btn');
      const displayControl = display.closest('.cockpit-utility-control');
      const radioControl = radio.closest('.cockpit-utility-control');
      const radioRail = document.querySelector(
        '[data-cockpit-rail-item="radio"]',
      );
      const railState = () => {
        const box = radioRail.getBoundingClientRect();
        const hit = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        );
        return {
          railVisible: box.width > 0 && box.height > 0,
          railAccessible: !radioRail.closest('[aria-hidden="true"]'),
          railHit: Boolean(hit && radioRail.contains(hit)),
        };
      };
      if (!manager.cockpitView.active)
        throw new Error('Tracked Cockpit session ended');
      manager._setCockpitDisclosure('radio', false);
      manager._setCockpitDisclosure('display', true);
      await new Promise(requestAnimationFrame);
      // Isolate the briefing-card boundary from the independent REC anchor.
      const rec = document.querySelector('#intel-hud .hud-top-right');
      const priorRecDisplay = rec.style.display;
      rec.style.display = 'none';
      const priorSignalMaxHeight = signal.style.maxHeight;
      const priorSignalHeight = signal.style.height;
      // The strip is pinned to the viewport ceiling once the briefing card grows
      // into its lane, so the corridor is sized by moving that card's top edge —
      // the wall Cockpit actually solves against — not by injecting an anchor.
      // The card is bottom-anchored, so an explicit height moves its top edge.
      const minTop = Math.max(floor, window.innerHeight * ratio);
      const moveSignalTopTo = async (wantTop) => {
        for (let pass = 0; pass < 8; pass += 1) {
          const rect = signal.getBoundingClientRect();
          const delta = wantTop - rect.top;
          if (Math.abs(delta) < 0.2) break;
          const current = parseFloat(signal.style.height) || rect.height;
          signal.style.height = `${Math.max(40, current - delta)}px`;
        }
        // One layout pass owns the decision; the second only proves it settled.
        // (A pass that newly hides the collapsed sibling legitimately re-anchors
        // the now-shorter strip, so idempotence is asserted where the strip's
        // composition is unchanged.)
        manager.cockpitView.syncSignalLayout();
        await Promise.resolve();
        const firstPassTop = hud.style.getPropertyValue(
          '--cockpit-utility-top',
        );
        const firstPassPrimaryOnly = utility.classList.contains(
          'layout-primary-only',
        );
        manager.cockpitView.syncSignalLayout();
        await Promise.resolve();
        return {
          firstPassTop,
          firstPassPrimaryOnly,
          idempotent:
            firstPassTop ===
              hud.style.getPropertyValue('--cockpit-utility-top') &&
            firstPassPrimaryOnly ===
              utility.classList.contains('layout-primary-only'),
        };
      };
      signal.style.maxHeight = 'none';
      signal.style.height = '150px';
      manager.cockpitView.syncSignalLayout();
      await Promise.resolve();
      const priorDisplayMaxHeight = displayControl.style.maxHeight;
      displayControl.style.maxHeight = 'none';
      const expandedHeight = Math.max(
        displayControl.scrollHeight,
        displayControl.getBoundingClientRect().height,
      );
      displayControl.style.maxHeight = priorDisplayMaxHeight;
      const collapsedHeight = Math.max(50, radio.scrollHeight);
      const stripHeight = expandedHeight + collapsedHeight + 7;
      // Straddle the fit by a pixel instead of aiming AT it. `moveSignalTopTo` only
      // converges to within 0.2 px and the production decision is a strict `>`
      // against exactly that budget, so a corridor sized to the boundary itself
      // resolves on sub-pixel residue — a coin flip, not a behaviour. It happened to
      // land heads until Display grew 36 px on 2026-08-22 (the 3D Proximity/All row
      // now ships open), which is what surfaced it. One pixel inside the fit and one
      // pixel outside proves the same transition, deterministically.
      const BOUNDARY_EPSILON_PX = 1;
      const exactSignalTop = minTop + gap + stripHeight + BOUNDARY_EPSILON_PX;
      // Start on the roomy side of the measured layout budget, then cross it
      // by one pixel. The desktop rail stays accessible on either side; the
      // expanded popover still obeys the measured height and first-pass layout.
      const roomySeed = await moveSignalTopTo(exactSignalTop + 80);
      const roomySeedExpanded =
        !utility.classList.contains('layout-primary-only') &&
        roomySeed.firstPassPrimaryOnly === false;
      const exact = {
        ...(await moveSignalTopTo(exactSignalTop)),
        utilityTop: hud.style.getPropertyValue('--cockpit-utility-top'),
        primaryOnly: utility.classList.contains('layout-primary-only'),
        ...railState(),
        siblingAriaHidden: radioControl.getAttribute('aria-hidden'),
      };
      radioRail.focus({ preventScroll: true });
      const constrained = {
        // One pixel on the far side of the same fit (`exactSignalTop` already sits
        // one pixel inside it), so this is still the one-pixel constraint it claims.
        ...(await moveSignalTopTo(exactSignalTop - 2 * BOUNDARY_EPSILON_PX)),
        utilityTop: hud.style.getPropertyValue('--cockpit-utility-top'),
        primaryOnly: utility.classList.contains('layout-primary-only'),
        siblingDisplay: getComputedStyle(radioControl).display,
        siblingRect: radioControl.getBoundingClientRect().toJSON(),
        siblingAriaHidden: radioControl.getAttribute('aria-hidden'),
        ...railState(),
        focusRetained: document.activeElement === radioRail,
        contained:
          displayControl.getBoundingClientRect().bottom <=
          signal.getBoundingClientRect().top - 7,
      };
      const restored = {
        ...(await moveSignalTopTo(exactSignalTop + 80)),
        utilityTop: hud.style.getPropertyValue('--cockpit-utility-top'),
        primaryOnly: utility.classList.contains('layout-primary-only'),
        ...railState(),
        siblingAriaHidden: radioControl.getAttribute('aria-hidden'),
      };
      signal.style.maxHeight = priorSignalMaxHeight;
      signal.style.height = priorSignalHeight;
      rec.style.display = priorRecDisplay;
      manager.cockpitView.syncSignalLayout();
      await Promise.resolve();
      return {
        minTop,
        stripHeight,
        exactSignalTop,
        roomySeedExpanded,
        exact,
        constrained,
        restored,
      };
    },
    {
      floor: COCKPIT_UTILITY_MIN_TOP_PX,
      ratio: COCKPIT_UTILITY_MIN_TOP_RATIO,
      gap: COCKPIT_UTILITY_SIGNAL_GAP_PX,
    },
  );
  check(
    'one-pixel corridor constraint contains the popover and preserves the other utility rail, focus and restoration',
    boundary.roomySeedExpanded &&
      !boundary.exact.primaryOnly &&
      boundary.exact.railVisible &&
      boundary.exact.railAccessible &&
      boundary.exact.railHit &&
      boundary.exact.siblingAriaHidden === 'false' &&
      boundary.constrained.primaryOnly &&
      boundary.constrained.siblingDisplay === 'none' &&
      boundary.constrained.siblingRect.width === 0 &&
      boundary.constrained.siblingAriaHidden === 'true' &&
      boundary.constrained.railVisible &&
      boundary.constrained.railAccessible &&
      boundary.constrained.railHit &&
      boundary.constrained.focusRetained &&
      boundary.constrained.contained &&
      !boundary.restored.primaryOnly &&
      boundary.restored.railVisible &&
      boundary.restored.railAccessible &&
      boundary.restored.railHit &&
      boundary.restored.siblingAriaHidden === 'false',
    JSON.stringify(boundary),
  );
  check(
    'each corridor change is decided by the first layout pass, not a repeated one',
    boundary.exact.idempotent &&
      boundary.restored.idempotent &&
      boundary.constrained.firstPassPrimaryOnly,
    JSON.stringify({
      exact: {
        first: boundary.exact.firstPassTop,
        idempotent: boundary.exact.idempotent,
      },
      constrained: {
        first: boundary.constrained.firstPassTop,
        firstPassPrimaryOnly: boundary.constrained.firstPassPrimaryOnly,
      },
      restored: {
        first: boundary.restored.firstPassTop,
        idempotent: boundary.restored.idempotent,
      },
    }),
  );

  await page.setViewport(originalViewport);
  const signalTransition = await page.evaluate(async () => {
    const manager = window.__godsEyeView.styleManager;
    const cockpit = manager.cockpitView;
    const signalToggle = document.getElementById('cockpit-signal-toggle');
    let expandedEvents = 0;
    const onExpanded = () => {
      expandedEvents += 1;
    };
    cockpit.signalUserCollapsed = false;
    manager._setCockpitDisclosure('display', false);
    manager._setCockpitDisclosure('radio', false);
    cockpit.setSignalCollapsed(true);
    window.addEventListener('gev:cockpit-signal-expanded', onExpanded);
    try {
      cockpit.setSignalCollapsed(false);
      const afterExpansion = expandedEvents;
      cockpit.setSignalCollapsed(false);
      const afterRepeatedExpansion = expandedEvents;

      manager._setCockpitDisclosure('display', true);
      const displayCollapsedSignals = cockpit.signalCollapsed;
      manager._setCockpitDisclosure('display', false);
      const afterUtilityClose = expandedEvents;
      const utilityCloseReopenedSignals = !cockpit.signalCollapsed;

      cockpit.setSignalCollapsed(true, { user: true });
      manager._setCockpitDisclosure('radio', true);
      manager._setCockpitDisclosure('radio', false);
      const manualCollapseRetained =
        cockpit.signalCollapsed && cockpit.signalUserCollapsed;
      // The toggle renders the published collapse on Vue's next flush.
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return {
        afterExpansion,
        afterRepeatedExpansion,
        afterUtilityClose,
        displayCollapsedSignals,
        utilityCloseReopenedSignals,
        manualCollapseRetained,
        signalAriaExpanded: signalToggle?.getAttribute('aria-expanded'),
      };
    } finally {
      window.removeEventListener('gev:cockpit-signal-expanded', onExpanded);
      cockpit.signalUserCollapsed = false;
      cockpit.setSignalCollapsed(false);
    }
  });
  check(
    'Live Signals expansion is edge-triggered and manual collapse remains authoritative',
    signalTransition.afterExpansion === 1 &&
      signalTransition.afterRepeatedExpansion === 1 &&
      signalTransition.afterUtilityClose === 2 &&
      signalTransition.displayCollapsedSignals &&
      signalTransition.utilityCloseReopenedSignals &&
      signalTransition.manualCollapseRetained &&
      signalTransition.signalAriaExpanded === 'false',
    JSON.stringify(signalTransition),
  );
  const contextTransition = await page.evaluate(async () => {
    const cockpit = window.__godsEyeView.styleManager.cockpitView;
    const priorCollapsed = cockpit.contextCollapsed;
    const contextToggle = document.getElementById('cockpit-context-toggle');
    let expandedEvents = 0;
    const onExpanded = () => {
      expandedEvents += 1;
    };
    cockpit.setContextCollapsed(true);
    window.addEventListener('gev:cockpit-context-expanded', onExpanded);
    try {
      cockpit.setContextCollapsed(false);
      const afterExpansion = expandedEvents;
      cockpit.setContextCollapsed(false);
      // The toggle renders the published collapse on Vue's next flush.
      await new Promise((resolve) => requestAnimationFrame(resolve));
      return {
        afterExpansion,
        afterRepeatedExpansion: expandedEvents,
        ariaExpanded: contextToggle?.getAttribute('aria-expanded'),
        label: contextToggle?.getAttribute('aria-label'),
      };
    } finally {
      window.removeEventListener('gev:cockpit-context-expanded', onExpanded);
      cockpit.setContextCollapsed(priorCollapsed);
    }
  });
  check(
    'Contact expansion is edge-triggered and retains its disclosure semantics',
    contextTransition.afterExpansion === 1 &&
      contextTransition.afterRepeatedExpansion === 1 &&
      contextTransition.ariaExpanded === 'true' &&
      contextTransition.label === 'Collapse Contact panel',
    JSON.stringify(contextTransition),
  );
  // Use the real connected DOM to catch focus loss caused by moving live rows.
  const signalFocus = await page.evaluate(async () => {
    const cockpit = window.__godsEyeView.styleManager.cockpitView;
    // The rows render on Vue's next update; a frame is past it.
    const show = async (items) => {
      cockpit.signalItems = items;
      cockpit.publishCockpitSignals();
      await new Promise(requestAnimationFrame);
    };
    const originalItems = cockpit.signalItems;
    const wasCollapsed = cockpit.signalCollapsed;
    const priorPage = cockpit.briefPageIndex;
    cockpit.showBriefPage(0);
    cockpit.setSignalCollapsed(false);
    const item = (id) => ({
      key: `qa-${id}`,
      tone: 'info',
      timestamp: Date.now(),
      title: `QA ${id}`,
      detail: 'Keyboard refresh fixture',
      target: { layerId: 'flights', id },
    });
    const liveUpdate = Object.getOwnPropertyDescriptor(
      cockpit,
      'updateCockpitSignals',
    );
    // The live HUD tick can replace the fixture rows between animation frames.
    // Leave rendering and focus handling live, but let the fixture own its rows.
    cockpit.updateCockpitSignals = () => {};
    try {
      await show([item('focus-a'), item('focus-b')]);
      const button = cockpit.signalList.querySelector(
        '[data-signal-id="focus-a"]',
      );
      button.focus();
      const acquired = document.activeElement === button;
      await show([item('focus-c'), item('focus-b'), item('focus-a')]);
      const retained = document.activeElement === button && button.isConnected;
      const order = [
        ...cockpit.signalList.querySelectorAll('[data-signal-id]'),
      ].map((node) => node.dataset.signalId);
      await show([item('focus-b')]);
      const continuation =
        cockpit.briefTabs[cockpit.briefPageIndex] || cockpit.signalToggle;
      const continued = document.activeElement === continuation;
      await show([item('focus-a'), item('focus-b')]);
      return {
        acquired,
        retained,
        order,
        continued,
        notReclaimed: document.activeElement === continuation,
      };
    } finally {
      await show(originalItems);
      cockpit.showBriefPage(priorPage);
      cockpit.setSignalCollapsed(wasCollapsed);
      if (liveUpdate)
        Object.defineProperty(cockpit, 'updateCockpitSignals', liveUpdate);
      else delete cockpit.updateCockpitSignals;
    }
  });
  check(
    'Cockpit live reorder retains the same connected focus owner',
    signalFocus.acquired &&
      signalFocus.retained &&
      JSON.stringify(signalFocus.order) ===
        JSON.stringify(['focus-c', 'focus-b', 'focus-a']),
    JSON.stringify(signalFocus),
  );
  check(
    'a departed Cockpit contact continues at the footer without later reclaiming focus',
    signalFocus.continued && signalFocus.notReclaimed,
    JSON.stringify(signalFocus),
  );

  // Real keyboard events also verify the nested lightbox does not exit Cockpit.
  await page.focus('#gev-credits .gev-credits-expand');
  await page.keyboard.press('Enter');
  check(
    'keyboard attribution opening focuses Close inside Cockpit',
    await page.evaluate(
      () =>
        document.activeElement?.matches(
          '.gev-credits-panel .ui-dialog-close',
        ) &&
        document
          .querySelector('.gev-credits-expand')
          .getAttribute('aria-expanded') === 'true',
    ),
  );
  await page.screenshot({
    path: path.join(shotsDir, 'keyboard-attribution.png'),
  });
  await page.keyboard.press('Escape');
  check(
    'attribution Escape restores focus and keeps Cockpit active',
    await page.evaluate(
      () =>
        document.activeElement?.classList.contains('gev-credits-expand') &&
        document.activeElement.getAttribute('aria-expanded') === 'false' &&
        window.__godsEyeView.styleManager.cockpitView.active,
    ),
  );
  await page.screenshot({ path: path.join(shotsDir, 'restored-desktop.png') });
  check(
    'restored screenshot remains in a real Cockpit session',
    await page.evaluate(
      () =>
        document.body.classList.contains('cockpit-mode') &&
        window.__godsEyeView.styleManager.cockpitView.active &&
        getComputedStyle(document.getElementById('cockpit-utility-controls'))
          .display !== 'none',
    ),
  );
  const desktopViewActions = await page.evaluate(() => {
    const reset = document
      .getElementById('cockpit-reset-globe')
      ?.getBoundingClientRect();
    const exit = document
      .getElementById('map-view-switch')
      ?.getBoundingClientRect();
    return {
      reset: reset?.toJSON() || null,
      exit: exit?.toJSON() || null,
      viewport: { width: innerWidth, height: innerHeight },
    };
  });
  check(
    'desktop Cockpit Reset and Exit remain readable without overlap',
    desktopViewActions.reset?.width > 44 &&
      desktopViewActions.exit?.width > 70 &&
      desktopViewActions.reset.right <= desktopViewActions.exit.left &&
      desktopViewActions.reset.left >= 0 &&
      desktopViewActions.exit.right <= desktopViewActions.viewport.width,
    JSON.stringify(desktopViewActions),
  );

  // Enable touch without reloading and losing the tracked flight.
  const touch = await page.createCDPSession();
  await page.setViewport({ width: 390, height: 844, deviceScaleFactor: 1 });
  await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
  const mobile = await page.evaluate(async () => {
    const manager = window.__godsEyeView.styleManager;
    const hud = document.getElementById('cockpit-hud');
    const signal = document.getElementById('cockpit-signal-stream');
    const display = document.getElementById('cockpit-display-toggle-btn');
    const radio = document.getElementById('cockpit-radio-toggle-btn');
    const displayControl = display.closest('.cockpit-utility-control');
    const radioControl = radio.closest('.cockpit-utility-control');
    if (!manager.cockpitView.active)
      throw new Error('Tracked Cockpit session ended');
    manager._setCockpitDisclosure('display', false);
    manager._setCockpitDisclosure('radio', false);
    await new Promise(requestAnimationFrame);
    manager.cockpitView.syncSignalLayout();
    const collapsed = {
      display: displayControl.getBoundingClientRect().toJSON(),
      radio: radioControl.getBoundingClientRect().toJSON(),
    };
    display.click();
    await new Promise(requestAnimationFrame);
    manager.cockpitView.syncSignalLayout();
    return {
      collapsed,
      expandedDisplay: displayControl.getBoundingClientRect().toJSON(),
      radioDisplay: getComputedStyle(radioControl).display,
      radioAriaHidden: radioControl.getAttribute('aria-hidden'),
    };
  });
  check(
    'mobile keeps both collapsed launchers and the existing fixed expanded behavior',
    mobile.collapsed.display.width > 0 &&
      mobile.collapsed.radio.width > 0 &&
      mobile.expandedDisplay.width > 0 &&
      mobile.expandedDisplay.width <= 366 &&
      mobile.radioDisplay === 'none' &&
      mobile.radioAriaHidden === 'true',
    JSON.stringify(mobile),
  );
  await page.screenshot({ path: path.join(shotsDir, 'mobile.png') });
  check(
    'mobile screenshot remains in a real Cockpit session',
    await page.evaluate(
      () =>
        document.body.classList.contains('cockpit-mode') &&
        window.__godsEyeView.styleManager.cockpitView.active &&
        getComputedStyle(document.getElementById('cockpit-utility-controls'))
          .display !== 'none',
    ),
  );
  const narrowViewActions = await page.evaluate(() => {
    const reset = document
      .getElementById('cockpit-reset-globe')
      ?.getBoundingClientRect();
    const exit = document
      .getElementById('map-view-switch')
      ?.getBoundingClientRect();
    return {
      reset: reset?.toJSON() || null,
      exit: exit?.toJSON() || null,
      viewport: { width: innerWidth, height: innerHeight },
    };
  });
  check(
    'narrow Cockpit Reset and Exit remain readable without overlap',
    narrowViewActions.reset?.width > 44 &&
      narrowViewActions.exit?.width > 70 &&
      narrowViewActions.reset.right <= narrowViewActions.exit.left &&
      narrowViewActions.reset.left >= 0 &&
      narrowViewActions.exit.right <= narrowViewActions.viewport.width,
    JSON.stringify(narrowViewActions),
  );

  // Opening attribution dismisses an already-seen announcement for the
  // visit. An unseen announcement waits behind Cockpit instead.
  const storiesPopupDisplay = () => {
    const popup = document.getElementById('hPop');
    return popup ? getComputedStyle(popup).display : null;
  };
  const storiesPopupInCockpit = await page.evaluate(storiesPopupDisplay);
  check(
    'the unread Stories announcement waits while Cockpit is open',
    storiesPopupInCockpit === null || storiesPopupInCockpit === 'none',
    String(storiesPopupInCockpit),
  );

  for (const height of [844, 664]) {
    await page.setViewport({ width: 390, height, deviceScaleFactor: 1 });
    await touch.send('Emulation.setTouchEmulationEnabled', { enabled: true });
    const geometry = await page.evaluate(async () => {
      window.__godsEyeView.styleManager._setCockpitDisclosure('display', true);
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      const rect = (selector) =>
        document.querySelector(selector).getBoundingClientRect().toJSON();
      return {
        touch: matchMedia('(pointer: coarse)').matches,
        panel: rect('.cockpit-utility-control.is-expanded'),
        instruments: [
          '.cockpit-speed',
          '.cockpit-heading-value',
          '.cockpit-altitude',
        ].map(rect),
        tick: rect('.cockpit-compass-tape span.active'),
        actions: rect('#view-switcher'),
        credits: rect('#gev-credits'),
      };
    });
    check(
      `390×${height} Visual clears flight readings and actions have their own row`,
      geometry.touch &&
        geometry.panel.height > 0 &&
        geometry.instruments.every(
          (box) => box.height > 0 && geometry.panel.bottom + 8 <= box.top,
        ) &&
        geometry.tick.bottom <= geometry.actions.top &&
        geometry.actions.bottom <= geometry.credits.top,
      JSON.stringify(geometry),
    );
  }

  // Windows too short for the centred row keep it above Reset/Exit.
  for (const [width, height] of [
    [360, 370],
    [320, 360],
    [568, 188],
    [667, 190],
  ]) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    const glyphHits = await page.evaluate(async () => {
      const manager = window.__godsEyeView.styleManager;
      manager._setCockpitDisclosure('display', false);
      manager._setCockpitDisclosure('radio', false);
      await new Promise(requestAnimationFrame);
      await new Promise(requestAnimationFrame);
      return [
        ...document.querySelectorAll(
          '#cockpit-utility-controls .cockpit-utility-glyph',
        ),
      ].map((glyph) => {
        const box = glyph.getBoundingClientRect();
        const target = document.elementFromPoint(
          box.left + box.width / 2,
          box.top + box.height / 2,
        );
        return target && glyph.contains(target)
          ? 'ok'
          : target?.closest('[id]')?.id || null;
      });
    });
    check(
      `${width}×${height} Cockpit Display/Radio glyph centres reach their own launchers`,
      glyphHits.length === 2 && glyphHits.every((hit) => hit === 'ok'),
      JSON.stringify(glyphHits),
    );
  }

  // The phone row's place in each room: centred on Reset/Exit, on screen,
  // tappable, and clear of what that room has space to clear.
  for (const [width, height, room] of [
    [360, 740, 'portrait'],
    [720, 360, 'landscape'],
    [667, 240, 'short'],
    [390, 664, 'portrait'],
    [390, 844, 'portrait'],
  ]) {
    await page.setViewport({ width, height, deviceScaleFactor: 1 });
    const phoneRow = await page.evaluate(async () => {
      const manager = window.__godsEyeView.styleManager;
      manager._setCockpitDisclosure('display', false);
      manager._setCockpitDisclosure('radio', false);
      await new Promise(requestAnimationFrame);
      manager.cockpitView.syncSignalLayout();
      await new Promise(requestAnimationFrame);
      const rect = (element) =>
        element?.getBoundingClientRect().toJSON() || null;
      const hud = (selector) =>
        document.querySelector(`#cockpit-hud ${selector}`);
      const route = document.getElementById('cockpit-route-direction');
      // A live flight may have no route, which hides the DEST cue. Show it while
      // measuring so the clearance check always has a cue to clear.
      const wasHidden = route.hidden;
      try {
        route.hidden = false;
        const controls = [
          ...document.querySelectorAll(
            '#cockpit-utility-controls .cockpit-utility-control',
          ),
        ];
        const launchers = controls.map(rect);
        const rowLeft = Math.min(...launchers.map((launcher) => launcher.left));
        const rowRight = Math.max(
          ...launchers.map((launcher) => launcher.right),
        );
        // Taps beside the row reach what is under it.
        const besideHits = [];
        if (launchers.length) {
          const middle = launchers[0].top + launchers[0].height / 2;
          for (const x of [rowLeft - 8, rowRight + 8]) {
            const target = document.elementFromPoint(x, middle);
            besideHits.push(
              Boolean(target?.closest('#cockpit-utility-controls')),
            );
          }
        }
        return {
          launchers,
          rowLeft,
          rowRight,
          besideHits,
          hits: controls.map((control) => {
            const glyph = control.querySelector('.cockpit-utility-glyph');
            const box = glyph?.getBoundingClientRect();
            const target =
              box &&
              document.elementFromPoint(
                box.left + box.width / 2,
                box.top + box.height / 2,
              );
            return Boolean(target && glyph.contains(target));
          }),
          speed: rect(hud('.cockpit-speed')),
          altitude: rect(hud('.cockpit-altitude')),
          route: rect(route),
          chevron: rect(route.querySelector('.cockpit-route-chevron')),
          reticle: rect(hud('.cockpit-reticle')),
          rollArc: rect(hud('.cockpit-roll-arc')),
          switcher: rect(document.getElementById('view-switcher')),
          viewport: { width: innerWidth, height: innerHeight },
        };
      } finally {
        route.hidden = wasHidden;
      }
    });
    const obstacles = {
      portrait: ['speed', 'altitude', 'route', 'chevron', 'reticle', 'rollArc'],
      // The row covers the roll arc's lower tick ends; ticks and labels stay readable.
      landscape: ['speed', 'altitude', 'route', 'chevron', 'reticle'],
      // No free band between the instruments: the row shares theirs.
      short: ['switcher'],
    }[room];
    const overlaps = (a, b) =>
      Boolean(a && b) &&
      a.left < b.right &&
      b.left < a.right &&
      a.top < b.bottom &&
      b.top < a.bottom;
    const { rowLeft, rowRight } = phoneRow;
    const switcherCentre =
      (phoneRow.switcher?.left + phoneRow.switcher?.right) / 2;
    const [first, second] = phoneRow.launchers;
    check(
      `${width}×${height} Cockpit Visual/Radio row is centred in one line, on screen and tappable${obstacles.length ? `, and clear of ${obstacles.join(', ')}` : ''}`,
      phoneRow.launchers.length === 2 &&
        phoneRow.launchers.every((launcher) => launcher.width > 0) &&
        phoneRow.speed?.width > 0 &&
        phoneRow.altitude?.width > 0 &&
        (room === 'short' ||
          (phoneRow.route?.width > 0 && phoneRow.chevron?.width > 0)) &&
        phoneRow.hits.every(Boolean) &&
        phoneRow.besideHits.every((inside) => !inside) &&
        Math.abs(
          (first?.top + first?.bottom) / 2 - (second?.top + second?.bottom) / 2,
        ) <= 1 &&
        phoneRow.launchers.every((launcher) =>
          obstacles.every((name) => !overlaps(launcher, phoneRow[name])),
        ) &&
        Math.abs((rowLeft + rowRight) / 2 - switcherCentre) <= 2 &&
        rowLeft >= 0 &&
        rowRight <= phoneRow.viewport.width &&
        phoneRow.launchers.every(
          (launcher) =>
            launcher.top >= 0 && launcher.bottom <= phoneRow.viewport.height,
        ),
      JSON.stringify(phoneRow),
    );
  }

  // A Stories tap that Cockpit refuses leaves the announcement unread.
  await page.evaluate(() => document.getElementById('hStories').click());
  await page.waitForFunction(
    () =>
      document.querySelector('#toast.visible')?.textContent ===
      'Exit cockpit to open Stories',
  );

  const resetResult = await page.evaluate(() => {
    // Both the UI and compatibility facade delegate to this navigation owner.
    const manager = window.__godsEyeView.styleManager._locationNavigation;
    const awareness =
      window.__godsEyeView.dataManager.layers.get('military-awareness')?.module;
    const styleManager = window.__godsEyeView.styleManager;
    const styleBefore = styleManager.activeStyle;
    // A Cockpit-only choice that Reset must undo.
    styleManager.cockpitView.setVisionMode('anime');
    window.__qaCockpitReset = {
      calls: 0,
      original: manager.resetToGlobeView,
      subjectId: awareness?.getContextSnapshot?.()?.subject?.id || null,
      styleBefore,
      animeDuringCockpit: styleManager.stages?.anime?.uniforms?.intensity,
    };
    manager.resetToGlobeView = function qaCountedCockpitReset(...args) {
      window.__qaCockpitReset.calls += 1;
      return window.__qaCockpitReset.original.apply(this, args);
    };
    return Boolean(document.getElementById('cockpit-reset-globe'));
  });
  check('Cockpit Reset is present before keyboard activation', resetResult);
  await page.focus('#cockpit-reset-globe');
  await page.keyboard.press('Enter');
  await page.waitForFunction(
    () => !window.__godsEyeView.styleManager.cockpitView.active,
    { timeout: 6_000 },
  );
  await page.waitForFunction(
    () => {
      const viewer = window.__godsEyeView.viewer;
      if (!viewer) return false;
      const height = viewer.camera.positionCartographic?.height;
      return Math.abs(height - 18_000_000) < 150_000;
    },
    { timeout: 6_000 },
  );
  const resetState = await page.evaluate(async () => {
    const { followedOf } = await import('/src/data/followed.js');
    const gev = window.__godsEyeView;
    const qa = window.__qaCockpitReset;
    const awareness = gev.dataManager.layers.get('military-awareness')?.module;
    const subjectId = awareness?.getContextSnapshot?.()?.subject?.id || null;
    const height = gev.viewer.camera.positionCartographic?.height;
    gev.styleManager._locationNavigation.resetToGlobeView = qa.original;
    delete window.__qaCockpitReset;
    return {
      calls: qa.calls,
      cockpitActive: gev.styleManager.cockpitView.active,
      following: Boolean(followedOf(gev.viewer)),
      resetHidden: document.getElementById('cockpit-reset-globe')?.hidden,
      height,
      subjectPreserved: Boolean(qa.subjectId && subjectId === qa.subjectId),
      styleRestored: gev.styleManager.activeStyle === qa.styleBefore,
      animeDuringCockpit: qa.animeDuringCockpit,
      // Cockpit-time intensities are Cockpit's own, so check against the map preset.
      visionRestored: Object.entries(gev.styleManager.stages || {}).every(
        ([name, stage]) =>
          name === gev.styleManager.activeStyle
            ? stage.uniforms?.intensity > 0
            : stage.uniforms?.intensity === 0,
      ),
    };
  });
  check(
    'keyboard Cockpit Reset uses one canonical route, preserves Contact selection and restores the map style',
    resetState.calls === 1 &&
      !resetState.cockpitActive &&
      !resetState.following &&
      resetState.resetHidden &&
      Math.abs(resetState.height - 18_000_000) < 150_000 &&
      resetState.subjectPreserved &&
      resetState.animeDuringCockpit > 0 &&
      resetState.styleRestored &&
      resetState.visionRestored,
    JSON.stringify(resetState),
  );
  const storiesPopupAfterReset = await page.evaluate(storiesPopupDisplay);
  check(
    'Reset restores Stories and preserves attribution dismissal for this visit',
    (await page.evaluate(
      () =>
        document.getElementById('hStories')?.checkVisibility() &&
        localStorage.getItem('gevStoriesPopSeen') !== '1',
    )) &&
      (storiesPopupInCockpit === null
        ? storiesPopupAfterReset === null
        : storiesPopupAfterReset !== null && storiesPopupAfterReset !== 'none'),
    String(storiesPopupAfterReset),
  );
  check(
    'runtime console remains clean',
    consoleErrors.length === 0 && localHttpErrors.length === 0,
    [...localHttpErrors, ...consoleErrors].slice(0, 6).join(' | '),
  );
} finally {
  await page
    .evaluate(() => {
      const manager = window.__godsEyeView?.styleManager;
      const prior = window.__qaCockpitUtilityPrior;
      if (!manager || !prior) return;
      manager._setCockpitDisclosure('display', false);
      manager._setCockpitDisclosure('radio', false);
      if (manager.cockpitView.active && !prior.active)
        manager.cockpitView.exit();
      else manager.cockpitView.active = prior.active;
      const hud = document.getElementById('cockpit-hud');
      const signal = document.getElementById('cockpit-signal-stream');
      hud.hidden = prior.hudHidden;
      signal.hidden = prior.signalHidden;
      manager._setHudVariant(prior.hudVariant);
      manager.hud.setMode(prior.hudVisible ? 'on' : 'off');
      if (prior.utilityTop)
        hud.style.setProperty('--cockpit-utility-top', prior.utilityTop);
      else hud.style.removeProperty('--cockpit-utility-top');
      if (!prior.cockpit) document.body.classList.remove('cockpit-mode');
    })
    .catch(() => {});
  await browser.close();
}

console.log(
  `RESULT: ${failures.length ? 'NOT_READY' : 'READY'} (${failures.length} failures)`,
);
process.exitCode = failures.length ? 1 : 0;
