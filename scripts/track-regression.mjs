#!/usr/bin/env node

import fs from 'node:fs';
import puppeteer from 'puppeteer';
import { classifyAircraft, CLASS_SCALE_3D, CLASS_MODEL_REAL } from '../src/data/aircraftClass.js';
import { ensureGeoidReady, geoidHeight } from '../src/data/geoid.js';

const argv = process.argv.slice(2);
const getFlag = (name) => argv.includes(name);
const getOpt = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};

const APP_URL = getOpt('--url', 'http://localhost:4173');
const APP_ORIGIN = new URL(APP_URL).origin;
const HEADFUL = getFlag('--headful');
const KEEP_OPEN = getFlag('--keep-open');

const CHROME_EXECUTABLE_CANDIDATES = [
  process.env.PUPPETEER_EXECUTABLE_PATH,

  (() => { try { return puppeteer.executablePath(); } catch { return null; } })(),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].filter(Boolean);

function findChromeExecutable() {
  for (const candidate of CHROME_EXECUTABLE_CANDIDATES) {
    try {
      if (fs.existsSync(candidate)) return candidate;
    } catch {

    }
  }
  return null;
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const tag = ok ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m';
  console.log(`  [${tag}] ${name}${detail ? `  — ${detail}` : ''}`);
}
function skip(name, why) {
  results.push({ name, ok: null, detail: why });
  console.log(`  [\x1b[33mSKIP\x1b[0m] ${name}  — ${why}`);
}

const SYNTH = {

  flights: [

    { icao: 'aaa001', callsign: 'SYN001', lon: -97.7431, lat: 30.2672, alt: 9000, vel: 230, track: 90 },
    { icao: 'aaa002', callsign: 'SYN002', lon: -97.7600, lat: 30.2800, alt: 9500, vel: 210, track: 45 },
    { icao: 'aaa003', callsign: 'SYN003', lon: -97.7300, lat: 30.2550, alt: 8700, vel: 250, track: 135 },
  ],

  tle: [
    'ISS (ZARYA)',
    '1 25544U 98067A   24001.50000000  .00016717  00000-0  10270-3 0  9004',
    '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.49814310 12345',
    'HST',
    '1 20580U 90037B   24001.50000000  .00001250  00000-0  67000-4 0  9992',
    '2 20580  28.4700 288.8102 0002613 321.7208 133.2117 15.09299130 12345',
    '',
  ].join('\n'),

  denseTle: [
    'STARLINK-1007',
    '1 44713U 19074A   24001.50000000  .00016717  00000-0  10270-3 0  9004',
    '2 44713  53.0000 247.4627 0006703 130.5360 325.0288 15.06000000 12345',
    '',
  ].join('\n'),
  military: [

    { hex: 'bbb101', flight: 'MIL101', lon: -97.7500, lat: 30.2700, altFt: 28000, track: 270, gsKt: 420, t: 'F16', r: 'AF-101' },
    { hex: 'bbb102', flight: 'MIL102', lon: -97.7350, lat: 30.2600, altFt: 26000, track: 315, gsKt: 400, t: 'F18', r: 'AF-102' },
  ],
};

async function main() {
  console.log(`\n3D Tracking Regression Harness`);
  console.log(`  App URL : ${APP_URL}`);
  console.log(`  Mode    : ${HEADFUL ? 'headful' : 'headless'}\n`);

  try {
    const res = await fetch(APP_URL, { method: 'GET' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    console.error(`\x1b[31mDev server not reachable at ${APP_URL} (${e.message}).\x1b[0m`);
    console.error(`Start it first:  ./scripts/dev-fresh.sh   (or:  npm run dev)`);
    process.exit(2);
  }

  const chromeExecutable = findChromeExecutable();
  if (chromeExecutable) {
    console.log(`  Browser : ${chromeExecutable}\n`);
  }

  const browser = await puppeteer.launch({
    headless: HEADFUL ? false : 'new',

    protocolTimeout: 300_000,
    ...(chromeExecutable ? { executablePath: chromeExecutable } : {}),
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',

      ...(HEADFUL ? [] : ['--use-gl=angle', '--use-angle=swiftshader']),
      '--disable-dev-shm-usage',
      '--disable-web-security',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',

      '--disable-backgrounding-occluded-windows',
      '--window-size=1280,800',
    ],
  });

  const consoleErrors = [];
  const failedResponses = [];
  const sawLog = { detection: false, readout: false };

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    await page.setRequestInterception(true);
    page.on('request', (request) => {
      const url = new URL(request.url());
      if (url.origin === APP_ORIGIN && url.pathname === '/api/openai/hud-summary') {
        request.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ summary: 'QA globe ready' }),
        });
        return;
      }
      request.continue();
    });

    page.on('console', (msg) => {
      const text = msg.text();
      const type = msg.type();
      if (text.includes('[Detection] Initialized')) sawLog.detection = true;
      if (text.includes('[TrackedReadout] Initialized')) sawLog.readout = true;
      if (type === 'error') {

        const isBenign404 = /Failed to load resource.*404/i.test(text);
        const sourceUrl = msg.location()?.url || '';
        if (!isBenign404) consoleErrors.push(sourceUrl ? `${text} [${sourceUrl}]` : text);
      }

      if (process.env.GEV_TEST_VERBOSE) console.log(`    [page:${type}] ${text}`);
    });
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    page.on('response', (response) => {
      if (response.status() >= 500) {
        failedResponses.push(`HTTP ${response.status()} ${response.url()}`);
      }
    });

    await page.evaluateOnNewDocument((synth, appOrigin) => {

      window.__SYNTH = synth;
      window.__SYNTH_HITS = { opensky: 0, mil: 0 };

      const realFetch = window.fetch.bind(window);
      const jsonResponse = (obj) =>
        new Response(JSON.stringify(obj), {
          status: 200,
          headers: { 'Content-Type': 'application/json' },
        });

      window.fetch = (input, init) => {
        const requestUrl = typeof input === 'string' || input instanceof URL
          ? String(input)
          : input?.url;
        const url = new URL(requestUrl, window.location.href);
        const isAppRequest = url.origin === appOrigin;

        if (isAppRequest && url.pathname === '/api/opensky') {
          window.__SYNTH_HITS.opensky++;

          const withheld = (() => {
            try { return window.sessionStorage.getItem('__gevWithhold') || ''; } catch { return ''; }
          })();
          const states = window.__SYNTH.flights
            .filter((f) => f.icao !== withheld)
            .map((f) => ([
            f.icao,
            f.callsign,
            'Synthetica',
            Math.floor(Date.now() / 1000),
            Math.floor(Date.now() / 1000),
            f.lon,
            f.lat,
            f.alt,
            f.onGround === true,
            f.vel,
            f.track,
            0, null, null, null, false, 0,
          ]));
          return Promise.resolve(jsonResponse({ time: Math.floor(Date.now() / 1000), states }));
        }

        if (isAppRequest && url.pathname === '/api/opensky-track') {
          return Promise.resolve(jsonResponse({ path: [] }));
        }

        if (isAppRequest && url.pathname === '/api/adsblol/trace') {
          return Promise.resolve(jsonResponse({ timestamp: Math.floor(Date.now() / 1000), trace: [] }));
        }

        if (isAppRequest && /^\/api\/adsbdb\/(?:type|route)\/[^/]+$/.test(url.pathname)) {
          return Promise.resolve(jsonResponse({}));
        }

        if (isAppRequest && url.pathname === '/api/ais-live') {
          return Promise.resolve(jsonResponse({
            status: 'connected',
            rows: [],
            lastMessageAt: null,
          }));
        }

        if (isAppRequest && url.pathname.startsWith('/api/celestrak/')) {
          const group = url.pathname.slice('/api/celestrak/'.length);

          if (window.__SYNTH.failGroup && group === window.__SYNTH.failGroup) {
            return Promise.resolve(new Response('upstream unavailable', { status: 503 }));
          }
          if (group === 'starlink') {

            if (window.__SYNTH.failDense) {
              return Promise.resolve(new Response('upstream unavailable', { status: 503 }));
            }
            return Promise.resolve(new Response(window.__SYNTH.denseTle, {
              status: 200, headers: { 'Content-Type': 'text/plain' },
            }));
          }

          return Promise.resolve(new Response(window.__SYNTH.tle, {
            status: 200, headers: { 'Content-Type': 'text/plain' },
          }));
        }

        if (url.hostname === 'maps.googleapis.com' && url.pathname.startsWith('/maps/api/geocode')) {
          return Promise.resolve(jsonResponse({ status: 'ZERO_RESULTS', results: [] }));
        }
        if (isAppRequest && url.pathname === '/api/google/nearby-places') {
          return Promise.resolve(jsonResponse({ places: [] }));
        }

        if (isAppRequest && url.pathname === '/api/adsblol/mil') {
          window.__SYNTH_HITS.mil++;
          const ac = window.__SYNTH.military.map((m) => ({
            hex: m.hex,
            flight: m.flight,
            lon: m.lon,
            lat: m.lat,
            alt_baro: m.altFt,
            track: m.track,
            gs: m.gsKt,
            t: m.t,
            r: m.r,
            ownOp: 'SYNTH AF',
            seen_pos: 0,
          }));
          return Promise.resolve(jsonResponse({ msg: 'No error', now: Date.now(), ac }));
        }
        return realFetch(input, init);
      };
    }, SYNTH, APP_ORIGIN);

    console.log('Loading app...');
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    if (HEADFUL) await page.bringToFront();

    await page.waitForFunction(
      () => window.__godsEyeView && window.__godsEyeView.viewer && window.__godsEyeView.dataManager,
      { timeout: 60000, polling: 200 }
    );
    console.log('  App globals ready.\n');

    const evalPage = (fn, ...args) => page.evaluate(fn, ...args);

    console.log('Invariant 4 — init clean');

    await page.waitForFunction(
      () => {
        const dm = window.__godsEyeView.dataManager;
        return dm && dm.layers && dm.layers.size >= 12;
      },
      { timeout: 30000, polling: 200 }
    ).catch(() => {});

    const layerInfo = await evalPage(() => {
      const dm = window.__godsEyeView.dataManager;
      return {
        count: dm.layers.size,
        ids: [...dm.layers.keys()],
        hasFlights: dm.layers.has('flights'),
        hasMilitary: dm.layers.has('military'),
      };
    });
    record('init: >=12 layers registered', layerInfo.count >= 12,
      `${layerInfo.count} layers [${layerInfo.ids.join(', ')}]`);
    record('init: flights + military layers present',
      layerInfo.hasFlights && layerInfo.hasMilitary,
      `flights=${layerInfo.hasFlights} military=${layerInfo.hasMilitary}`);

    await waitFor(() => sawLog.detection && sawLog.readout, 8000).catch(() => {});
    record('init: [Detection] Initialized logged', sawLog.detection);
    record('init: [TrackedReadout] Initialized logged', sawLog.readout);

    record('init: no console errors during boot', consoleErrors.length === 0,
      consoleErrors.length ? `${consoleErrors.length} error(s): ${consoleErrors.slice(0, 3).join(' | ')}` : 'clean');

    const glbControlStarted = await evalPage(async () => {
      window.__qaGlbControl = null;
      window.__qaGlbControlError = null;
      const asset = await fetch('/models/airplane.glb');
      const assetBytes = asset.ok ? (await asset.arrayBuffer()).byteLength : 0;
      if (!asset.ok || assetBytes === 0) {
        throw new Error(`GLB control asset unavailable: HTTP ${asset.status}`);
      }
      const Cesium = await import('/node_modules/cesium/Build/Cesium/index.js');
      const viewer = window.__godsEyeView.viewer;
      const modelMatrix = Cesium.Transforms.eastNorthUpToFixedFrame(
        Cesium.Cartesian3.fromDegrees(-97.7431, 30.2672, 9000),
      );
      void Cesium.Model.fromGltfAsync({
        url: '/models/airplane.glb',
        modelMatrix,
        scale: 1,
      }).then((model) => {
        model.id = 'qa:independent-glb-control';
        window.__qaGlbControl = viewer.scene.primitives.add(model);
        viewer.scene.requestRender();
      }).catch((error) => {
        window.__qaGlbControlError = String(error?.message || error);
      });
      return true;
    }).catch((error) => {
      throw new Error(`Independent GLB capability control could not start: ${error.message}`);
    });
    const glbBackendCapable = glbControlStarted && await page.waitForFunction(() => {
      const control = window.__qaGlbControl;
      window.__godsEyeView.viewer.scene.requestRender();
      return Boolean(control?.ready);
    }, { timeout: 40000, polling: 250 }).then(() => true).catch(() => false);
    const glbControlDetail = await evalPage((capable) => {
      const viewer = window.__godsEyeView.viewer;
      const control = window.__qaGlbControl;
      const error = window.__qaGlbControlError;
      if (control) viewer.scene.primitives.remove(control);
      delete window.__qaGlbControl;
      delete window.__qaGlbControlError;
      return capable ? 'ready' : (error || 'did not become ready');
    }, glbBackendCapable);
    console.log(`  GLB capability control: ${glbBackendCapable ? 'ready' : 'unavailable'} (${glbControlDetail})`);

    await evalPage(() => {
      window.__godsEyeView.viewer.scene.sampleHeight = () => undefined;
    });

    console.log('\nEnabling flights + military layers (synthetic feed)...');
    const enabled = await evalPage(async () => {
      const dm = window.__godsEyeView.dataManager;

      await dm.setEnabled('flights', true);
      await dm.setEnabled('military', true);

      const fl = dm.layers.get('flights').module;
      const mil = dm.layers.get('military').module;
      const models3dButton = document.getElementById('models3d-toggle');
      const models3dOff = { button: null, fl: null, mil: null };
      if (models3dButton) {
        if (!models3dButton.classList.contains('active')) models3dButton.click();
        models3dButton.click();
        models3dOff.button = models3dButton.classList.contains('active');
        models3dOff.fl = fl.getParams().models3d;
        models3dOff.mil = mil.getParams().models3d;
        models3dButton.click();
      }

      await fl.update(window.__godsEyeView.viewer);
      await mil.update(window.__godsEyeView.viewer);
      return {
        flEnabled: dm.isEnabled('flights'),
        milEnabled: dm.isEnabled('military'),
        flStats: fl.getStats(),
        milStats: mil.getStats(),
        models3dButtonActive: models3dButton?.classList.contains('active') === true,
        flModels3d: fl.getParams().models3d,
        milModels3d: mil.getParams().models3d,
        models3dOff,
        hits: window.__SYNTH_HITS,
      };
    });
    console.log(`  flights enabled=${enabled.flEnabled} count=${enabled.flStats.count} | military enabled=${enabled.milEnabled} count=${enabled.milStats.count}`);
    console.log(`  shim hits: opensky=${enabled.hits.opensky} mil=${enabled.hits.mil}`);

    const injectionWorked = enabled.flStats.count > 0 && enabled.milStats.count > 0;
    record('inject: synthetic flights ingested (count>0)', enabled.flStats.count > 0,
      `flights count=${enabled.flStats.count}`);
    record('inject: synthetic military ingested (count>0)', enabled.milStats.count > 0,
      `military count=${enabled.milStats.count}`);
    record('DISPLAY-rail 3D toggle drives both aircraft layers, both directions',
      enabled.models3dButtonActive && enabled.flModels3d && enabled.milModels3d
      && enabled.models3dOff.button === false
      && enabled.models3dOff.fl === false && enabled.models3dOff.mil === false,
      `on: button=${enabled.models3dButtonActive} flights=${enabled.flModels3d} military=${enabled.milModels3d}`
      + ` | off: button=${enabled.models3dOff.button} flights=${enabled.models3dOff.fl} military=${enabled.models3dOff.mil}`);

    if (!injectionWorked) {
      skip('jitter / pull-out / orphan (need synthetic planes)',
        'synthetic injection produced 0 planes — see inject failures above');
      finishAndExit();
      return;
    }

    console.log('\nShare Link v2 — tracked aircraft survives a full reload');
    const shareTracked = await evalPage(() => (
      window.__godsEyeView.dataManager.layers
        .get('flights').module.trackById('aaa001', { origin: 'user' })
    ));
    await page.waitForFunction(
      () => {
        const flights = window.__godsEyeView?.dataManager?.layers?.get('flights')?.module;

        return location.hash.includes('v=2')
          && /[?&#]lo=[^&]*f\.t\.aaa001/.test(location.hash)
          && flights?.getParams?.().selectedFlightsTrackingId === 'aaa001';
      },

      { timeout: 30000, polling: 100 },
    );
    const trackedShareUrl = page.url();
    record(
      'share-v2: explicit aircraft selection reaches the generated URL',

      shareTracked
        && /[?&#]lo=[^&]*f\.t\.aaa001/.test(trackedShareUrl)
        && !trackedShareUrl.includes('f.t.aaa002'),
      trackedShareUrl,
    );

    await page.reload({ waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(
      () => window.__godsEyeView?.dataManager?.layers?.size >= 12,
      { timeout: 60000, polling: 200 },
    );
    await page.waitForFunction(
      () => {
        const manager = window.__godsEyeView?.dataManager;
        const tracked = manager?.layers?.get('flights')?.module?.getTrackedInfo?.();
        return manager?.isEnabled?.('flights')
          && tracked?.icao24 === 'aaa001'
          && window.__godsEyeView.viewer.trackedEntity?.gevTrackedId === 'flights:aaa001';
      },
      { timeout: 30000, polling: 100 },
    );
    const shareReload = await evalPage(() => {
      const manager = window.__godsEyeView.dataManager;
      const flights = manager.layers.get('flights').module;
      return {
        flightsEnabled: manager.isEnabled('flights'),
        trackedId: flights.getTrackedInfo()?.icao24 || null,
        durableId: flights.getParams()?.selectedFlightsTrackingId || null,
        viewerTrackedId: window.__godsEyeView.viewer.trackedEntity?.gevTrackedId || null,
      };
    });
    record(
      'share-v2: full reload restores the selected logical aircraft',
      shareReload.flightsEnabled
        && shareReload.trackedId === 'aaa001'
        && shareReload.durableId === 'aaa001',
      JSON.stringify(shareReload),
    );
    record(
      'share-v2: restored aircraft owns the Cesium follow camera',
      shareReload.viewerTrackedId === 'flights:aaa001',
      `viewerTrackedId=${shareReload.viewerTrackedId}`,
    );

    await evalPage(() => localStorage.removeItem('gev:layer-state:v2'));
    await page.goto(trackedShareUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(
      () => window.__godsEyeView?.dataManager?.layers?.size >= 12,
      { timeout: 60000, polling: 200 },
    );
    await page.waitForFunction(
      () => {
        const manager = window.__godsEyeView?.dataManager;
        const tracked = manager?.layers?.get('flights')?.module?.getTrackedInfo?.();
        return manager?.isEnabled?.('flights')
          && tracked?.icao24 === 'aaa001'
          && window.__godsEyeView.viewer.trackedEntity?.gevTrackedId === 'flights:aaa001';
      },
      { timeout: 30000, polling: 100 },
    );
    const cleanRecipient = await evalPage(() => {
      const manager = window.__godsEyeView.dataManager;
      const flights = manager.layers.get('flights').module;
      return {
        flightsEnabled: manager.isEnabled('flights'),
        trackedId: flights.getTrackedInfo()?.icao24 || null,
        durableId: flights.getParams()?.selectedFlightsTrackingId || null,
        viewerTrackedId: window.__godsEyeView.viewer.trackedEntity?.gevTrackedId || null,
      };
    });
    record(
      'share-v2: clean recipient magic link restores the selected aircraft',
      cleanRecipient.flightsEnabled
        && cleanRecipient.trackedId === 'aaa001'
        && cleanRecipient.durableId === 'aaa001'
        && cleanRecipient.viewerTrackedId === 'flights:aaa001',
      JSON.stringify(cleanRecipient),
    );

    await evalPage(() => window.sessionStorage.setItem('__gevWithhold', 'aaa001'));

    await page.goto('about:blank', { waitUntil: 'domcontentloaded', timeout: 30000 });
    await page.goto(trackedShareUrl, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(
      () => window.__godsEyeView?.dataManager?.layers?.size >= 12,
      { timeout: 60000, polling: 200 },
    );
    await page.waitForFunction(
      () => document.getElementById('loading-screen')?.classList.contains('hidden'),
      { timeout: 60000, polling: 200 },
    );
    await new Promise((resolve) => setTimeout(resolve, 6000));
    const pendingShare = await evalPage(() => ({
      tracked: window.__godsEyeView.dataManager.layers
        .get('flights').module.getTrackedInfo()?.icao24 || null,
      notice: (document.getElementById('global-loading-label')?.textContent || '').trim(),
      noticeShown: !document.getElementById('global-loading-status')?.hidden,
    }));
    record(
      'share-v2: a not-yet-arrived subject is held pending, with no failure notice',
      pendingShare.tracked === null
        && !/unavailable|expired|could not be restored/i.test(
          pendingShare.noticeShown ? pendingShare.notice : '',
        ),
      JSON.stringify(pendingShare),
    );

    await evalPage(() => window.sessionStorage.removeItem('__gevWithhold'));
    await evalPage(async () => {
      const flights = window.__godsEyeView.dataManager.layers.get('flights').module;
      for (let i = 0; i < 3; i += 1) {
        await flights.update(window.__godsEyeView.viewer);
        await new Promise((resolve) => setTimeout(resolve, 600));
      }
    });
    await page.waitForFunction(
      () => window.__godsEyeView?.dataManager?.layers?.get('flights')?.module
        ?.getTrackedInfo?.()?.icao24 === 'aaa001',
      { timeout: 30000, polling: 200 },
    ).catch(() => {});
    const latchedShare = await evalPage(() => ({
      tracked: window.__godsEyeView.dataManager.layers
        .get('flights').module.getTrackedInfo()?.icao24 || null,
      viewerTrackedId: window.__godsEyeView.viewer.trackedEntity?.gevTrackedId || null,
    }));
    record(
      'share-v2: the pending subject latches on when it arrives on a later poll',
      latchedShare.tracked === 'aaa001'
        && latchedShare.viewerTrackedId === 'flights:aaa001',
      JSON.stringify(latchedShare),
    );

    await evalPage(async () => {
      const manager = window.__godsEyeView.dataManager;
      await manager.setEnabled('military', true);
      await manager.layers.get('military').module.update(window.__godsEyeView.viewer);
    });
    await evalPage(() => {
      window.__godsEyeView.viewer.scene.sampleHeight = () => undefined;
    });

    console.log('\nVoice entity context — a click-selected contact answers scope:selected');
    const runnerReady = await evalPage(() => typeof window.__gevVoiceCommands?.runner === 'function');
    if (!runnerReady) {
      skip('voice-context: click-selected aircraft answers scope:selected',
        'voice command runner not exposed on this build');
    } else {
      const flightSelected = await evalPage(async () => {
        const flights = window.__godsEyeView.dataManager.layers.get('flights').module;

        flights.trackById('aaa001', { origin: 'user' });
        const result = await window.__gevVoiceCommands.runner('get_entity_context', { scope: 'selected' });
        return {
          scope: result?.scope || null,
          layerId: result?.selected?.layerId || null,
          id: result?.selected?.id || null,
          name: result?.selected?.name || null,
          latitude: result?.selected?.latitude ?? null,
          callsign: result?.selected?.properties?.callsign || null,
        };
      });
      record(
        'voice-context: click-selected aircraft answers scope:selected',
        flightSelected.scope === 'selected'
          && flightSelected.layerId === 'flights'
          && flightSelected.id === 'aaa001',
        JSON.stringify(flightSelected),
      );
      record(
        'voice-context: the selected contact carries its identity and position',
        flightSelected.name === 'SYN001'
          && flightSelected.callsign === 'SYN001'
          && Number.isFinite(flightSelected.latitude),
        JSON.stringify(flightSelected),
      );

      const switchedSubject = await evalPage(async () => {
        const manager = window.__godsEyeView.dataManager;
        manager.layers.get('flights').module.trackById('aaa002', { origin: 'user' });
        const result = await window.__gevVoiceCommands.runner('get_entity_context', { scope: 'selected' });
        const store = window.__gevContextStore;
        const flightRecords = [...store.entities.values()].filter((r) => r.layerId === 'flights');
        return {
          scope: result?.scope || null,
          id: result?.selected?.id || null,
          flightRecordIds: flightRecords.map((r) => r.id),
        };
      });
      record(
        'voice-context: switching contacts moves the subject and leaves no stale record',
        switchedSubject.scope === 'selected'
          && switchedSubject.id === 'aaa002'
          && switchedSubject.flightRecordIds.length === 1
          && switchedSubject.flightRecordIds[0] === 'aaa002',
        JSON.stringify(switchedSubject),
      );

      const militarySelected = await evalPage(async () => {
        const manager = window.__godsEyeView.dataManager;
        manager.layers.get('flights').module.stopTracking();
        manager.layers.get('military').module.trackById('bbb101', { origin: 'user' });
        const result = await window.__gevVoiceCommands.runner('get_entity_context', { scope: 'selected' });
        return {
          scope: result?.scope || null,
          layerId: result?.selected?.layerId || null,
          id: result?.selected?.id || null,
          name: result?.selected?.name || null,
        };
      });
      record(
        'voice-context: click-selected military contact answers scope:selected',
        militarySelected.scope === 'selected'
          && militarySelected.layerId === 'military'
          && militarySelected.id === 'bbb101'
          && militarySelected.name === 'MIL101',
        JSON.stringify(militarySelected),
      );

      const deselected = await evalPage(async () => {
        const manager = window.__godsEyeView.dataManager;
        manager.layers.get('military').module.stopTracking();
        const result = await window.__gevVoiceCommands.runner('get_entity_context', { scope: 'selected' });
        return { scope: result?.scope || null, selected: result?.selected ?? null };
      });
      record(
        'voice-context: deselecting releases the subject back to in_view',
        deselected.scope === 'in_view' && deselected.selected === null,
        JSON.stringify(deselected),
      );

      console.log('\nVoice entity context — a tracked satellite is a selected subject');
      const satelliteContext = await evalPage(async () => {
        const manager = window.__godsEyeView.dataManager;
        await manager.setEnabled('satellites', true);
        const satellites = manager.layers.get('satellites').module;

        for (let i = 0; i < 80; i += 1) {
          if (satellites.getStats?.().count > 0) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        const tracked = satellites.trackById(25544, { origin: 'user' });
        await new Promise((resolve) => setTimeout(resolve, 500));
        const selected = await window.__gevVoiceCommands.runner('get_entity_context', { scope: 'selected' });

        satellites.trackById(20580, { origin: 'user' });
        await new Promise((resolve) => setTimeout(resolve, 500));
        const switched = await window.__gevVoiceCommands.runner('get_entity_context', { scope: 'selected' });
        const satelliteRecordIds = [...window.__gevContextStore.entities.values()]
          .filter((record) => record.layerId === 'satellites')
          .map((record) => record.id);

        satellites.trackById(25544, { origin: 'user' });
        await new Promise((resolve) => setTimeout(resolve, 500));
        await satellites.update(window.__godsEyeView.viewer);
        await new Promise((resolve) => setTimeout(resolve, 600));
        const afterRebuild = await window.__gevVoiceCommands.runner('get_entity_context', { scope: 'selected' });

        const fullTle = window.__SYNTH.tle;
        const truncatedTle = fullTle.split('\n').slice(3).join('\n');
        window.__SYNTH.tle = truncatedTle;
        window.__SYNTH.failGroup = 'geo';
        await satellites.update(window.__godsEyeView.viewer);
        await new Promise((resolve) => setTimeout(resolve, 800));
        const afterPartial = await window.__gevVoiceCommands.runner('get_entity_context', { scope: 'selected' });
        window.__SYNTH.failGroup = null;
        window.__SYNTH.tle = fullTle;

        await satellites.update(window.__godsEyeView.viewer);
        await new Promise((resolve) => setTimeout(resolve, 800));

        window.__SYNTH.tle = fullTle.split('\n').slice(3).join('\n');
        await satellites.update(window.__godsEyeView.viewer);
        await new Promise((resolve) => setTimeout(resolve, 800));
        const afterSubjectGone = await window.__gevVoiceCommands.runner('get_entity_context', { scope: 'selected' });
        window.__SYNTH.tle = fullTle;

        satellites.setParams({ catalog: 'dense' });
        for (let i = 0; i < 80; i += 1) {
          if (satellites.getStats?.().count > 2) break;
          await new Promise((resolve) => setTimeout(resolve, 250));
        }
        const denseTracked = satellites.trackById(44713, { origin: 'user' });
        await new Promise((resolve) => setTimeout(resolve, 600));
        const denseSelected = await window.__gevVoiceCommands.runner('get_entity_context', { scope: 'selected' });
        window.__SYNTH.failDense = true;
        await satellites.update(window.__godsEyeView.viewer);
        await new Promise((resolve) => setTimeout(resolve, 1200));
        const afterDenseFailure = await window.__gevVoiceCommands.runner('get_entity_context', { scope: 'selected' });
        const catalogModeAfterFailure = satellites.getParams?.().catalog ?? null;
        window.__SYNTH.failDense = false;
        satellites.setParams({ catalog: 'core' });
        satellites.stopTracking?.();
        await new Promise((resolve) => setTimeout(resolve, 400));

        satellites.trackById(25544, { origin: 'user' });
        await new Promise((resolve) => setTimeout(resolve, 400));
        satellites.stopTracking?.();
        await new Promise((resolve) => setTimeout(resolve, 400));
        const released = await window.__gevVoiceCommands.runner('get_entity_context', { scope: 'selected' });
        await manager.setEnabled('satellites', false);

        manager.layers.get('flights').module.trackById('aaa001', { origin: 'user' });
        await new Promise((resolve) => setTimeout(resolve, 600));
        return {
          tracked,
          scope: selected?.scope ?? null,
          layerId: selected?.selected?.layerId ?? null,
          id: selected?.selected?.id ?? null,
          name: selected?.selected?.name ?? null,
          latitude: selected?.selected?.latitude ?? null,
          switchedId: switched?.selected?.id ?? null,
          satelliteRecordIds,
          releasedScope: released?.scope ?? null,
          releasedSelected: released?.selected ?? null,
          rebuiltScope: afterRebuild?.scope ?? null,
          rebuiltId: afterRebuild?.selected?.id ?? null,
          rebuiltLatitude: afterRebuild?.selected?.latitude ?? null,
          goneScope: afterSubjectGone?.scope ?? null,
          goneSelected: afterSubjectGone?.selected ?? null,
          partialScope: afterPartial?.scope ?? null,
          partialId: afterPartial?.selected?.id ?? null,
          denseTracked,
          denseSelectedId: denseSelected?.selected?.id ?? null,
          denseFailureScope: afterDenseFailure?.scope ?? null,
          denseFailureId: afterDenseFailure?.selected?.id ?? null,
          catalogModeAfterFailure,
        };
      });
      record(
        'voice-context: a tracked satellite answers scope:selected with its identity',
        satelliteContext.tracked === true
          && satelliteContext.scope === 'selected'
          && satelliteContext.layerId === 'satellites'
          && satelliteContext.id === '25544'
          && /ISS/.test(satelliteContext.name || '')
          && Number.isFinite(satelliteContext.latitude),
        JSON.stringify(satelliteContext),
      );
      record(
        'voice-context: switching satellites moves the subject and leaves no stale orbit',
        satelliteContext.switchedId === '20580'
          && satelliteContext.satelliteRecordIds.length === 1
          && satelliteContext.satelliteRecordIds[0] === '20580',
        JSON.stringify(satelliteContext),
      );
      record(
        'voice-context: the subject survives a catalog rebuild under the same id',
        satelliteContext.rebuiltScope === 'selected'
          && satelliteContext.rebuiltId === '25544'
          && Number.isFinite(satelliteContext.rebuiltLatitude),
        JSON.stringify(satelliteContext),
      );
      record(
        'voice-context: a subject missing while ANOTHER potential carrier failed is preserved',
        satelliteContext.partialScope === 'selected' && satelliteContext.partialId === '25544',
        JSON.stringify(satelliteContext),
      );
      record(
        'voice-context: a subject that does not survive the rebuild releases the slot',
        satelliteContext.goneScope === 'in_view' && satelliteContext.goneSelected === null,
        JSON.stringify(satelliteContext),
      );
      record(
        'voice-context: a failed DENSE load preserves its subject, even though the mode reverts',
        satelliteContext.denseTracked === true
          && satelliteContext.denseSelectedId === '44713'
          && satelliteContext.catalogModeAfterFailure === 'core'
          && satelliteContext.denseFailureScope === 'selected'
          && satelliteContext.denseFailureId === '44713',
        JSON.stringify(satelliteContext),
      );
      record(
        'voice-context: deselecting a satellite releases the subject',
        satelliteContext.releasedScope === 'in_view' && satelliteContext.releasedSelected === null,
        JSON.stringify(satelliteContext),
      );

      console.log('\nPanel === spoken — one number, through both real call sites');
      const panelVsSpoken = await evalPage(async () => {
        const manager = window.__godsEyeView.dataManager;
        if (!manager.isEnabled('flights')) await manager.setEnabled('flights', true);
        if (!manager.isEnabled('military')) await manager.setEnabled('military', true);

        const button = document.getElementById('global-context-flights-btn');
        if (button && !window.__godsEyeView.styleManager.getContextModeState?.().mode) button.click();
        for (let i = 0; i < 80; i += 1) {
          if (window.__godsEyeView.styleManager.getContextModeState?.().mode) break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        manager.layers.get('flights').module.trackById('aaa001', { origin: 'user' });

        const awareness = manager.layers.get('military-awareness')?.module;
        let snapshot = null;
        for (let i = 0; i < 80; i += 1) {
          snapshot = awareness?.getContextSnapshot?.() || null;
          if (snapshot?.cohorts?.length) break;
          await new Promise((resolve) => setTimeout(resolve, 150));
        }
        if (!snapshot?.subject) return { error: 'awareness produced no subject' };
        const countFor = (id) => {
          const cohort = snapshot.cohorts.find((entry) => entry?.id === id);
          return Number.isFinite(cohort?.count) ? cohort.count : null;
        };

        const panelAircraft = (countFor('flights') ?? 0) + (countFor('military') ?? 0);

        const spoken = await window.__gevVoiceCommands.runner('analyst_query', {
          layers: ['flights', 'military'],
          scope: { kind: 'radius', km: Math.round((snapshot.radiusM || 250000) / 1000) },
        });
        return {
          subject: snapshot.subject.label || snapshot.subject.id || null,
          panelAircraft,
          spokenCount: spoken?.count ?? null,
          spokenEngine: spoken?.window?.engine ?? null,
          spokenCenteredOn: spoken?.window?.centeredOn ?? null,
        };
      });
      record(
        'panel===spoken: the Contacts panel and the voice count are one number',
        !panelVsSpoken.error
          && panelVsSpoken.spokenEngine === 'contacts-window'
          && panelVsSpoken.spokenCount === panelVsSpoken.panelAircraft,
        JSON.stringify(panelVsSpoken),
      );
      record(
        'panel===spoken: the spoken answer names the subject whose window it read',
        !panelVsSpoken.error && panelVsSpoken.spokenCenteredOn === panelVsSpoken.subject,
        JSON.stringify(panelVsSpoken),
      );

      await evalPage(async () => {
        try { await window.__gevVoiceCommands.runner('set_context_mode', { mode: 'off' }); } catch {}
      });

      console.log('\nContext vocabulary — state output speaks the tools\' own words');
      const manualContacts = await evalPage(async () => {
        const button = document.getElementById('global-context-flights-btn');
        if (!button) return { error: 'Contacts control not found' };

        button.click();
        for (let i = 0; i < 60; i += 1) {
          if (window.__godsEyeView.styleManager.getContextModeState?.().mode) break;
          await new Promise((resolve) => setTimeout(resolve, 100));
        }
        const state = await window.__gevVoiceCommands.runner('get_current_view_state');
        return {
          internalMode: window.__godsEyeView.styleManager.getContextModeState?.().mode || null,
          reportedMode: state?.context?.mode ?? null,
          reportedInternal: state?.context?.modeInternal ?? null,
          active: state?.context?.active ?? null,
        };
      });
      record(
        'context-vocab: a manually activated Contacts reports as "contacts", not its internal id',
        manualContacts.internalMode === 'flights'
          && manualContacts.reportedMode === 'contacts'
          && manualContacts.reportedInternal === 'flights'
          && manualContacts.active === true,
        JSON.stringify(manualContacts),
      );

      const roundTrip = await evalPage(async (reported) => {
        const result = await window.__gevVoiceCommands.runner('set_context_mode', { mode: reported });
        const state = await window.__gevVoiceCommands.runner('get_current_view_state');
        return {
          ok: result?.ok ?? null,
          error: result?.error || null,
          resultMode: result?.mode ?? null,
          resultInternal: result?.modeInternal ?? null,
          stateMode: state?.context?.mode ?? null,
        };
      }, manualContacts.reportedMode);
      record(
        'context-vocab: the reported mode round-trips back through set_context_mode',
        roundTrip.ok === true
          && !roundTrip.error
          && roundTrip.resultMode === 'contacts'
          && roundTrip.resultInternal === 'flights'
          && roundTrip.stateMode === 'contacts',
        JSON.stringify(roundTrip),
      );

      const contextOff = await evalPage(async () => {
        const result = await window.__gevVoiceCommands.runner('set_context_mode', { mode: 'off' });
        const state = await window.__gevVoiceCommands.runner('get_current_view_state');
        return {
          resultMode: result?.mode ?? null,
          stateMode: state?.context?.mode ?? null,
          stateInternal: state?.context?.modeInternal ?? null,
        };
      });
      record(
        'context-vocab: no context reports as "off", never a bare null',
        contextOff.resultMode === 'off'
          && contextOff.stateMode === 'off'
          && contextOff.stateInternal === null,
        JSON.stringify(contextOff),
      );

      console.log('\nAnalyst handoff — a looked-up contact can actually be tracked');
      const handoff = await evalPage(async () => {
        const manager = window.__godsEyeView.dataManager;

        if (!manager.isEnabled('military')) await manager.setEnabled('military', true);
        const mil = manager.layers.get('military').module;
        const priorFixture = window.__SYNTH.military.slice();
        window.__SYNTH.military = [...priorFixture, {
          hex: 'bbb777', flight: '', lon: -97.7440, lat: 30.2680,
          altFt: 1800, track: 210, gsKt: 130, t: 'UH60', r: '6606',
        }];
        try {
          await mil.update(window.__godsEyeView.viewer);

          const analyst = await window.__gevVoiceCommands.runner('analyst_query', {
            layers: ['military'], scope: { kind: 'anywhere' }, limit: 10,
          });
          const item = (analyst?.items || []).find((entry) => entry.id === '6606') || null;
          const tracked = item
            ? await window.__gevVoiceCommands.runner('track_entity', { query: item.id, layerId: 'military' })
            : null;
          return {
            militaryEnabled: manager.isEnabled('military'),
            militaryCount: mil.getStats?.().count ?? null,
            itemCount: (analyst?.items || []).length,
            itemFound: Boolean(item),
            itemId: item?.id ?? null,
            itemIcao: item?.icao24 ?? null,
            trackOk: tracked?.ok ?? null,
            trackError: tracked?.error ?? null,
            trackedIcao: mil.getTrackedInfo()?.icao24 ?? null,
          };
        } finally {
          window.__SYNTH.military = priorFixture;
          mil.stopTracking();
          await mil.update(window.__godsEyeView.viewer);
        }
      });
      record(
        'analyst-handoff: a callsign-less contact is named by the tail number the app shows',
        handoff.itemFound && handoff.itemId === '6606',
        JSON.stringify(handoff),
      );
      record(
        'analyst-handoff: the identity the analyst returned is trackable, first try',
        handoff.trackOk === true
          && !handoff.trackError
          && handoff.trackedIcao === 'bbb777',
        JSON.stringify(handoff),
      );
      record(
        'analyst-handoff: the result carries the hex key the tracker keys on',
        handoff.itemIcao === 'bbb777',
        JSON.stringify(handoff),
      );

      await evalPage(() => {
        window.__godsEyeView.dataManager.layers.get('flights').module.trackById('aaa001', { origin: 'user' });
      });
      await page.waitForFunction(
        () => window.__godsEyeView?.dataManager?.layers?.get('flights')?.module
          ?.getTrackedInfo?.()?.icao24 === 'aaa001',
        { timeout: 15000, polling: 100 },
      );
    }

    console.log('\nInvariant 1 — no jitter (model visual centre === detectable pos)');

    await evalPage(() => {
      window.__findTrackedModel = function () {
        const v = window.__godsEyeView.viewer;
        const prims = v.scene.primitives;
        const out = [];
        const walk = (coll) => {
          const n = coll.length;
          for (let i = 0; i < n; i++) {
            const p = coll.get(i);
            if (!p) continue;

            if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }

            if (p.modelMatrix && typeof p.ready !== 'undefined') out.push(p);
          }
        };
        walk(prims);

        const shown = out.filter((m) => m.show && m.ready);
        const pool = shown.length ? shown : out;
        if (!pool.length) return null;

        const fl = window.__godsEyeView.dataManager.layers.get('flights').module;

        const trackedInfo = fl.getTrackedInfo();
        const exactPickModel = trackedInfo
          ? pool.find((model) => String(model.id) === trackedInfo.icao24)
          : null;
        if (exactPickModel) return exactPickModel;
        const ent = window.__godsEyeView.viewer.trackedEntity;
        let tracked = null;
        if (ent && typeof ent.gevDisplayPosition === 'function') tracked = ent.gevDisplayPosition();
        if (!tracked) return pool[0];
        let best = null, bestD = Infinity;
        for (const m of pool) {
          const mm = m.modelMatrix;
          const dx = mm[12] - tracked.x, dy = mm[13] - tracked.y, dz = mm[14] - tracked.z;
          const d = dx * dx + dy * dy + dz * dz;
          if (d < bestD) { bestD = d; best = m; }
        }

        return bestD < 1000 * 1000 ? best : null;
      };
    });

    const trackedIcao = SYNTH.flights[0].icao;
    await evalPage((icao) => {
      window.__godsEyeView.dataManager.layers.get('flights').module.trackById(icao);
    }, trackedIcao);
    await sleep(1500);

    const modelUp = await page.waitForFunction((icao) => {
      const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
      const ti = fl.getTrackedInfo();
      if (!ti || ti.icao24 !== icao) return false;
      const found = window.__findTrackedModel ? window.__findTrackedModel() : null;
      return !!(found && found.ready && found.show && String(found.id) === icao);
    }, { timeout: 60000, polling: 250 }, trackedIcao).then(() => true).catch(() => false);
    record('3D: tracked commercial model becomes ready through the DISPLAY toggle', modelUp,
      modelUp ? `ready+shown id=${trackedIcao}` : 'tracked product model never became ready+shown');

    let jitterResult;
    if (!modelUp) {

      jitterResult = await sampleFrames(page, 30, (icao) => {
        const dm = window.__godsEyeView.dataManager;
        const fl = dm.layers.get('flights').module;
        const ent = window.__godsEyeView.viewer.trackedEntity;
        const disp = ent && typeof ent.gevDisplayPosition === 'function' ? ent.gevDisplayPosition() : null;
        const dets = fl.getDetectableObjects({ maxCount: 1000 });
        const me = dets.find((d) => d.id === icao || d.id === (fl.getTrackedInfo() && fl.getTrackedInfo().callsign));
        if (!disp || !me || !me.position) return null;
        const dx = disp.x - me.position.x, dy = disp.y - me.position.y, dz = disp.z - me.position.z;
        return Math.sqrt(dx * dx + dy * dy + dz * dz);
      }, trackedIcao);
      console.log('  (3D model did not render under SwiftShader; testing the shared display-position contract directly)');
    } else {

      jitterResult = await sampleFrames(page, 30, (icao) => {
        const dm = window.__godsEyeView.dataManager;
        const fl = dm.layers.get('flights').module;
        const ti = fl.getTrackedInfo();
        const model = window.__findTrackedModel();
        if (!model) return null;
        const mm = model.modelMatrix;
        const scale = Number.isFinite(model.computedScale)
          ? model.computedScale
          : (Number.isFinite(model.scale) ? model.scale : 1);

        const x = 0 * scale;
        const y = 0 * scale;
        const z = 0 * scale;
        const visual = {
          x: mm[0] * x + mm[4] * y + mm[8] * z + mm[12],
          y: mm[1] * x + mm[5] * y + mm[9] * z + mm[13],
          z: mm[2] * x + mm[6] * y + mm[10] * z + mm[14],
        };
        const dets = fl.getDetectableObjects({ maxCount: 1000 });
        const me = dets.find((d) => d.skipLabel)
          || dets.find((d) => d.id === (ti && ti.callsign))
          || dets.find((d) => d.id === icao);
        if (!me || !me.position) return null;
        const dx = visual.x - me.position.x;
        const dy = visual.y - me.position.y;
        const dz = visual.z - me.position.z;
        return Math.sqrt(dx * dx + dy * dy + dz * dz);
      }, trackedIcao);
    }

    const JITTER_TOL_M = 5;
    const samples = jitterResult.values.filter((v) => v != null);
    if (samples.length < 5) {
      skip('jitter: model visual centre === detectable pos', `only ${samples.length} usable samples (positions unavailable)`);
    } else {
      const maxDelta = Math.max(...samples);
      record('jitter: max|visual centre − detectable| ≈ 0 over frames', maxDelta <= JITTER_TOL_M,
        `max=${maxDelta.toFixed(3)} m over ${samples.length} frames (tol ${JITTER_TOL_M} m, mode=${modelUp ? 'model-matrix' : 'display-contract'})`);
    }

    console.log('\nInvariant 2 — no pull-out on track switch');

    const planeA = SYNTH.flights[0].icao;
    const planeB = SYNTH.flights[1].icao;

    await evalPage((icao) => {
      window.__godsEyeView.dataManager.layers.get('flights').module.trackById(icao);
    }, planeA);
    await sleep(1500);

    const heightBefore = await evalPage(() => window.__godsEyeView.viewer.camera.positionCartographic.height);

    const switchSamples = await page.evaluate(async (icao, frames) => {
      const v = window.__godsEyeView.viewer;
      const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
      const heights = [];
      const onTick = () => { heights.push(v.camera.positionCartographic.height); };
      const remove = v.scene.postRender.addEventListener(onTick);
      fl.trackById(icao);
      await new Promise((res) => {
        let n = 0;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          stop();
          res();
        };
        const stop = v.scene.postRender.addEventListener(() => {
          if (++n >= frames) {
            finish();
            return;
          }
          v.scene.requestRender();
        });
        const timer = setTimeout(finish, Math.max(15000, frames * 1500));
        v.scene.requestRender();
      });
      remove();
      return heights;
    }, planeB, 45);

    const maxHeight = Math.max(heightBefore, ...switchSamples);

    const PULLOUT_CEIL_M = 50000;
    record('pull-out: camera stays in follow band on switch (no ~80 km spike)',
      maxHeight < PULLOUT_CEIL_M,
      `maxHeight=${(maxHeight / 1000).toFixed(1)} km (before=${(heightBefore / 1000).toFixed(1)} km, ceil ${PULLOUT_CEIL_M / 1000} km)`);

    const nowTrackingB = await evalPage((icao) => {
      const ti = window.__godsEyeView.dataManager.layers.get('flights').module.getTrackedInfo();
      return !!(ti && ti.icao24 === icao);
    }, planeB);
    record('pull-out: track switch actually landed on plane B', nowTrackingB,
      nowTrackingB ? 'tracking B' : 'switch did not land');

    console.log('\nInvariant 3 — no cross-layer orphan');
    const milHex = SYNTH.military[0].hex;
    const comIcao = SYNTH.flights[2].icao;

    const cross1 = await evalPage(async (hex, icao) => {
      const dm = window.__godsEyeView.dataManager;
      const mil = dm.layers.get('military').module;
      const fl = dm.layers.get('flights').module;
      mil.trackById(hex);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const milTrackedBefore = !!mil.getTrackedInfo();
      fl.trackById(icao);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return {
        milTrackedBefore,
        milTrackedAfter: !!mil.getTrackedInfo(),
        flTrackedAfter: !!fl.getTrackedInfo(),
      };
    }, milHex, comIcao);
    record('orphan: military clears when commercial is tracked',
      cross1.milTrackedBefore && cross1.milTrackedAfter === false && cross1.flTrackedAfter === true,
      `mil before=${cross1.milTrackedBefore} mil after=${cross1.milTrackedAfter} fl after=${cross1.flTrackedAfter}`);

    const cross2 = await evalPage(async (hex, icao) => {
      const dm = window.__godsEyeView.dataManager;
      const mil = dm.layers.get('military').module;
      const fl = dm.layers.get('flights').module;
      fl.trackById(icao);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      const flTrackedBefore = !!fl.getTrackedInfo();
      mil.trackById(hex);
      await new Promise((r) => requestAnimationFrame(() => requestAnimationFrame(r)));
      return {
        flTrackedBefore,
        flTrackedAfter: !!fl.getTrackedInfo(),
        milTrackedAfter: !!mil.getTrackedInfo(),
      };
    }, milHex, comIcao);
    record('orphan: commercial clears when military is tracked',
      cross2.flTrackedBefore && cross2.flTrackedAfter === false && cross2.milTrackedAfter === true,
      `fl before=${cross2.flTrackedBefore} fl after=${cross2.flTrackedAfter} mil after=${cross2.milTrackedAfter}`);

    record('no console errors during tracking exercises', consoleErrors.length === 0,
      consoleErrors.length ? `${consoleErrors.length}: ${consoleErrors.slice(0, 3).join(' | ')}` : 'clean');

    console.log('\nRegression H1 — click on the tracked plane is a no-op');
    const h1Icao = SYNTH.flights[0].icao;
    await evalPage((icao) => {
      window.__godsEyeView.dataManager.layers.get('flights').module.trackById(icao);
    }, h1Icao);
    await sleep(1500);

    const h1ModelUp = await page.waitForFunction((icao) => {
      const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
      const ti = fl.getTrackedInfo();
      if (!ti || ti.icao24 !== icao) return false;
      const found = window.__findTrackedModel ? window.__findTrackedModel() : null;
      return !!(found && found.ready && found.show && String(found.id) === icao);
    }, { timeout: 60000, polling: 250 }, h1Icao).then(() => true).catch(() => false);

    if (h1ModelUp) {
      const modelPickId = await evalPage(() => {
        const m = window.__findTrackedModel();
        return m && m.id !== undefined && m.id !== null ? String(m.id) : null;
      });
      record('H1: tracked standalone model exposes its pick id', modelPickId === h1Icao,
        `model.id=${JSON.stringify(modelPickId)} (want "${h1Icao}")`);
    } else if (!glbBackendCapable) {
      skip('H1: tracked standalone model exposes its pick id',
        `independent GLB control unavailable (${glbControlDetail})`);
    } else {
      record('H1: tracked standalone model exposes its pick id', false,
        'independent GLB control rendered, but the product tracked model did not');
    }

    const h1ClickPoint = await evalPage(() => {
      const v = window.__godsEyeView.viewer;
      const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
      const ti = fl.getTrackedInfo();
      if (!ti) return null;
      const ent = v.trackedEntity;
      const disp = ent && typeof ent.gevDisplayPosition === 'function' ? ent.gevDisplayPosition() : null;
      const pos = disp || ti.position;
      if (!pos) return null;
      const center = v.scene.cartesianToCanvasCoordinates(pos);
      if (!center) return null;
      const isTrackedPick = (picked) => {
        if (!picked) return null;
        if (picked.id === ent) return 'entity';
        const raw = typeof picked.id === 'string' ? picked.id : (picked.primitive && picked.primitive.id);
        return raw === ti.icao24 ? 'icao-pick' : null;
      };
      const offsets = [[0, 0]];
      for (const r of [3, 6, 10, 16, 24]) {
        for (const [dx, dy] of [[r, 0], [-r, 0], [0, r], [0, -r], [r, r], [-r, -r], [r, -r], [-r, r]]) {
          offsets.push([dx, dy]);
        }
      }
      for (const [dx, dy] of offsets) {
        const pt = { x: center.x + dx, y: center.y + dy };
        let picked = null;
        try { picked = v.scene.pick(pt); } catch { picked = null; }
        const via = isTrackedPick(picked);
        if (via) return { x: pt.x, y: pt.y, via };
      }
      return { x: center.x, y: center.y, via: null };
    });

    if (!h1ClickPoint || !h1ClickPoint.via) {
      skip('H1: click on tracked plane keeps tracking (no deselect)',
        'scene.pick could not resolve the tracked plane at its screen position (GL backend picking)');
      skip('H1: click on tracked plane does not pull the camera out',
        'scene.pick could not resolve the tracked plane at its screen position (GL backend picking)');
    } else {
      const h1HeightBefore = await evalPage(() => window.__godsEyeView.viewer.camera.positionCartographic.height);

      await page.mouse.click(h1ClickPoint.x, h1ClickPoint.y);
      const h1Heights = await page.evaluate(async (frames) => {
        const v = window.__godsEyeView.viewer;
        const heights = [];
        await new Promise((res) => {
          let n = 0;
          let settled = false;
          const finish = () => {
            if (settled) return;
            settled = true;
            clearTimeout(timer);
            stop();
            res();
          };
          const stop = v.scene.postRender.addEventListener(() => {
            heights.push(v.camera.positionCartographic.height);
            if (++n >= frames) {
              finish();
              return;
            }
            v.scene.requestRender();
          });
          const timer = setTimeout(finish, Math.max(15000, frames * 1500));
          v.scene.requestRender();
        });
        return heights;
      }, 45);
      const h1StillTracking = await evalPage((icao) => {
        const ti = window.__godsEyeView.dataManager.layers.get('flights').module.getTrackedInfo();
        return !!(ti && ti.icao24 === icao) && !!window.__godsEyeView.viewer.trackedEntity;
      }, h1Icao);
      record('H1: click on tracked plane keeps tracking (no deselect)', h1StillTracking,
        `picked via ${h1ClickPoint.via}; still tracking=${h1StillTracking}`);
      const h1MaxHeight = Math.max(h1HeightBefore, ...h1Heights);
      record('H1: click on tracked plane does not pull the camera out', h1MaxHeight < PULLOUT_CEIL_M,
        `maxHeight=${(h1MaxHeight / 1000).toFixed(1)} km (before=${(h1HeightBefore / 1000).toFixed(1)} km, ceil ${PULLOUT_CEIL_M / 1000} km)`);
    }

    console.log('\nRegression M3 — tracked plane age-out releases the camera in place');
    const m3Icao = SYNTH.flights[0].icao;
    await evalPage((icao) => {
      window.__godsEyeView.dataManager.layers.get('flights').module.trackById(icao);
    }, m3Icao);
    await sleep(1200);

    const m3 = await evalPage(async (icao) => {
      const v = window.__godsEyeView.viewer;
      const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
      const beforeTracking = !!fl.getTrackedInfo();

      window.__SYNTH.flights = window.__SYNTH.flights.filter((f) => f.icao !== icao);

      await fl.update(v);
      await fl.update(v);
      const c0 = v.camera.positionCartographic;
      const atAgeOut = {
        lonDeg: (c0.longitude * 180) / Math.PI,
        latDeg: (c0.latitude * 180) / Math.PI,
        height: c0.height,
      };
      await fl.update(v);
      return {
        beforeTracking,
        atAgeOut,
        stillTrackedAfter: !!fl.getTrackedInfo(),
        viewerStillTracking: !!v.trackedEntity,
      };
    }, m3Icao);

    record('M3: tracking cleared after the tracked plane ages out (getTrackedInfo null)',
      m3.beforeTracking && !m3.stillTrackedAfter,
      `before=${m3.beforeTracking} trackedAfter=${m3.stillTrackedAfter}`);
    record('M3: camera released after age-out (viewer.trackedEntity undefined)',
      !m3.viewerStillTracking,
      `viewerTracked=${m3.viewerStillTracking}`);

    const m3Heights = await page.evaluate(async (frames) => {
      const v = window.__godsEyeView.viewer;
      const heights = [];
      await new Promise((res) => {
        let n = 0;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          stop();
          res();
        };
        const stop = v.scene.postRender.addEventListener(() => {
          heights.push(v.camera.positionCartographic.height);
          if (++n >= frames) {
            finish();
            return;
          }
          v.scene.requestRender();
        });
        const timer = setTimeout(finish, Math.max(15000, frames * 1500));
        v.scene.requestRender();
      });
      return heights;
    }, 90);
    await sleep(800);
    const m3Final = await evalPage(() => {
      const c = window.__godsEyeView.viewer.camera.positionCartographic;
      return {
        lonDeg: (c.longitude * 180) / Math.PI,
        latDeg: (c.latitude * 180) / Math.PI,
        height: c.height,
      };
    });

    const M3_STAY_TOL_M = 2000;
    const m3AltDeltaM = Math.max(
      Math.abs(m3Final.height - m3.atAgeOut.height),
      ...m3Heights.map((h) => Math.abs(h - m3.atAgeOut.height)),
    );
    const m3HorizDeltaM = haversineMeters(
      m3.atAgeOut.latDeg, m3.atAgeOut.lonDeg, m3Final.latDeg, m3Final.lonDeg,
    );
    record('M3: camera stayed in place after age-out — altitude Δ < 2 km',
      m3AltDeltaM < M3_STAY_TOL_M,
      `Δalt=${(m3AltDeltaM / 1000).toFixed(2)} km (tol ${M3_STAY_TOL_M / 1000} km; ageOut=${(m3.atAgeOut.height / 1000).toFixed(1)} km, final=${(m3Final.height / 1000).toFixed(1)} km)`);
    record('M3: camera stayed in place after age-out — horizontal Δ < 2 km',
      m3HorizDeltaM < M3_STAY_TOL_M,
      `Δhoriz=${(m3HorizDeltaM / 1000).toFixed(2)} km (tol ${M3_STAY_TOL_M / 1000} km)`);

    console.log('\nChange 2a — landing-ghost fast cull (1 missed poll; cruise grace intact)');
    const fastCull = await evalPage(async () => {
      const v = window.__godsEyeView.viewer;
      const dm = window.__godsEyeView.dataManager;
      const fl = dm.layers.get('flights').module;
      const mil = dm.layers.get('military').module;
      const has = (mod, id) => mod.getAllPositions(2000).some((p) => p.id === id);

      window.__SYNTH.flights.push({ icao: 'aaa044', callsign: 'SYN044', lon: -97.7420, lat: 30.2660, alt: 120, vel: 18, track: 180 });

      window.__SYNTH.military.push({ hex: 'bbb103', flight: 'MIL103', lon: -97.7480, lat: 30.2680, altFt: 300, track: 90, gsKt: 20, t: 'C130', r: 'AF-103' });
      await fl.update(v);
      await mil.update(v);
      const ingested = { fl: has(fl, 'aaa044'), mil: has(mil, 'bbb103') };

      const cruise = window.__SYNTH.flights.find((f) => f.icao === 'aaa002');
      window.__SYNTH.flights = window.__SYNTH.flights.filter((f) => f.icao !== 'aaa044' && f.icao !== 'aaa002');
      window.__SYNTH.military = window.__SYNTH.military.filter((m) => m.hex !== 'bbb103');
      await fl.update(v);
      await mil.update(v);
      const afterOneMiss = {
        landedGone: !has(fl, 'aaa044'),
        milLandedGone: !has(mil, 'bbb103'),
        cruiseStillThere: has(fl, 'aaa002'),
      };

      if (cruise) window.__SYNTH.flights.push(cruise);
      await fl.update(v);
      return { ingested, afterOneMiss };
    });
    record('fast-cull: landed low+slow synthetics ingested (both layers)',
      fastCull.ingested.fl && fastCull.ingested.mil,
      `flights=${fastCull.ingested.fl} military=${fastCull.ingested.mil}`);
    record('fast-cull: landed plane removed after ONE missed poll (flights)',
      fastCull.afterOneMiss.landedGone,
      `gone=${fastCull.afterOneMiss.landedGone} (grace skipped, was 3 polls)`);
    record('fast-cull: landed plane removed after ONE missed poll (military)',
      fastCull.afterOneMiss.milLandedGone,
      `gone=${fastCull.afterOneMiss.milLandedGone} (grace skipped, was 3 polls)`);
    record('fast-cull: cruise plane keeps the 3-poll grace (present after 1 miss)',
      fastCull.afterOneMiss.cruiseStillThere,
      `present=${fastCull.afterOneMiss.cruiseStillThere}`);

    console.log('\nChange 2b — tracked readout STALE cue during missed-poll grace');
    const staleCheck = await evalPage(async () => {
      const v = window.__godsEyeView.viewer;
      const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
      const labelText = () => {
        const ent = v.trackedEntity;
        if (!ent) return null;

        const model = ent.gevLabelModel;
        if (model) return [model.title, ...(model.details || [])].filter(Boolean).join('\n');
        if (!ent.label || !ent.label.text) return null;
        const t = ent.label.text;
        return typeof t === 'string' ? t : (t.getValue ? String(t.getValue(v.clock.currentTime)) : null);
      };

      fl.trackById('aaa003');
      await fl.update(v);
      const freshLabel = labelText();
      const syn3 = window.__SYNTH.flights.find((f) => f.icao === 'aaa003');
      window.__SYNTH.flights = window.__SYNTH.flights.filter((f) => f.icao !== 'aaa003');
      await fl.update(v);
      const staleLabel = labelText();
      if (syn3) window.__SYNTH.flights.push(syn3);
      await fl.update(v);
      const recoveredLabel = labelText();
      fl.stopTracking();
      return { freshLabel, staleLabel, recoveredLabel };
    });
    record('stale-readout: tracked label carries STALE cue during grace',
      !!staleCheck.staleLabel && staleCheck.staleLabel.includes('STALE')
        && !!staleCheck.freshLabel && !staleCheck.freshLabel.includes('STALE'),
      `fresh="${staleCheck.freshLabel && staleCheck.freshLabel.split('\n')[0]}" stale="${staleCheck.staleLabel && staleCheck.staleLabel.split('\n')[0]}"`);
    record('stale-readout: STALE cue clears when the plane reappears',
      !!staleCheck.recoveredLabel && !staleCheck.recoveredLabel.includes('STALE'),
      `recovered="${staleCheck.recoveredLabel && staleCheck.recoveredLabel.split('\n')[0]}"`);

    console.log('\nChange 3 — ground traffic: full-alpha style, in-place transitions, fast cull');
    const ground = await evalPage(async () => {
      const v = window.__godsEyeView.viewer;
      const dm = window.__godsEyeView.dataManager;
      const fl = dm.layers.get('flights').module;
      const mil = dm.layers.get('military').module;
      const findBB = (id) => {
        let found = null;
        const walk = (coll) => {
          const n = coll.length;
          for (let i = 0; i < n; i++) {
            let p;
            try { p = coll.get(i); } catch { continue; }
            if (!p) continue;
            if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }
            if (p.image !== undefined && p.alignedAxis !== undefined && p.id === id) found = p;
          }
        };
        walk(v.scene.primitives);
        return found;
      };
      const snap = (id) => {
        const bb = findBB(id);
        if (!bb) return null;
        const c = bb.color;
        return {
          show: bb.show, scale: bb.scale, alpha: c.alpha, red: c.red, green: c.green, blue: c.blue,

          ddtd: bb.disableDepthTestDistance === Number.POSITIVE_INFINITY ? 'inf' : bb.disableDepthTestDistance,
        };
      };

      window.__SYNTH.flights.push({ icao: 'aaa066', callsign: 'GND066', lon: -97.7425, lat: 30.2665, alt: 150, vel: 7, track: 45, onGround: true });
      window.__SYNTH.military.push({ hex: 'bbb166', flight: 'MILGND1', lon: -97.7490, lat: 30.2690, altFt: 'ground', track: 120, gsKt: 12, t: 'C130', r: 'AF-166' });
      await fl.update(v);
      await mil.update(v);
      const groundSnap = snap('aaa066');
      const milGroundSnap = snap('bbb166');
      const detectable = fl.getDetectableObjects({ maxCount: 1000 }).some((d) => d.id === 'GND066');

      const gnd = window.__SYNTH.flights.find((f) => f.icao === 'aaa066');
      gnd.onGround = false; gnd.alt = 900; gnd.vel = 75;
      await fl.update(v);
      const airSnap = snap('aaa066');

      gnd.onGround = true; gnd.alt = 150; gnd.vel = 9;
      await fl.update(v);
      const groundAgainSnap = snap('aaa066');

      window.__SYNTH.flights = window.__SYNTH.flights.filter((f) => f.icao !== 'aaa066');
      window.__SYNTH.military = window.__SYNTH.military.filter((m) => m.hex !== 'bbb166');
      await fl.update(v);
      await mil.update(v);
      return {
        groundSnap, milGroundSnap, detectable, airSnap, groundAgainSnap,
        droppedGone: !snap('aaa066'),
        milDroppedGone: !snap('bbb166'),
      };
    });
    const fmtSnap = (s) => (s ? `show=${s.show} scale=${s.scale.toFixed(3)} rgba=(${s.red.toFixed(2)},${s.green.toFixed(2)},${s.blue.toFixed(2)},${s.alpha.toFixed(2)})` : 'missing');

    const isFullWhite = (s) => !!s && s.show && s.alpha === 1 && s.red === 1 && s.green === 1 && s.blue === 1;
    const isFullAmber = (s) => !!s && s.show && s.alpha === 1 && s.red === 1 && s.blue === 0 && Math.abs(s.green - 0xB8 / 255) < 0.02;
    record('ground: on-ground plane renders full-alpha white at ground scale + detectable (flights)',
      isFullWhite(ground.groundSnap) && Math.abs(ground.groundSnap.scale - 0.8) < 1e-6 && ground.detectable,
      `${fmtSnap(ground.groundSnap)} detectable=${ground.detectable}`);
    record('ground: military mirror — alt_baro "ground" renders full-alpha amber',
      isFullAmber(ground.milGroundSnap),
      fmtSnap(ground.milGroundSnap));
    record('ground: takeoff flip restyles in place (white, full alpha, full scale)',
      isFullWhite(ground.airSnap) && Math.abs(ground.airSnap.scale - 1) < 1e-6,
      fmtSnap(ground.airSnap));
    record('ground: landing flip returns to ground scale in place (no removal, still full alpha)',
      isFullWhite(ground.groundAgainSnap) && Math.abs(ground.groundAgainSnap.scale - 0.8) < 1e-6,
      fmtSnap(ground.groundAgainSnap));
    record('ground: landing ghost fast-culls after ONE missed poll; born-parked contact survives the flap (round 7)',
      ground.droppedGone && !ground.milDroppedGone,
      `flights(landed ghost) gone=${ground.droppedGone} military(born parked) gone=${ground.milDroppedGone} (want true/false)`);

    record('ground: depth test disabled for EVERY contact (always visible), incl. across ground flips',
      ground.groundSnap?.ddtd === 'inf' && ground.milGroundSnap?.ddtd === 'inf'
        && ground.airSnap?.ddtd === 'inf' && ground.groundAgainSnap?.ddtd === 'inf',
      `flights=${ground.groundSnap?.ddtd} mil=${ground.milGroundSnap?.ddtd} takeoff=${ground.airSnap?.ddtd} landing=${ground.groundAgainSnap?.ddtd}`);

    console.log('\nGround 3D — grounded planes are model-eligible + snapped to the sampled skin');
    const GROUND3D_STUB_H = 187.5;

    const g3dFlKlass = classifyAircraft({ typeCode: null, category: null });
    const g3dMilKlass = classifyAircraft({ typeCode: 'C130', category: undefined });
    const g3dFlOffset = 6.719 * 1 * (CLASS_SCALE_3D[g3dFlKlass] || 1);

    const g3dMilOffset = CLASS_MODEL_REAL[g3dMilKlass]?.bellyM
      ?? 5.631 * 1 * (CLASS_SCALE_3D[g3dMilKlass] || 1);

    await ensureGeoidReady();
    const g3dFlGeoidN = geoidHeight(30.2668, -97.7445);

    let g3dSetup = null;
    let g3dPrimaryFailure = null;
    let g3dCleanupFailure = null;
    try {
      g3dSetup = await evalPage(() => {
        const gev = window.__godsEyeView;
        const scene = gev.viewer.scene;
        const dm = gev.dataManager;
        const flights = dm.layers.get('flights').module;
        const military = dm.layers.get('military').module;
        const priorModels3d = {
          flights: flights.getParams().models3d,
          military: military.getParams().models3d,
        };
        const priorSampleHeight = scene.sampleHeight;

        window.__g3dPriorSampleHeight = priorSampleHeight;
        window.__g3dPriorTilesLoadedDescriptor = gev.tileset
          ? Object.getOwnPropertyDescriptor(gev.tileset, 'tilesLoaded')
          : null;
        try {

          flights.setParams({ models3d: true });
          military.setParams({ models3d: true });

          let tilesForced = false;
          try {
            if (gev.tileset) {
              Object.defineProperty(gev.tileset, 'tilesLoaded', { value: true, configurable: true });
              tilesForced = gev.tileset.tilesLoaded === true;
            } else {
              tilesForced = true;
            }
          } catch { tilesForced = false; }

          window.__g3dSampleCalls = 0;
          window.__g3dSampleHits = { flights: 0, military: 0 };
          const fixturePoints = {
            flights: { lat: 30.2668, lon: -97.7445 },
            military: { lat: 30.2685, lon: -97.7470 },
          };
          scene.sampleHeight = function (cartographic) {
            window.__g3dSampleCalls += 1;

            const lat = Number(cartographic?.latitude) * 180 / Math.PI;
            const lon = Number(cartographic?.longitude) * 180 / Math.PI;
            if (Number.isFinite(lat) && Number.isFinite(lon)) {
              for (const [layer, target] of Object.entries(fixturePoints)) {
                const dLat = lat - target.lat;
                const dLon = (lon - target.lon) * Math.cos(target.lat * Math.PI / 180);

                if (Math.hypot(dLat, dLon) <= 0.0008) {
                  window.__g3dSampleHits[layer] += 1;
                }
              }
            }
            return 187.5;
          };
          return { tilesForced, priorModels3d };
        } catch (error) {

          const rollbackFailures = [];
          const attemptRollback = (label, operation) => {
            try { operation(); } catch (rollbackError) {
              rollbackFailures.push(`${label}: ${rollbackError?.message || rollbackError}`);
            }
          };
          attemptRollback('restore sampleHeight seam', () => {
            scene.sampleHeight = priorSampleHeight;
          });
          attemptRollback('restore tilesLoaded seam', () => {
            if (!gev.tileset) return;
            const prior = window.__g3dPriorTilesLoadedDescriptor;
            if (prior) Object.defineProperty(gev.tileset, 'tilesLoaded', prior);
            else delete gev.tileset.tilesLoaded;
          });
          attemptRollback('restore flights models3d', () => {
            flights.setParams({ models3d: priorModels3d.flights });
          });
          attemptRollback('restore military models3d', () => {
            military.setParams({ models3d: priorModels3d.military });
          });
          attemptRollback('delete fixture globals', () => {
            delete window.__g3dPriorSampleHeight;
            delete window.__g3dPriorTilesLoadedDescriptor;
            delete window.__g3dSampleCalls;
            delete window.__g3dSampleHits;
          });
          return {
            setupFailure: error?.message || String(error),
            rollbackFailures,
            priorModels3d,
          };
        }
      });
      if (g3dSetup.setupFailure) {
        g3dPrimaryFailure = new Error(`ground-3d setup failed: ${g3dSetup.setupFailure}`);
        if (g3dSetup.rollbackFailures.length > 0) {
          g3dCleanupFailure = new Error(
            `ground-3d setup rollback failed: ${g3dSetup.rollbackFailures.join(' | ')}`,
          );
        }

        g3dSetup = null;
        throw g3dPrimaryFailure;
      }
      record('ground-3d: sampleHeight stub installed + tiles-ready forced', g3dSetup.tilesForced,
        JSON.stringify(g3dSetup));

      const g3dIngest = await evalPage(async () => {
      const v = window.__godsEyeView.viewer;
      const dm = window.__godsEyeView.dataManager;
      const fl = dm.layers.get('flights').module;
      const mil = dm.layers.get('military').module;
      window.__SYNTH.flights.push({ icao: 'aaa077', callsign: 'GND077', lon: -97.7445, lat: 30.2668, alt: 150, vel: 0, track: 45, onGround: true });
      window.__SYNTH.military.push({ hex: 'bbb177', flight: 'MILGND7', lon: -97.7470, lat: 30.2685, altFt: 'ground', track: 120, gsKt: 0, t: 'C130', r: 'AF-177' });
      await fl.update(v);
      await mil.update(v);
      const findBB = (id) => {
        let found = null;
        const walk = (coll) => {
          const n = coll.length;
          for (let i = 0; i < n; i++) {
            let p;
            try { p = coll.get(i); } catch { continue; }
            if (!p) continue;
            if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }
            if (p.image !== undefined && p.alignedAxis !== undefined && p.id === id) found = p;
          }
        };
        walk(v.scene.primitives);
        return found;
      };
      const flBB = findBB('aaa077');
      const milBB = findBB('bbb177');
      if (!flBB || !milBB) return { error: `ground billboards missing (fl=${!!flBB} mil=${!!milBB})` };
      const radius = (pos) => Math.hypot(pos.x, pos.y, pos.z);

      const p = flBB.position;
      const r = Math.hypot(p.x, p.y, p.z);
      const k = (r + 8000) / r;
      v.camera.cancelFlight();
      v.camera.setView({
        destination: { x: p.x * k, y: p.y * k, z: p.z * k },
        orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
      });
      return { flBBRadius: radius(flBB.position), milBBRadius: radius(milBB.position) };
      });
      if (g3dIngest.error) {
        record('ground-3d: grounded synthetics ingested', false, g3dIngest.error);
      } else {
      record('ground-3d: grounded synthetics ingested', true,
        `bb radii fl=${g3dIngest.flBBRadius.toFixed(1)} mil=${g3dIngest.milBBRadius.toFixed(1)}`);

      await evalPage(() => {
        window.__g3dFindModel = function (id) {
          const v = window.__godsEyeView.viewer;
          let found = null;
          const walk = (coll) => {
            const n = coll.length;
            for (let i = 0; i < n; i++) {
              let p;
              try { p = coll.get(i); } catch { continue; }
              if (!p) continue;
              if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }
              if (p.modelMatrix && typeof p.ready !== 'undefined' && p.id === id) found = p;
            }
          };
          walk(v.scene.primitives);
          return found;
        };
      });

      const g3dModelsUp = await page.waitForFunction(() => {
        const fm = window.__g3dFindModel('aaa077');
        const mm = window.__g3dFindModel('bbb177');
        return !!(fm && fm.ready && fm.show && mm && mm.ready && mm.show);
      }, { timeout: 40000, polling: 250 }).then(() => true).catch(() => false);
      if (!glbBackendCapable && !g3dModelsUp) {
        skip('ground-3d: grounded planes are model-eligible and modeled (both layers)',
          `independent GLB control unavailable (${glbControlDetail}); grounded GLB readiness is not observable`);
      } else {
        record('ground-3d: grounded planes are model-eligible and modeled (both layers)', g3dModelsUp,
          g3dModelsUp ? 'fleet models up (ready+shown)' : 'models never became ready+shown');
      }

      if (g3dModelsUp) {

        const g3dState = await evalPage(() => {
          const v = window.__godsEyeView.viewer;
          const findBB = (id) => {
            let found = null;
            const walk = (coll) => {
              const n = coll.length;
              for (let i = 0; i < n; i++) {
                let p;
                try { p = coll.get(i); } catch { continue; }
                if (!p) continue;
                if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }
                if (p.image !== undefined && p.alignedAxis !== undefined && p.id === id) found = p;
              }
            };
            walk(v.scene.primitives);
            return found;
          };
          const modelRadius = (id) => {
            const m = window.__g3dFindModel(id);
            return m ? Math.hypot(m.modelMatrix[12], m.modelMatrix[13], m.modelMatrix[14]) : null;
          };
          return {
            flModelRadius: modelRadius('aaa077'),
            milModelRadius: modelRadius('bbb177'),
            flBBShown: findBB('aaa077')?.show ?? null,
            milBBShown: findBB('bbb177')?.show ?? null,
            sampleCalls: window.__g3dSampleCalls,
            sampleHits: { ...window.__g3dSampleHits },
          };
        });

        const flWantDelta = (GROUND3D_STUB_H + g3dFlOffset) - (150 + g3dFlGeoidN);
        const milWantDelta = (GROUND3D_STUB_H + g3dMilOffset) - 0;
        const flDelta = g3dState.flModelRadius - g3dIngest.flBBRadius;
        const milDelta = g3dState.milModelRadius - g3dIngest.milBBRadius;
        const HEIGHT_TOL_M = 1.0;
        record(`ground-3d: flights model height = sampled skin + belly offset (${g3dFlKlass})`,
          Math.abs(flDelta - flWantDelta) <= HEIGHT_TOL_M,
          `Δradial=${flDelta.toFixed(2)} m want=${flWantDelta.toFixed(2)} m (stub ${GROUND3D_STUB_H} + offset ${g3dFlOffset.toFixed(2)} − alt ${(150 + g3dFlGeoidN).toFixed(2)} [150 baro + ${g3dFlGeoidN.toFixed(2)} geoidN])`);
        record(`ground-3d: military model height = sampled skin + belly offset (${g3dMilKlass})`,
          Math.abs(milDelta - milWantDelta) <= HEIGHT_TOL_M,
          `Δradial=${milDelta.toFixed(2)} m want=${milWantDelta.toFixed(2)} m (stub ${GROUND3D_STUB_H} + offset ${g3dMilOffset.toFixed(2)} − alt 0)`);
        record('ground-3d: billboard→model handoff holds on the ground (icons hidden once models render)',
          g3dState.flBBShown === false && g3dState.milBBShown === false,
          `fl bb.show=${g3dState.flBBShown} mil bb.show=${g3dState.milBBShown}`);
        const bothGroundContactsSampled = g3dState.sampleHits?.flights > 0
          && g3dState.sampleHits?.military > 0;
        record('ground-3d: both grounded synthetic contacts reached the sampling seam',
          bothGroundContactsSampled,
          `sample hits near distinct fixture cells: flights=${g3dState.sampleHits?.flights ?? 0}, military=${g3dState.sampleHits?.military ?? 0}`);

        const WELD_TOL_M = 2.0;

        const ACCESSOR_SEPARATION_EPSILON_M = 0.25;
        const weld = await page.evaluate(async (frames) => {
          const gev = window.__godsEyeView;
          const v = gev.viewer;
          const dm = gev.dataManager;
          const targets = [
            { layer: 'flights', id: 'aaa077', center: [0, 0, 0] },
            { layer: 'military', id: 'bbb177', center: [0, 0, 0] },
          ];
          const out = {};
          for (const t of targets) out[t.layer] = { maxDelta: 0, samples: 0, missing: 0 };
          await new Promise((res) => {
            let n = 0;
            let settled = false;
            const finish = () => {
              if (settled) return;
              settled = true;
              clearTimeout(timer);
              stop();
              res();
            };
            const stop = v.scene.postRender.addEventListener(() => {
              for (const t of targets) {
                const rec = out[t.layer];
                const mod = dm.layers.get(t.layer)?.module;
                const model = window.__g3dFindModel(t.id);
                const objects = mod?.getDetectableObjects?.({
                  mode: 'DENSE', maxCount: 5000, seed: 0,
                }) || [];
                const object = objects.find((o) => o && o.sourceId === t.id);
                if (!object || !object.position || !model || !model.show) {
                  rec.missing++;
                  continue;
                }
                const matrix = model.modelMatrix;
                const scale = Number.isFinite(model.computedScale)
                  ? model.computedScale
                  : (Number.isFinite(model.scale) ? model.scale : 1);
                const x = t.center[0] * scale;
                const y = t.center[1] * scale;
                const z = t.center[2] * scale;
                const visual = {
                  x: matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
                  y: matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
                  z: matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
                };
                const d = Math.hypot(
                  object.position.x - visual.x,
                  object.position.y - visual.y,
                  object.position.z - visual.z,
                );
                if (d > rec.maxDelta) rec.maxDelta = d;
                rec.samples++;
              }
              if (++n >= frames) {
                finish();
                return;
              }
              v.scene.requestRender();
            });
            const timer = setTimeout(finish, Math.max(15000, frames * 1500));
            v.scene.requestRender();
          });
          return out;
        }, 20);
        for (const layer of ['flights', 'military']) {
          const w = weld[layer] || { samples: 0, missing: -1, maxDelta: Infinity };
          record(`weld: ${layer} grounded detection anchor === rendered model visual centre (20 frames)`,
            w.samples >= 15 && w.missing === 0 && w.maxDelta <= WELD_TOL_M,
            `samples=${w.samples} missing=${w.missing} maxΔ=${w.maxDelta.toFixed(3)} m (tol ${WELD_TOL_M} m)`);
        }

        const callsBefore = g3dState.sampleCalls;
        const fleetSampleWindow = await sampleFrames(
          page, 60, () => window.__g3dSampleCalls,
        );
        const callsAfter = await evalPage(() => window.__g3dSampleCalls);
        const fleetFramesComplete = !fleetSampleWindow.timedOut
          && fleetSampleWindow.values.length === 60;
        record('ground-3d: fleet sampling window completed all 60 requested frames',
          fleetFramesComplete,
          `frames=${fleetSampleWindow.values.length}/60 timedOut=${fleetSampleWindow.timedOut}`);
        record('ground-3d: fleet ground sampling is one-shot/per-poll bounded (no per-frame sampling)',
          fleetFramesComplete && bothGroundContactsSampled && (callsAfter - callsBefore) <= 8,
          `sampleHeight calls: before=${callsBefore}, growth over 60 verified frames=${callsAfter - callsBefore} (per-frame would be ~60+)`);

        const trackedTransitionCallsBefore = callsAfter;
        await evalPage(() => {
          window.__godsEyeView.dataManager.layers.get('flights').module.trackById('aaa077');
        });
        const trackedTransitionWindow = await sampleFrames(
          page, 30, () => window.__g3dSampleCalls,
        );
        const trackedTransitionCallsAfter = await evalPage(() => window.__g3dSampleCalls);
        const trackedTransitionFramesComplete = !trackedTransitionWindow.timedOut
          && trackedTransitionWindow.values.length === 30;
        record('ground-3d: tracked loading/ownership sampling window completed all 30 requested frames',
          trackedTransitionFramesComplete,
          `frames=${trackedTransitionWindow.values.length}/30 timedOut=${trackedTransitionWindow.timedOut}`);
        record('ground-3d: tracked loading/ownership ground sampling is bounded (no per-frame sampling)',
          trackedTransitionFramesComplete
            && (trackedTransitionCallsAfter - trackedTransitionCallsBefore) <= 8,
          `sampleHeight growth from before trackById across 30 verified frames=${trackedTransitionCallsAfter - trackedTransitionCallsBefore} (per-frame would be ~30+)`);
        const g3dTrackedUp = await page.waitForFunction(() => {
          const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
          const ti = fl.getTrackedInfo();
          if (!ti || ti.icao24 !== 'aaa077') return false;
          const m = window.__g3dFindModel('aaa077');
          return !!(m && m.ready && m.show);
        }, { timeout: 25000, polling: 250 }).then(() => true).catch(() => false);
        let trackedDetail = 'tracked model never became ready+shown';
        let trackedHeightOk = false;
        if (g3dTrackedUp) {
          const trackedRadius = await evalPage(() => {
            const m = window.__g3dFindModel('aaa077');
            return m ? Math.hypot(m.modelMatrix[12], m.modelMatrix[13], m.modelMatrix[14]) : null;
          });
          const tDelta = trackedRadius - g3dIngest.flBBRadius;
          trackedHeightOk = Math.abs(tDelta - flWantDelta) <= HEIGHT_TOL_M;
          trackedDetail = `tracked model up; Δradial=${tDelta.toFixed(2)} m want=${flWantDelta.toFixed(2)} m`;
        }
        record('ground-3d: TRACKED grounded plane gets the standalone tracked model, ground-snapped',
          g3dTrackedUp && trackedHeightOk, trackedDetail);

        if (g3dTrackedUp) {
          const trackedReadyCallsBefore = await evalPage(() => window.__g3dSampleCalls);
          const trackedReadyWindow = await sampleFrames(
            page, 30, () => window.__g3dSampleCalls,
          );
          const trackedReadyCallsAfter = await evalPage(() => window.__g3dSampleCalls);
          const trackedReadyFramesComplete = !trackedReadyWindow.timedOut
            && trackedReadyWindow.values.length === 30;
          record('ground-3d: tracked ready-state sampling window completed all 30 requested frames',
            trackedReadyFramesComplete,
            `frames=${trackedReadyWindow.values.length}/30 timedOut=${trackedReadyWindow.timedOut}`);
          record('ground-3d: tracked ready-state ground sampling is bounded (no per-frame sampling)',
            trackedReadyFramesComplete
              && (trackedReadyCallsAfter - trackedReadyCallsBefore) <= 8,
            `sampleHeight growth over 30 verified ready-state frames=${trackedReadyCallsAfter - trackedReadyCallsBefore} (per-frame would be ~30+)`);
        } else {
          record('ground-3d: tracked ready-state sampling window completed all 30 requested frames',
            false, 'tracked model never became ready+shown');
          record('ground-3d: tracked ready-state ground sampling is bounded (no per-frame sampling)',
            false, 'tracked model never became ready+shown');
        }

        if (g3dTrackedUp) {
          const trackedWeld = await evalPage(() => {
            const ent = window.__godsEyeView.viewer.trackedEntity;
            const m = window.__g3dFindModel('aaa077');
            if (!m) return { error: 'no tracked model' };
            const matrix = m.modelMatrix;
            const scale = Number.isFinite(m.computedScale)
              ? m.computedScale
              : (Number.isFinite(m.scale) ? m.scale : 1);

            const x = 0 * scale;
            const y = 0 * scale;
            const z = 0 * scale;
            const anchor = {
              x: matrix[0] * x + matrix[4] * y + matrix[8] * z + matrix[12],
              y: matrix[1] * x + matrix[5] * y + matrix[9] * z + matrix[13],
              z: matrix[2] * x + matrix[6] * y + matrix[10] * z + matrix[14],
            };
            const at = (p) => (p ? Math.hypot(
              p.x - anchor.x, p.y - anchor.y, p.z - anchor.z,
            ) : null);
            const visual = typeof ent?.gevVisualPosition === 'function' ? ent.gevVisualPosition() : null;
            const display = typeof ent?.gevDisplayPosition === 'function' ? ent.gevDisplayPosition() : null;
            return {
              hasVisualAccessor: typeof ent?.gevVisualPosition === 'function',
              visualDelta: at(visual),
              displayDelta: at(display),
            };
          });
          const visualOk = trackedWeld.hasVisualAccessor
            && Number.isFinite(trackedWeld.visualDelta)
            && trackedWeld.visualDelta <= WELD_TOL_M;
          record('weld: TRACKED card anchor === rendered tracked model visual centre',
            visualOk,
            trackedWeld.error
              || `visualΔ=${Number(trackedWeld.visualDelta).toFixed(3)} m (tol ${WELD_TOL_M} m), accessor=${trackedWeld.hasVisualAccessor}`);

          const displayDelta = trackedWeld.displayDelta;
          record('weld: gevDisplayPosition still reports the dead-reckoned position (anti-jitter intact)',
            !Number.isFinite(displayDelta) || displayDelta > ACCESSOR_SEPARATION_EPSILON_M,
            Number.isFinite(displayDelta)
              ? `displayΔ=${displayDelta.toFixed(3)} m (must stay > ${ACCESSOR_SEPARATION_EPSILON_M} m — the ground-snap split)`
              : 'display accessor returned null this frame (DR cache invalid) — separation not evaluated');
        }
      }
      }
    } catch (error) {

      g3dPrimaryFailure = error;
    } finally {

      if (g3dSetup) {
        try {
          const cleanupFailures = await evalPage(async (priorModels3d) => {
        const gev = window.__godsEyeView;
        const v = gev.viewer;
        const dm = gev.dataManager;
        const fl = dm.layers.get('flights').module;
        const mil = dm.layers.get('military').module;
        const failures = [];
        const attempt = async (label, operation) => {
          try { await operation(); } catch (error) {
            failures.push(`${label}: ${error?.message || error}`);
          }
        };
        await attempt('stop tracking', () => fl.stopTracking());
        await attempt('remove flights synthetic', () => {
          window.__SYNTH.flights = window.__SYNTH.flights.filter((f) => f.icao !== 'aaa077');
        });
        await attempt('remove military synthetic', () => {
          window.__SYNTH.military = window.__SYNTH.military.filter((m) => m.hex !== 'bbb177');
        });
        await attempt('refresh flights', () => fl.update(v));
        await attempt('refresh military', () => mil.update(v));
        await attempt('restore sampleHeight seam', () => {
          v.scene.sampleHeight = window.__g3dPriorSampleHeight;
        });
        await attempt('restore tilesLoaded seam', () => {
          if (!gev.tileset) return;
          const prior = window.__g3dPriorTilesLoadedDescriptor;
          if (prior) Object.defineProperty(gev.tileset, 'tilesLoaded', prior);
          else delete gev.tileset.tilesLoaded;
        });
        await attempt('restore flights models3d', () => {
          fl.setParams({ models3d: priorModels3d.flights });
        });
        await attempt('restore military models3d', () => {
          mil.setParams({ models3d: priorModels3d.military });
        });
        await attempt('delete fixture globals', () => {
          delete window.__g3dPriorSampleHeight;
          delete window.__g3dPriorTilesLoadedDescriptor;
          delete window.__g3dFindModel;
          delete window.__g3dSampleCalls;
          delete window.__g3dSampleHits;
        });
        return failures;
          }, g3dSetup.priorModels3d);
          if (cleanupFailures.length > 0) {
            g3dCleanupFailure = new Error(`ground-3d cleanup failed: ${cleanupFailures.join(' | ')}`);
          }
        } catch (error) {

          g3dCleanupFailure = error;
        }
      }
    }
    record('ground-3d: scenario completed without an unhandled fixture error',
      g3dPrimaryFailure === null,
      g3dPrimaryFailure
        ? `primary failure: ${g3dPrimaryFailure?.message || g3dPrimaryFailure}`
        : 'primary path completed');
    record('ground-3d: fixture cleanup completed without errors',
      g3dCleanupFailure === null,
      g3dCleanupFailure
        ? `cleanup failure: ${g3dCleanupFailure?.message || g3dCleanupFailure}`
        : (g3dSetup ? 'all owned fixture state released' : 'post-setup cleanup not required'));

    console.log('\nChange 4 — arrival rotation: moveEnd settle pass + horizon-reveal pass');
    const arrival = await evalPage(async () => {
      const v = window.__godsEyeView.viewer;
      const dm = window.__godsEyeView.dataManager;
      const { screenProjectedRotation } = await import('/src/data/iconOrientation.js');

      dm.layers.get('flights').module.setParams({ models3d: false });
      dm.layers.get('military').module.setParams({ models3d: false });
      const findBB = (id) => {
        let found = null;
        const walk = (coll) => {
          const n = coll.length;
          for (let i = 0; i < n; i++) {
            let p;
            try { p = coll.get(i); } catch { continue; }
            if (!p) continue;
            if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }
            if (p.image !== undefined && p.alignedAxis !== undefined && p.id === id) found = p;
          }
        };
        walk(v.scene.primitives);
        return found;
      };
      const nextFrames = (n) => new Promise((res) => {
        let count = 0;
        let settled = false;
        const finish = () => {
          if (settled) return;
          settled = true;
          clearTimeout(timer);
          rm();
          res();
        };
        const rm = v.scene.postRender.addEventListener(() => {
          if (++count >= n) {
            finish();
            return;
          }
          v.scene.requestRender();
        });
        const timer = setTimeout(finish, Math.max(10000, n * 1500));
        v.scene.requestRender();
      });

      // billboard's position radially — no Cesium global needed in-page) so

      const anchor = findBB('aaa002');
      if (!anchor) return { error: 'anchor aaa002 missing' };
      const p = anchor.position;
      const r = Math.hypot(p.x, p.y, p.z);
      const k = (r + 25000) / r;
      v.camera.cancelFlight();
      v.camera.setView({
        destination: { x: p.x * k, y: p.y * k, z: p.z * k },
        orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
      });
      await nextFrames(3);
      const angDiff = (a, b) => Math.abs(Math.atan2(Math.sin(a - b), Math.cos(a - b)));
      const probe = async (id, course) => {
        const bb = findBB(id);
        if (!bb || !bb.show) return { error: `${id} missing/hidden` };
        const r0 = bb.rotation;

        bb.rotation = r0 + 1.5;
        v.camera.moveEnd.raiseEvent();
        await nextFrames(2);
        const afterMoveEnd = bb.rotation;

        const expectedMoveEnd = screenProjectedRotation(v.scene, bb.position, course, null);

        bb.rotation = r0 + 1.5;
        bb.show = false;
        let flipFrame = -1;
        for (let f = 1; f <= 6; f++) {
          await nextFrames(1);
          if (bb.show && flipFrame === -1) flipFrame = f;
          if (f >= 2 && flipFrame !== -1) break;
        }
        const expectedReveal = screenProjectedRotation(v.scene, bb.position, course, null);
        const hasModel = !!(window.__g3dFindModel && window.__g3dFindModel(id));
        return {
          r0,
          dMoveEnd: angDiff(afterMoveEnd, expectedMoveEnd),
          dReveal: angDiff(bb.rotation, expectedReveal),
          shown: bb.show, flipFrame, hasModel,
        };
      };
      const flightCourse = window.__SYNTH.flights.find((f) => f.icao === 'aaa002')?.track ?? 0;
      const militaryCourse = window.__SYNTH.military.find((m) => m.hex === 'bbb101')?.track ?? 0;
      return {
        flights: await probe('aaa002', flightCourse),
        military: await probe('bbb101', militaryCourse),
      };
    });
    const fmtArr = (a) => (!a ? `no result (${arrival?.error || 'phase error'})` : a.error ? a.error
      : `settle-err=${(a.dMoveEnd * 180 / Math.PI).toFixed(1)}° reveal-err=${(a.dReveal * 180 / Math.PI).toFixed(1)}° shown=${a.shown} flipFrame=${a.flipFrame} hasModel=${a.hasModel}`);
    const TAMPER_DEG = 1.5 * 180 / Math.PI;

    const arrOk = (a) => !!a && !a.error && a.shown
      && (a.flipFrame === -1 ? false : a.flipFrame <= 4)
      && a.dMoveEnd * 180 / Math.PI < 10 && a.dReveal * 180 / Math.PI < 10;
    record(`arrival: moveEnd + reveal both re-aim within 4 frames, flights (tamper was ${TAMPER_DEG.toFixed(0)}°)`,
      arrOk(arrival.flights), fmtArr(arrival.flights));
    record(`arrival: moveEnd + reveal both re-aim within 4 frames, military (tamper was ${TAMPER_DEG.toFixed(0)}°)`,
      arrOk(arrival.military), fmtArr(arrival.military));

    console.log('\nDisplay floor — grounded contacts never render below the cell they drifted onto');
    const DISPLAY_FLOOR_LIFT_M = 1.5;
    const DF_LAT = 30.2600, DF_LON = -97.7500;
    const DF_SEED_M = 400;

    const dfSetup = await evalPage(async () => {
      const Cesium = await import('/node_modules/cesium/Build/Cesium/index.js');
      const gev = window.__godsEyeView;
      const v = gev.viewer;
      const fl = gev.dataManager.layers.get('flights').module;

      window.__dfSkinM = null;
      window.__dfSkinSamples = [];
      window.__dfPriorTilesLoadedDescriptor = gev.tileset
        ? Object.getOwnPropertyDescriptor(gev.tileset, 'tilesLoaded')
        : null;
      if (gev.tileset) {
        Object.defineProperty(gev.tileset, 'tilesLoaded', { value: true, configurable: true });
      }
      v.scene.sampleHeight = (cartographic) => {
        if (window.__dfSkinM == null) return undefined;
        const lat = Cesium.Math.toDegrees(Number(cartographic?.latitude));
        const lon = Cesium.Math.toDegrees(Number(cartographic?.longitude));
        if (Number.isFinite(lat) && Number.isFinite(lon)) {
          window.__dfSkinSamples.push({ lat, lon, h: window.__dfSkinM });
          if (window.__dfSkinSamples.length > 512) window.__dfSkinSamples.shift();
        }
        return window.__dfSkinM;
      };
      fl.setParams({ models3d: false });
      window.__dfFindBB = (id) => {
        let found = null;
        const walk = (coll) => {
          const n = coll.length;
          for (let i = 0; i < n; i++) {
            let p; try { p = coll.get(i); } catch { continue; }
            if (!p) continue;
            if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }
            if (p.image !== undefined && p.alignedAxis !== undefined && p.id === id) found = p;
          }
        };
        walk(v.scene.primitives);
        return found;
      };
      window.__dfCarto = (pos) => {
        const c = Cesium.Cartographic.fromCartesian(pos, Cesium.Ellipsoid.WGS84);
        return { lat: Cesium.Math.toDegrees(c.latitude), lon: Cesium.Math.toDegrees(c.longitude), h: c.height };
      };

      window.__dfSettle = (ms) => new Promise((res) => {
        let done = false;
        const tick = () => { if (done) return; v.scene.requestRender(); setTimeout(tick, 30); };
        tick();
        setTimeout(() => { done = true; res(); }, ms);
      });

      window.__dfCountModels = (icao) => {
        let shown = 0;
        let hidden = 0;
        let rendering = 0;
        const walk = (coll) => {
          const n = coll.length;
          for (let i = 0; i < n; i++) {
            let p; try { p = coll.get(i); } catch { continue; }
            if (!p) continue;
            if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }
            if (p.activeAnimations !== undefined && p.minimumPixelSize !== undefined) {
              if (icao !== undefined && p.id !== icao) continue;
              if (p.show) {
                shown += 1;
                if (p.ready === true) rendering += 1;
              } else hidden += 1;
            }
          }
        };
        walk(v.scene.primitives);
        return { shown, hidden, rendering };
      };

      window.__dfModelHeight = (icao) => {
        let h = null;
        const walk = (coll) => {
          const n = coll.length;
          for (let i = 0; i < n; i++) {
            let p; try { p = coll.get(i); } catch { continue; }
            if (!p) continue;
            if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }
            if (p.activeAnimations !== undefined && p.minimumPixelSize !== undefined
              && p.id === icao && p.modelMatrix) {
              const m = p.modelMatrix;

              if (m[12] || m[13] || m[14]) {
                const c = Cesium.Cartographic.fromCartesian(
                  new Cesium.Cartesian3(m[12], m[13], m[14]), Cesium.Ellipsoid.WGS84,
                );
                h = c ? c.height : null;
              }
            }
          }
        };
        walk(v.scene.primitives);
        return h;
      };

      const reg = await import('/src/data/trackedModelRegime.js');
      window.__dfRegime = {
        enter: reg.TRACKED_MODEL_ENTER_ALT_M,
        exit: reg.TRACKED_MODEL_EXIT_ALT_M,
      };

      window.__dfCamH = () => v.camera.positionCartographic.height;

      window.__dfZoomAbove = async (targetH) => {
        let last = window.__dfCamH();
        for (let i = 0; i < 80 && window.__dfCamH() <= targetH; i++) {
          v.camera.zoomOut(Math.max(15000, (targetH - window.__dfCamH()) * 0.9));
          await window.__dfSettle(100);
          const now = window.__dfCamH();
          if (i > 0 && Math.abs(now - last) < 1) break;
          last = now;
        }
        return window.__dfCamH();
      };
      window.__dfZoomBelow = async (targetH) => {
        let last = window.__dfCamH();
        for (let i = 0; i < 80 && window.__dfCamH() >= targetH; i++) {
          v.camera.zoomIn(Math.max(250, (window.__dfCamH() - targetH) * 0.5));
          await window.__dfSettle(100);
          const now = window.__dfCamH();
          if (i > 0 && Math.abs(now - last) < 1) break;
          last = now;
        }
        return window.__dfCamH();
      };

      window.__dfAwaitTrackedModel = async (icao, ms) => {
        const deadline = Date.now() + ms;
        while (Date.now() < deadline && window.__dfCountModels(icao).rendering === 0) {
          await window.__dfSettle(500);
        }
        return window.__dfCountModels(icao);
      };

      const seen = performance.getEntriesByType('resource')
        .map((e) => e.name)
        .filter((n) => /\/src\/data\/groundFloor\.js(\?|$)/.test(n));
      window.__dfCandidates = [...new Set([...seen.reverse(), '/src/data/groundFloor.js'])];
      return { candidates: window.__dfCandidates.length };
    });
    record('display-floor: groundFloor module URL candidates found', dfSetup.candidates > 0,
      JSON.stringify(dfSetup));

    const dfIdentity = await evalPage(async (lat, lon, seedM) => {
      const v = window.__godsEyeView.viewer;
      const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
      const tried = [];
      for (let i = 0; i < window.__dfCandidates.length; i++) {
        const url = window.__dfCandidates[i];
        let gf;
        try { gf = await import(/* @vite-ignore */ url); } catch { tried.push({ url, h: null }); continue; }
        if (typeof gf.reportMeshFloorCell !== 'function') { tried.push({ url, h: null }); continue; }
        gf.setMeshFloorPreferred(true);
        gf._clearMeshFloorCellsForTest();
        gf.reportMeshFloorCell(lat, lon, seedM);

        const icao = `aaa09${i}`;
        window.__SYNTH.flights.push({ icao, callsign: `TAXI9${i}`, lon, lat, alt: 150, vel: 12, track: 90, onGround: true });
        await fl.update(v);
        await window.__dfSettle(400);
        const bb = window.__dfFindBB(icao);
        const h = bb ? window.__dfCarto(bb.position).h : null;
        tried.push({ url, h });
        gf._clearMeshFloorCellsForTest();
        if (Number.isFinite(h) && Math.abs(h - seedM) < 5) {
          window.__dfGf = gf; window.__dfIcao = icao;
          return { picked: { url, h }, tried };
        }
        window.__SYNTH.flights = window.__SYNTH.flights.filter((f) => f.icao !== icao);
      }
      return { picked: null, tried };
    }, DF_LAT, DF_LON, DF_SEED_M);
    const identityOk = !!dfIdentity.picked;
    record('display-floor: harness reached the app\'s own groundFloor module instance',
      identityOk,
      identityOk
        ? `a ${DF_SEED_M} m fix-cell seed put the sprite at ${Number(dfIdentity.picked.h).toFixed(1)} m (${dfIdentity.picked.url})`
        : `no candidate module was the app's: ${JSON.stringify(dfIdentity.tried)}`);

    if (!identityOk) {
      skip('display-floor: drift clamp (harness could not seed the shared floor cache)',
        'the identity probe above failed — assertions would be meaningless');
    } else {
      const dfDrift = await evalPage(async (lat, lon) => {
        const v = window.__godsEyeView.viewer;
        const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
        const gf = window.__dfGf;
        const icao = window.__dfIcao;
        const cell = (x) => Number(x.toFixed(3));

        gf._clearMeshFloorCellsForTest();

        const airIcao = 'aaa095';
        window.__SYNTH.flights.push({ icao: airIcao, callsign: 'AIR95', lon, lat, alt: 150, vel: 12, track: 90 });
        await new Promise((r) => setTimeout(r, 1200));
        await fl.update(v);
        await window.__dfSettle(400);

        const bb = window.__dfFindBB(icao);
        if (!bb) return { error: `${icao} billboard missing` };
        const d0 = window.__dfCarto(bb.position);
        const driftedCells = cell(d0.lat) !== cell(lat) || cell(d0.lon) !== cell(lon);
        const driftM = Math.hypot((d0.lat - lat) * 111320,
          (d0.lon - lon) * 111320 * Math.cos(lat * Math.PI / 180));

        const seeded = d0.h + 30;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            gf.reportMeshFloorCell(cell(d0.lat) + dy * 0.001, cell(d0.lon) + dx * 0.001, seeded);
          }
        }

        const clampDeadline = Date.now() + 5000;
        let bb2 = null;
        let d1 = null;
        do {
          await window.__dfSettle(250);
          bb2 = window.__dfFindBB(icao);
          d1 = bb2 ? window.__dfCarto(bb2.position) : null;
        } while (Date.now() < clampDeadline && (!d1 || d1.h < seeded + 1));
        const air = window.__dfFindBB(airIcao);
        const a1 = air ? window.__dfCarto(air.position) : null;
        return {
          driftedCells, driftM, seeded,
          beforeH: d0.h,
          afterH: d1 ? d1.h : null,
          floorUnderSprite: d1 ? gf.cachedGroundFloor(d1.lat, d1.lon) : null,
          fixCellMesh: gf.cachedMeshFloor(lat, lon),
          fixCellFloor: gf.cachedGroundFloor(lat, lon),
          airborneH: a1 ? a1.h : null,
          airborneFound: !!air,
        };
      }, DF_LAT, DF_LON);

      record('display-floor: the displayed position really has drifted off the fix cell',
        dfDrift.driftedCells === true,
        dfDrift.error || `displayed ${Number(dfDrift.driftM).toFixed(0)} m from the fix (render delay × taxi speed)`);

      const clampOk = Number.isFinite(dfDrift.afterH) && Number.isFinite(dfDrift.floorUnderSprite)
        && dfDrift.afterH >= dfDrift.floorUnderSprite + DISPLAY_FLOOR_LIFT_M - 0.5;
      record('display-floor: a grounded sprite never renders below the cell it drifted onto',
        clampOk,
        dfDrift.error || `${Number(dfDrift.beforeH).toFixed(1)} m → ${Number(dfDrift.afterH).toFixed(1)} m against a ${Number(dfDrift.floorUnderSprite).toFixed(1)} m floor (needs >= floor + ${DISPLAY_FLOOR_LIFT_M} m)`);

      const fixCellCold = dfDrift.fixCellMesh == null
        && (dfDrift.fixCellFloor == null || dfDrift.fixCellFloor < dfDrift.seeded - 10);
      record('display-floor: the lift came from the display path (fix cell still cold)',
        fixCellCold,
        `fix cell mesh=${dfDrift.fixCellMesh} floor=${dfDrift.fixCellFloor} vs seeded ${Number(dfDrift.seeded).toFixed(1)} m`);

      record('display-floor: an AIRBORNE contact over the same cells is not lifted',
        dfDrift.airborneFound === true && Number.isFinite(dfDrift.airborneH)
          && dfDrift.airborneH < dfDrift.seeded - 10,
        `airborne renders at ${Number(dfDrift.airborneH).toFixed(1)} m (seeded floor ${Number(dfDrift.seeded).toFixed(1)} m)`);

      const dfCorridor = await evalPage(async (lat, lon) => {
        const v = window.__godsEyeView.viewer;
        const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
        const gf = window.__dfGf;
        const cell = (x) => Number(x.toFixed(3));
        gf._clearMeshFloorCellsForTest();
        const key = (c) => `${c.lat},${c.lon}`;

        const controlCell = { lat: cell(lat + 0.02), lon: cell(lon) };

        const aheadCell = {
          lat: cell(lat),
          lon: cell(lon + 250 / (111320 * Math.cos(lat * Math.PI / 180))),
        };

        const coldBefore = new Map();
        for (let dy = -3; dy <= 3; dy++) {
          for (let dx = -8; dx <= 8; dx++) {
            const c = { lat: cell(lat + dy * 0.001), lon: cell(lon + dx * 0.001) };
            coldBefore.set(key(c), gf.cachedGroundFloor(c.lat, c.lon));
          }
        }
        const startCold = {
          control: gf.cachedGroundFloor(controlCell.lat, controlCell.lon),
        };

        window.__SYNTH.flights.push({ icao: 'aaa097', callsign: 'COAST97', lon, lat, alt: 0, vel: 12, track: 90, onGround: true });
        await fl.update(v);
        await window.__dfSettle(600);

        await new Promise((r) => setTimeout(r, 1200));
        await fl.update(v);
        await window.__dfSettle(600);
        const bb0 = window.__dfFindBB('aaa097');
        if (!bb0) return { error: 'aaa097 billboard missing' };
        const d0 = window.__dfCarto(bb0.position);
        const displayCell = { lat: cell(d0.lat), lon: cell(d0.lon) };
        const fixCell = { lat: cell(lat), lon: cell(lon) };
        startCold.display = coldBefore.has(key(displayCell))
          ? coldBefore.get(key(displayCell))
          : 'out-of-snapshot';

        for (let i = 0; i < 3; i++) {
          await new Promise((r) => setTimeout(r, 1400));
          await fl.update(v);
          await window.__dfSettle(600);
        }
        const bb1 = window.__dfFindBB('aaa097');
        const d1 = bb1 ? window.__dfCarto(bb1.position) : null;
        return {
          startCold,
          displayCell,
          fixCell,
          sameCellAsFix: displayCell.lat === fixCell.lat && displayCell.lon === fixCell.lon,
          displayFloor: gf.cachedGroundFloor(displayCell.lat, displayCell.lon),
          controlFloor: gf.cachedGroundFloor(controlCell.lat, controlCell.lon),
          aheadCell,
          aheadFloor: gf.cachedGroundFloor(aheadCell.lat, aheadCell.lon),
          spriteH: d1 ? d1.h : null,
          spriteFloor: d1 ? gf.cachedGroundFloor(d1.lat, d1.lon) : null,
          beforeH: d0.h,
        };
      }, 30.3000, -97.8000);

      record('display-floor/corridor: the display cell is not the fix cell, and started cold',
        dfCorridor.sameCellAsFix === false && dfCorridor.startCold?.display == null,
        dfCorridor.error
          || `display ${JSON.stringify(dfCorridor.displayCell)} vs fix ${JSON.stringify(dfCorridor.fixCell)}, started at ${dfCorridor.startCold?.display} — the fix-cell collection cannot reach the display cell`);

      record('display-floor/corridor: polling warms the ground the contact is DISPLAYED over',
        Number.isFinite(dfCorridor.displayFloor),
        dfCorridor.error
          || `display-cell floor = ${dfCorridor.displayFloor} (nothing was pre-seeded — only corridor collection can produce this)`);

      const distinctAheadCell = dfCorridor.aheadCell?.lat !== dfCorridor.fixCell?.lat
        || dfCorridor.aheadCell?.lon !== dfCorridor.fixCell?.lon;
      record('display-floor/corridor: the corridor reaches PAST the fix, along the direction of travel',
        distinctAheadCell && Number.isFinite(dfCorridor.aheadFloor),
        dfCorridor.error
          || `cell ~250 m beyond the fix (${JSON.stringify(dfCorridor.aheadCell)}, distinct from fix ${JSON.stringify(dfCorridor.fixCell)}: ${distinctAheadCell}) floor = ${dfCorridor.aheadFloor} — a fix-aimed corridor never offers it`);

      record('display-floor/corridor: an off-path control cell stays cold (not ambient warming)',
        dfCorridor.controlFloor == null,
        `control cell floor = ${dfCorridor.controlFloor}`);

      record('display-floor/corridor: the sprite rides the corridor-warmed floor',
        Number.isFinite(dfCorridor.spriteH) && Number.isFinite(dfCorridor.spriteFloor)
          && dfCorridor.spriteH >= dfCorridor.spriteFloor + DISPLAY_FLOOR_LIFT_M - 0.5,
        dfCorridor.error
          || `${Number(dfCorridor.beforeH).toFixed(1)} m → ${Number(dfCorridor.spriteH).toFixed(1)} m on a ${Number(dfCorridor.spriteFloor).toFixed(1)} m floor`);

      const dfTracked = await evalPage(async () => {
        const v = window.__godsEyeView.viewer;
        const Cesium = await import('/node_modules/cesium/Build/Cesium/index.js');
        const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
        const gf = window.__dfGf;
        const cell = (x) => Number(x.toFixed(3));
        const bbBefore = window.__dfFindBB('aaa097');
        if (!bbBefore) return { error: 'aaa097 billboard missing' };
        const d0 = window.__dfCarto(bbBefore.position);

        const seeded = d0.h + 40;
        for (let dy = -1; dy <= 1; dy++) {
          for (let dx = -1; dx <= 1; dx++) {
            gf.reportMeshFloorCell(cell(d0.lat) + dy * 0.001, cell(d0.lon) + dx * 0.001, seeded);
          }
        }
        const fleetClampDeadline = Date.now() + 5000;
        let bbLifted = null;
        let fleetH = null;
        do {
          await window.__dfSettle(250);
          bbLifted = window.__dfFindBB('aaa097');
          fleetH = bbLifted ? window.__dfCarto(bbLifted.position).h : null;
        } while (Date.now() < fleetClampDeadline
          && (!Number.isFinite(fleetH) || fleetH < seeded + 1));
        if (!fl.trackById('aaa097')) return { error: 'trackById(aaa097) failed' };
        await window.__dfSettle(1500);

        const readTracked = () => {
          const pos = v.trackedEntity?.position?.getValue(Cesium.JulianDate.now());
          if (!pos) return null;
          const c = window.__dfCarto(pos);
          const info = fl.getTrackedInfo();
          const subject = fl.getTrackedSubject();
          return {
            h: c.h,
            floor: gf.cachedGroundFloor(c.lat, c.lon),
            reportedAltM: info?.altitudeM,
            subjectH: subject?.position ? window.__dfCarto(subject.position).h : null,
            camH: window.__dfCamH(),

            models: window.__dfCountModels('aaa097'),
          };
        };

        await window.__dfSettle(2500);
        const coldModels = window.__dfCountModels('aaa097');

        const coldTracked = readTracked();
        const coldModelH = window.__dfModelHeight('aaa097');

        window.__dfSkinM = seeded;
        let handOffSkin = false;
        try {
        const modelsIn = await window.__dfAwaitTrackedModel('aaa097', 20000);
        const warmModelH = window.__dfModelHeight('aaa097');

        const anyModelsIn = window.__dfCountModels();
        await window.__dfSettle(600);
        const zoomedIn = readTracked();
        if (!zoomedIn) return { error: 'tracked entity has no position (zoomed in)' };

        const achievedOut = await window.__dfZoomAbove(window.__dfRegime.exit + 5000);
        await window.__dfSettle(1500);
        const zoomedOut = readTracked();
        if (!zoomedOut) return { error: 'tracked entity has no position (zoomed out)' };

        const out = {
          rawH: d0.h,
          seeded,
          fleetH,
          enter: window.__dfRegime.enter,
          exit: window.__dfRegime.exit,
          modelsRenderingIn: modelsIn.rendering,
          anyModelsRenderingIn: anyModelsIn.rendering,
          achievedOut,
          coldModelsRendering: coldModels.rendering,
          coldModelsShown: coldModels.shown,
          coldModelH,
          coldEntityH: coldTracked ? coldTracked.h : null,
          coldFloor: coldTracked ? coldTracked.floor : null,
          warmModelH,
          zoomedIn,
          zoomedOut,
        };
        fl.stopTracking();
        await window.__dfSettle(400);
        handOffSkin = true;
        return out;
        } finally {
          if (!handOffSkin) window.__dfSkinM = null;
        }
      });

      record('display-floor: the fleet billboard lifts onto the planted floor (control for the tracked check)',
        !dfTracked.error && Number.isFinite(dfTracked.fleetH)
          && dfTracked.fleetH >= dfTracked.seeded + DISPLAY_FLOOR_LIFT_M - 0.5,
        dfTracked.error
          || `billboard ${Number(dfTracked.rawH).toFixed(1)} m → ${Number(dfTracked.fleetH).toFixed(1)} m (floor ${Number(dfTracked.seeded).toFixed(1)} m)`);

      const dfIn = dfTracked.zoomedIn || {};
      const dfOut = dfTracked.zoomedOut || {};
      const dfOutFloored = Number.isFinite(dfOut.h) && Number.isFinite(dfOut.floor)
        && dfOut.h >= dfOut.floor + DISPLAY_FLOOR_LIFT_M - 0.5;
      const dfInStandsAside = Number.isFinite(dfIn.h) && Number.isFinite(dfIn.floor)
        && dfIn.h < dfIn.floor + DISPLAY_FLOOR_LIFT_M - 0.5;
      const dfInModelOwns = dfIn.models?.rendering > 0;
      const dfOutBillboardOwns = dfOut.models?.rendering === 0;
      const dfRegimeName = 'display-floor/regime: the TRACKED grounded contact is floored exactly when the billboard is the visual';

      const dfColdFloored = Number.isFinite(dfTracked.coldEntityH)
        && Number.isFinite(dfTracked.coldFloor)
        && dfTracked.coldEntityH >= dfTracked.coldFloor + DISPLAY_FLOOR_LIFT_M - 0.5;
      record('display-floor/gate: with NO resolved ground the grounded model is withheld and the billboard is floored',
        !dfTracked.error && dfTracked.coldModelsRendering === 0
          && dfTracked.coldModelsShown === 0 && dfColdFloored,
        dfTracked.error
          || `cold skin: ${dfTracked.coldModelsRendering} aaa097 model(s) rendering / ${dfTracked.coldModelsShown} shown (placed height ${dfTracked.coldModelH == null ? 'none — never placed' : Number(dfTracked.coldModelH).toFixed(1) + ' m'}), billboard at ${Number(dfTracked.coldEntityH).toFixed(1)} m on a ${Number(dfTracked.coldFloor).toFixed(1)} m floor`);

      const MAX_BELLY_M = 12;
      const dfWarmOnFloor = Number.isFinite(dfTracked.warmModelH)
        && dfTracked.warmModelH >= dfTracked.seeded
        && dfTracked.warmModelH <= dfTracked.seeded + MAX_BELLY_M;
      record('display-floor/placement: a resolved grounded model stands ON the floor, not under it and not hidden',
        !dfTracked.error && dfTracked.modelsRenderingIn > 0 && dfWarmOnFloor,
        dfTracked.error
          || `warm skin: ${dfTracked.modelsRenderingIn} aaa097 model(s) rendering at ${Number(dfTracked.warmModelH).toFixed(1)} m on a ${Number(dfTracked.seeded).toFixed(1)} m floor (belly headroom ${MAX_BELLY_M} m; raw feed altitude was ${Number(dfTracked.rawH).toFixed(1)} m)`);

      if (!dfTracked.error && !dfTracked.modelsRenderingIn && !dfTracked.anyModelsRenderingIn) {
        skip(dfRegimeName,
          'no tracked model rendered in this browser — the zoomed-in half has no model to own the visual');
      } else {
        record(dfRegimeName,
          !dfTracked.error
            && dfInModelOwns && dfInStandsAside
            && dfOutBillboardOwns && dfOutFloored
            && Number.isFinite(dfIn.camH) && dfIn.camH < dfTracked.enter
            && Number.isFinite(dfOut.camH) && dfOut.camH > dfTracked.exit,
          dfTracked.error
            || `IN @ ${(dfIn.camH / 1000).toFixed(0)} km (< ${(dfTracked.enter / 1000).toFixed(0)} km enter): ${dfIn.models?.rendering} aaa097 model(s) rendering, entity left at ${Number(dfIn.h).toFixed(1)} m under a ${Number(dfIn.floor).toFixed(1)} m floor (groundSnap owns it); `
              + `OUT @ ${(dfOut.camH / 1000).toFixed(0)} km (> ${(dfTracked.exit / 1000).toFixed(1)} km exit): ${dfOut.models?.rendering} aaa097 model(s) rendering, billboard owns it again, ${Number(dfIn.h).toFixed(1)} m → ${Number(dfOut.h).toFixed(1)} m on a ${Number(dfOut.floor).toFixed(1)} m floor`);
      }

      record('display-floor/regime: data APIs report sensor truth in BOTH regimes, floored or not',
        !dfTracked.error
          && Number.isFinite(dfIn.reportedAltM) && Math.abs(dfIn.reportedAltM) < 1
          && Number.isFinite(dfOut.reportedAltM) && Math.abs(dfOut.reportedAltM) < 1
          && Math.abs(dfOut.reportedAltM - dfOut.h) > 100,
        dfTracked.error
          || `getTrackedInfo().altitudeM = ${dfIn.reportedAltM} zoomed in / ${dfOut.reportedAltM} zoomed out (feed baro), while the floored visual reads ${Number(dfOut.h).toFixed(1)} m — the split is deliberate`);

      const dfRetained = await evalPage(async () => {
        const v = window.__godsEyeView.viewer;
        const Cesium = await import('/node_modules/cesium/Build/Cesium/index.js');
        const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
        const gf = window.__dfGf;
        const cell = (x) => Number(x.toFixed(3));

        try {

        fl.setParams({ models3d: false });
        const toggleOff = fl.getParams().models3d === false;
        if (!fl.trackById('aaa097')) return { error: 'trackById(aaa097) failed' };
        await window.__dfSettle(600);

        const belowH = await window.__dfZoomBelow(window.__dfRegime.enter - 20000);
        const withModel = await window.__dfAwaitTrackedModel('aaa097', 20000);

        if (!withModel.rendering && !window.__dfCountModels().rendering) {
          fl.stopTracking();
          return { skipped: 'no tracked model rendered in this browser' };
        }

        const entWith = v.trackedEntity?.position?.getValue(Cesium.JulianDate.now());
        const withModelH = entWith ? window.__dfCarto(entWith).h : null;

        window.__dfSkinM = null;

        const aboveH = await window.__dfZoomAbove(window.__dfRegime.exit + 5000);
        await window.__dfSettle(1500);

        const afterOut = window.__dfCountModels('aaa097');
        const ent = v.trackedEntity?.position?.getValue(Cesium.JulianDate.now());
        const c = ent ? window.__dfCarto(ent) : null;

        gf._clearMeshFloorCellsForTest();
        const seeded = (c ? c.h : 0) + 35;
        if (c) {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              gf.reportMeshFloorCell(cell(c.lat) + dy * 0.001, cell(c.lon) + dx * 0.001, seeded);
            }
          }
        }

        v.scene.requestRender();
        await window.__dfSettle(900);
        const ent2 = v.trackedEntity?.position?.getValue(Cesium.JulianDate.now());
        const c2 = ent2 ? window.__dfCarto(ent2) : null;
        const out = {
          toggleOff,
          enter: window.__dfRegime.enter,
          exit: window.__dfRegime.exit,
          belowH,
          aboveH,
          modelsRenderingBelow: withModel.rendering,
          withModelH,
          hiddenModelsAbove: afterOut.hidden,
          shownModelsAbove: afterOut.shown,
          beforeSeedH: c ? c.h : null,
          seeded,
          afterSeedH: c2 ? c2.h : null,
        };

        await window.__dfZoomBelow(belowH + 500);
        fl.stopTracking();
        await window.__dfSettle(300);
        return out;
        } finally {
          window.__dfSkinM = null;
        }
      });

      if (dfRetained.skipped) {
        skip('display-floor: retained-but-hidden tracked model still floors the billboard',
          dfRetained.skipped);
      } else {
        record('display-floor/T7: while the tracked MODEL is the visual, the clamp stands aside',
          !dfRetained.error && dfRetained.modelsRenderingBelow > 0,
          dfRetained.error
            || `${dfRetained.modelsRenderingBelow} aaa097 model(s) rendering at ${(dfRetained.belowH / 1000).toFixed(0)} km with the 3D toggle OFF; entity at ${Number(dfRetained.withModelH).toFixed(1)} m (ground-snap owns it)`);

        record('display-floor/regime: the 3D toggle governs the FLEET only — the tracked model follows the zoom',
          !dfRetained.error && dfRetained.toggleOff === true
            && dfRetained.modelsRenderingBelow > 0
            && dfRetained.belowH < dfRetained.enter
            && dfRetained.shownModelsAbove === 0
            && dfRetained.hiddenModelsAbove > 0
            && dfRetained.aboveH > dfRetained.exit,
          dfRetained.error
            || `toggle OFF throughout: at ${(dfRetained.belowH / 1000).toFixed(0)} km (< ${(dfRetained.enter / 1000).toFixed(0)} km enter) ${dfRetained.modelsRenderingBelow} aaa097 model(s) rendering; at ${(dfRetained.aboveH / 1000).toFixed(0)} km (> ${(dfRetained.exit / 1000).toFixed(1)} km exit) ${dfRetained.shownModelsAbove} shown / ${dfRetained.hiddenModelsAbove} retained-hidden`);

        record('display-floor: a retained-but-hidden tracked model does NOT suppress the floor',
          Number.isFinite(dfRetained.afterSeedH)
            && dfRetained.afterSeedH >= dfRetained.seeded + DISPLAY_FLOOR_LIFT_M - 0.5,
          `${Number(dfRetained.beforeSeedH).toFixed(1)} m → ${Number(dfRetained.afterSeedH).toFixed(1)} m on a ${Number(dfRetained.seeded).toFixed(1)} m floor (${dfRetained.hiddenModelsAbove} model object(s) still retained, hidden by the zoom regime)`);
      }

      const dfLoading = await evalPage(async () => {
        const v = window.__godsEyeView.viewer;
        const Cesium = await import('/node_modules/cesium/Build/Cesium/index.js');
        const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
        const gf = window.__dfGf;
        const cell = (x) => Number(x.toFixed(3));
        const floorAround = (c, seeded) => {
          for (let dy = -1; dy <= 1; dy++) {
            for (let dx = -1; dx <= 1; dx++) {
              gf.reportMeshFloorCell(cell(c.lat) + dy * 0.001, cell(c.lon) + dx * 0.001, seeded);
            }
          }
        };
        const out = {};

        const findFleetModel = (id) => {
          let found = null;
          const walk = (coll) => {
            const len = coll.length;
            for (let i = 0; i < len; i++) {
              let p; try { p = coll.get(i); } catch { continue; }
              if (!p) continue;
              if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }
              if (p.activeAnimations !== undefined && p.minimumPixelSize !== undefined && p.id === id) found = p;
            }
          };
          walk(v.scene.primitives);
          return found;
        };
        fl.setParams({ models3d: true });
        const fleetDeadline = Date.now() + 20000;
        let fleetModel = null;
        while (Date.now() < fleetDeadline && !(fleetModel = findFleetModel('aaa097'))) {
          await window.__dfSettle(500);
        }
        if (!fleetModel) {
          fl.setParams({ models3d: false });
          return { skipped: 'no fleet model for aaa097 in this browser' };
        }

        Object.defineProperty(fleetModel, 'ready', { get: () => false, set: () => {}, configurable: true });
        Object.defineProperty(fleetModel, 'show', { get: () => true, set: () => {}, configurable: true });
        const bb = window.__dfFindBB('aaa097');
        if (!bb) return { error: 'aaa097 billboard missing' };
        bb.show = true;
        const d0 = window.__dfCarto(bb.position);
        gf._clearMeshFloorCellsForTest();

        fl._clearDisplayFloorStateForTest();
        const seededFleet = d0.h + 45;
        floorAround(d0, seededFleet);

        v.scene.requestRender();
        await window.__dfSettle(900);
        const bbAfter = window.__dfFindBB('aaa097');
        out.fleetModelReady = fleetModel.ready;
        out.fleetModelShow = fleetModel.show;
        out.fleetBillboardVisible = !!bbAfter?.show;
        out.fleetSeeded = seededFleet;
        out.fleetH = bbAfter ? window.__dfCarto(bbAfter.position).h : null;
        delete fleetModel.ready;
        delete fleetModel.show;
        fl.setParams({ models3d: false });
        await window.__dfSettle(400);

        if (!fl.trackById('aaa097')) return { ...out, error: 'trackById(aaa097) failed' };
        await window.__dfSettle(500);
        const entBefore = v.trackedEntity?.position?.getValue(Cesium.JulianDate.now());
        const cBefore = entBefore ? window.__dfCarto(entBefore) : null;
        gf._clearMeshFloorCellsForTest();
        fl._clearDisplayFloorStateForTest();
        const seededTracked = (cBefore ? cBefore.h : 0) + 45;
        if (cBefore) floorAround(cBefore, seededTracked);

        fl.setParams({ models3d: false });
        await window.__dfSettle(400);
        fl.stopTracking();
        await window.__dfSettle(300);
        fl.trackById('aaa097');
        fl.setParams({ models3d: true });
        v.scene.requestRender();
        await new Promise((r) => setTimeout(r, 120));

        out.renderingModelsDuringLoad = window.__dfCountModels('aaa097').rendering;
        const entLoad = v.trackedEntity?.position?.getValue(Cesium.JulianDate.now());
        out.trackedSeeded = seededTracked;
        out.trackedLoadH = entLoad ? window.__dfCarto(entLoad).h : null;
        fl.setParams({ models3d: false });
        fl.stopTracking();
        await window.__dfSettle(300);
        return out;
      });

      if (dfLoading.skipped) {
        skip('display-floor/loading: fleet model loading window', dfLoading.skipped);
      } else {
        record('display-floor/loading: a fleet model that is shown-but-not-ready does not own the visual',
          !dfLoading.error && dfLoading.fleetModelShow === true && dfLoading.fleetModelReady === false
            && dfLoading.fleetBillboardVisible === true
            && Number.isFinite(dfLoading.fleetH)
            && dfLoading.fleetH >= dfLoading.fleetSeeded + DISPLAY_FLOOR_LIFT_M - 0.5,
          dfLoading.error
            || `model show=${dfLoading.fleetModelShow} ready=${dfLoading.fleetModelReady}, billboard visible=${dfLoading.fleetBillboardVisible} at ${Number(dfLoading.fleetH).toFixed(1)} m on a ${Number(dfLoading.fleetSeeded).toFixed(1)} m floor`);
      }

      record('display-floor/loading: tracked regime active with no rendering model stays floored',
        !dfLoading.error && dfLoading.renderingModelsDuringLoad === 0
          && Number.isFinite(dfLoading.trackedLoadH)
          && dfLoading.trackedLoadH >= dfLoading.trackedSeeded + DISPLAY_FLOOR_LIFT_M - 0.5,
        dfLoading.error
          || `rendering models during load=${dfLoading.renderingModelsDuringLoad}, entity at ${Number(dfLoading.trackedLoadH).toFixed(1)} m on a ${Number(dfLoading.trackedSeeded).toFixed(1)} m floor`);

      const dfHold = await evalPage(async () => {
        const Cesium = await import('/node_modules/cesium/Build/Cesium/index.js');
        const v = window.__godsEyeView.viewer;
        const fl = window.__godsEyeView.dataManager.layers.get('flights').module;

        let ns = null;
        const urls = [...new Set([
          ...performance.getEntriesByType('resource').map((e) => e.name)
            .filter((n) => /\/src\/data\/flights\.js(\?|$)/.test(n)).reverse(),
          '/src/data/flights.js',
        ])];
        for (const url of urls) {
          let mod; try { mod = await import(/* @vite-ignore */ url); } catch { continue; }
          if (mod?.default === fl && typeof mod._driveFleetModelHandoffForTest === 'function') {
            ns = mod;
            break;
          }
        }
        if (!ns) return { skipped: `the app's own flights module was not reachable (tried ${urls.length})` };

        const holdIcao = 'aaa098';
        const sourceBb = window.__dfFindBB('aaa097');
        if (!sourceBb) return { error: 'aaa097 source billboard missing' };
        const source = window.__dfCarto(sourceBb.position);
        window.__SYNTH.flights = window.__SYNTH.flights.filter((f) => f.icao !== holdIcao);
        window.__SYNTH.flights.push({
          icao: holdIcao,
          callsign: 'HOLD98',
          lon: source.lon,
          lat: source.lat,
          alt: 0,
          vel: 0,
          track: 90,
          onGround: true,
        });
        fl.setParams({ models3d: false });
        await fl.update(v);
        await window.__dfSettle(600);
        const bb = window.__dfFindBB(holdIcao);
        if (!bb) return { error: `${holdIcao} billboard missing` };
        const base = window.__dfCarto(bb.position);
        const basePos = Cesium.Cartesian3.fromDegrees(base.lon, base.lat, base.h);

        const skin = base.h + 60;

        const baseSampleCount = () => window.__dfSkinSamples.filter((sample) => {
          const dLat = sample.lat - base.lat;
          const dLon = (sample.lon - base.lon) * Math.cos(base.lat * Math.PI / 180);
          return Math.hypot(dLat, dLon) <= 0.0002;
        }).length;
        const baseSamplesBefore = baseSampleCount();
        window.__dfSkinM = skin;
        fl.setParams({ models3d: true });
        const up = await window.__dfAwaitTrackedModel(holdIcao, 20000);
        if (!up.rendering) {
          window.__dfSkinM = null;
          fl.setParams({ models3d: false });
          return { skipped: `no fleet model rendered for ${holdIcao} in this browser` };
        }
        const freshOwns = ns._driveFleetModelHandoffForTest({
          icao24: holdIcao, position: basePos, course: 90,
        });
        const baseSampleHits = baseSampleCount() - baseSamplesBefore;
        const freshH = window.__dfModelHeight(holdIcao);

        window.__dfSkinM = null;
        const taxiPos = Cesium.Cartesian3.fromDegrees(base.lon + 0.001, base.lat, base.h);

        const gfns = window.__dfGf;
        const baseCarto = window.__dfCarto(basePos);
        const taxiCarto = window.__dfCarto(taxiPos);
        const baseMeshM = gfns?.cachedMeshFloor?.(baseCarto.lat, baseCarto.lon) ?? null;
        const taxiMeshM = gfns?.cachedMeshFloor?.(taxiCarto.lat, taxiCarto.lon) ?? null;
        const heldOwns = ns._driveFleetModelHandoffForTest({ icao24: holdIcao, position: taxiPos, course: 90 });
        const heldH = window.__dfModelHeight(holdIcao);
        const heldBb = !!window.__dfFindBB(holdIcao)?.show;

        const farPos = Cesium.Cartesian3.fromDegrees(base.lon + 0.004, base.lat, base.h);
        const releasedOwns = ns._driveFleetModelHandoffForTest({ icao24: holdIcao, position: farPos, course: 90 });
        const releasedBb = !!window.__dfFindBB(holdIcao)?.show;

        fl.setParams({ models3d: false });
        await window.__dfSettle(300);
        return {
          freshOwns,
          freshH,
          baseSampleHits,
          heldOwns,
          heldH,
          heldBb,
          baseMeshM,
          taxiMeshM,
          releasedOwns,
          releasedBb,
          taxiM: Cesium.Cartesian3.distance(
            Cesium.Ellipsoid.WGS84.scaleToGeodeticSurface(basePos, new Cesium.Cartesian3()),
            Cesium.Ellipsoid.WGS84.scaleToGeodeticSurface(taxiPos, new Cesium.Cartesian3()),
          ),
          farM: Cesium.Cartesian3.distance(
            Cesium.Ellipsoid.WGS84.scaleToGeodeticSurface(basePos, new Cesium.Cartesian3()),
            Cesium.Ellipsoid.WGS84.scaleToGeodeticSurface(farPos, new Cesium.Cartesian3()),
          ),
        };
      });

      if (dfHold.skipped) {
        skip('display-floor/hold: a taxi-invalidated ground snap holds the model through the resample backoff',
          dfHold.skipped);
      } else {

        record('display-floor/hold: the taxi really does invalidate, and the far step really does exceed the bound',
          !dfHold.error && dfHold.taxiM > 50 && dfHold.taxiM < 250 && dfHold.farM > 250,
          dfHold.error || `taxi ${Number(dfHold.taxiM).toFixed(1)} m (> 50 m invalidate, < 250 m bound), far step ${Number(dfHold.farM).toFixed(1)} m (> 250 m bound)`);

        record('display-floor/hold: a taxi-invalidated ground snap holds the model through the resample backoff',
          !dfHold.error && dfHold.baseSampleHits > 0
            && dfHold.freshOwns === true && dfHold.heldOwns === true
            && dfHold.heldBb === false
            && Number.isFinite(dfHold.heldH) && Number.isFinite(dfHold.freshH)
            && Math.abs(dfHold.heldH - dfHold.freshH) < 0.5,
          dfHold.error || `fresh owns=${dfHold.freshOwns} after ${dfHold.baseSampleHits} positive base sample(s), on a MEASURED floor at ${Number(dfHold.freshH).toFixed(1)} m; tiles gone + ${Number(dfHold.taxiM).toFixed(1)} m taxi → owns=${dfHold.heldOwns} at ${Number(dfHold.heldH).toFixed(1)} m, billboard shown=${dfHold.heldBb} (want owns=true, bb=false: no 3D→2D pop). Independent mesh floor: base=${dfHold.baseMeshM == null ? 'cold' : Number(dfHold.baseMeshM).toFixed(1)} m, taxi=${dfHold.taxiMeshM == null ? 'cold' : Number(dfHold.taxiMeshM).toFixed(1)} m`);

        record('display-floor/hold: past the drift bound the hold is released and the model is withheld',
          !dfHold.error && dfHold.releasedOwns === false && dfHold.releasedBb === true,
          dfHold.error || `${Number(dfHold.farM).toFixed(1)} m from the sample: model owns=${dfHold.releasedOwns}, billboard back at shown=${dfHold.releasedBb}`);
      }

    }

    await evalPage(async () => {
      const gev = window.__godsEyeView;
      const v = gev.viewer;
      const fl = gev.dataManager.layers.get('flights').module;
      window.__SYNTH.flights = window.__SYNTH.flights.filter((f) => !/^aaa09/.test(f.icao));
      fl.stopTracking();
      window.__dfGf?._clearMeshFloorCellsForTest();
      delete v.scene.sampleHeight;
      if (gev.tileset) {
        const prior = window.__dfPriorTilesLoadedDescriptor;
        if (prior) Object.defineProperty(gev.tileset, 'tilesLoaded', prior);
        else delete gev.tileset.tilesLoaded;
      }
      delete window.__dfPriorTilesLoadedDescriptor;
      delete window.__dfSkinSamples;
      delete window.__dfSkinM;
      await fl.update(v);
    });

    record('no console errors across the FULL run (late groups included)', consoleErrors.length === 0,
      consoleErrors.length
        ? `${consoleErrors.length}: ${consoleErrors.slice(-3).join(' | ')}`
        : 'clean');
    record('no HTTP 5xx responses across the FULL run', failedResponses.length === 0,
      failedResponses.length
        ? `${failedResponses.length}: ${failedResponses.slice(-3).join(' | ')}`
        : 'clean');

    finishAndExit();
  } finally {
    if (!KEEP_OPEN) {
      await browser.close();
    } else {
      console.log('\n--keep-open set; leaving browser running. Ctrl-C to exit.');
    }
  }

  function finishAndExit() {
    const failed = results.filter((r) => r.ok === false);
    const passed = results.filter((r) => r.ok === true);
    const skipped = results.filter((r) => r.ok === null);
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`  RESULT: ${passed.length} passed, ${failed.length} failed, ${skipped.length} skipped`);
    console.log(`${'─'.repeat(60)}\n`);
    process.exitCode = failed.length > 0 ? 1 : 0;
  }
}

async function sampleFrames(page, count, sampleFn, ...args) {
  const { values, timedOut } = await page.evaluate(async (fnStr, n, extra) => {
    const fn = new Function('return (' + fnStr + ')')();
    const v = window.__godsEyeView.viewer;
    const out = [];
    let timedOut = false;
    await new Promise((resolve) => {
      let i = 0;
      let settled = false;
      const finish = () => {
        if (settled) return;
        settled = true;
        clearTimeout(timer);
        remove();
        resolve();
      };
      const remove = v.scene.postRender.addEventListener(() => {
        try { out.push(fn(...extra)); } catch (e) { out.push(null); }
        if (++i >= n) {
          finish();
          return;
        }

        v.scene.requestRender();
      });
      const timer = setTimeout(() => {
        timedOut = true;
        finish();
      }, Math.max(15000, n * 1500));
      v.scene.requestRender();
    });
    return { values: out, timedOut };
  }, sampleFn.toString(), count, args);
  return { values, timedOut };
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

function haversineMeters(lat1, lon1, lat2, lon2) {
  const R = 6371000;
  const toRad = (d) => (d * Math.PI) / 180;
  const dLat = toRad(lat2 - lat1);
  const dLon = toRad(lon2 - lon1);
  const a = Math.sin(dLat / 2) ** 2
    + Math.cos(toRad(lat1)) * Math.cos(toRad(lat2)) * Math.sin(dLon / 2) ** 2;
  return 2 * R * Math.asin(Math.sqrt(a));
}

function waitFor(pred, timeoutMs) {
  return new Promise((resolve, reject) => {
    const start = Date.now();
    const tick = () => {
      if (pred()) return resolve();
      if (Date.now() - start > timeoutMs) return reject(new Error('waitFor timeout'));
      setTimeout(tick, 100);
    };
    tick();
  });
}

main().catch((err) => {
  console.error('\n\x1b[31mHarness error:\x1b[0m', err && err.stack ? err.stack : err);
  process.exit(2);
});
