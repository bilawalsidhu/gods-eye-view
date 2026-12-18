#!/usr/bin/env node

import puppeteer from 'puppeteer';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
const REPO_ROOT = path.resolve(__dirname, '..');

const argv = process.argv.slice(2);
const getOpt = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const getFlag = (name) => argv.includes(name);

const APP_URL = getOpt('--url', 'http://localhost:4300');

function withDetectDebug(url) {
  const parsed = new URL(url);
  parsed.searchParams.set('detectDebug', '1');
  return parsed.toString();
}
const HEADFUL = getFlag('--headful');
const ARTIFACT_DIR = getOpt('--artifact-dir', null);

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
    } catch {              }
  }
  return null;
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const tag = ok === null ? '\x1b[33mINCONCLUSIVE\x1b[0m' : ok ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m';
  console.log(`  [${tag}] ${name}${detail ? `  — ${detail}` : ''}`);
}

const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

async function readLayerControl(page, layerId, expectedLabel) {
  await page.waitForFunction(
    (id, label) => {
      const button = document.querySelector(`[data-layer-id="${id}"] .data-toggle-btn`);
      return button?.textContent?.trim() === label;
    },
    { timeout: 5000 },
    layerId,
    expectedLabel,
  );
  return page.evaluate((id) => {
    const row = document.querySelector(`[data-layer-id="${id}"]`);
    const button = row?.querySelector('.data-toggle-btn');
    const meta = row?.querySelector('.data-toggle-meta');
    return {
      label: button?.textContent?.trim() || '',
      feedState: button?.dataset?.feedState || '',
      ariaLabel: button?.getAttribute('aria-label') || '',
      meta: meta?.textContent?.trim() || '',
    };
  }, layerId);
}

async function captureLayerControl(page, layerId, filename) {
  if (!ARTIFACT_DIR) return;
  fs.mkdirSync(ARTIFACT_DIR, { recursive: true });
  const dataPanel = await page.$('#data-panel');
  const panelCollapsed = await dataPanel?.evaluate((element) => element.classList.contains('collapsed'));
  if (panelCollapsed) await page.click('#data-panel .panel-collapse-btn');
  const row = await page.$(`[data-layer-id="${layerId}"]`);
  if (!row) throw new Error(`Layer control not found for screenshot: ${layerId}`);
  await row.evaluate((element) => element.scrollIntoView({ block: 'center' }));
  await page.waitForFunction((id) => {
    const element = document.querySelector(`[data-layer-id="${id}"]`);
    const rect = element?.getBoundingClientRect();
    return !!rect && rect.width > 0 && rect.height > 0;
  }, { timeout: 5_000 }, layerId);
  await sleep(100);
  await row.screenshot({ path: path.join(ARTIFACT_DIR, filename) });
}

const GOOD_TLE = [
  'ISS (ZARYA)',
  '1 25544U 98067A   08264.51782528 -.00002182  00000-0 -11606-4 0  2927',
  '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.72125391563537',
  'NOAA 19',
  '1 33591U 09005A   08264.51782528 -.00000045  00000-0  35116-4 0  9999',
  '2 33591  99.1949 123.4567 0013000 200.0000 160.0000 14.12345678123456',
].join('\n');

async function main() {
  console.log('\nSilent-Failure Proof (Batch 10 — H3 + H9)');
  console.log(`  App URL : ${APP_URL}`);
  console.log(`  Mode    : ${HEADFUL ? 'headful' : 'headless'}\n`);

  try {
    const res = await fetch(APP_URL, { method: 'GET' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    console.error(`\x1b[31mDev server not reachable at ${APP_URL} (${e.message}).\x1b[0m`);
    process.exit(2);
  }

  const chromeExecutable = findChromeExecutable();
  const browser = await puppeteer.launch({
    headless: HEADFUL ? false : 'new',
    ...(chromeExecutable ? { executablePath: chromeExecutable } : {}),
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      '--use-gl=angle',
      '--use-angle=swiftshader',
      '--disable-dev-shm-usage',
      '--disable-web-security',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--window-size=1280,800',
    ],
  });

  let exitCode = 0;

  const mode = { celestrak: 'good' };

  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });

    await page.setRequestInterception(true);
    page.on('request', (req) => {
      const url = req.url();

      if (url.includes('/api/ais-live') && !url.includes('/track')) {
        req.respond({
          status: 200,
          contentType: 'application/json',
          body: JSON.stringify({ rows: [], status: 'error', error: 'invalid key' }),
        });
        return;
      }

      if (url.includes('/api/celestrak/')) {
        if (mode.celestrak === 'down'
          || (mode.celestrak === 'partial' && url.includes('/api/celestrak/stations'))) {
          req.respond({ status: 503, contentType: 'text/plain', body: 'upstream unavailable' });
        } else {
          req.respond({ status: 200, contentType: 'text/plain', body: GOOD_TLE });
        }
        return;
      }
      req.continue();
    });

    console.log('Loading app...');
    await page.goto(withDetectDebug(APP_URL), { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(
      () => window.__godsEyeView
        && window.__godsEyeView.viewer
        && window.__godsEyeView.dataManager
        && window.__godsEyeView.styleManager,
      { timeout: 60000 },
    );
    await sleep(1500);

    console.log('\n(0) Universal periodic refresh feedback...');
    const refreshFeedback = await page.evaluate(async () => {
      const dm = window.__godsEyeView.dataManager;
      const ids = ['flights', 'military', 'satellites'];
      const styleManager = window.__godsEyeView.styleManager;
      const outcomes = [];
      const readBanner = () => ({
        hidden: document.getElementById('global-loading-status')?.hidden,
        state: document.getElementById('global-loading-status')?.dataset?.state || '',
        label: document.getElementById('global-loading-label')?.textContent?.trim() || '',
        detail: document.getElementById('global-loading-detail')?.textContent?.trim() || '',
      });

      for (const id of ids) {
        const entry = dm.layers.get(id);
        if (!entry) {
          outcomes.push({ id, missing: true });
          continue;
        }
        const original = {
          enabled: entry.enabled,
          initialized: entry.initialized,
          lifecycleState: entry.lifecycleState,
          update: entry.module.update,
          getStats: entry.module.getStats,
          managerRefreshError: entry.managerRefreshError,
        };
        const baseStats = typeof original.getStats === 'function'
          ? original.getStats.call(entry.module)
          : { count: 0, lastUpdate: null };
        let rejectRefresh;
        try {
          entry.enabled = true;
          entry.initialized = true;
          entry.lifecycleState = 'enabled';
          entry.managerRefreshError = null;
          entry.module.getStats = () => ({
            ...baseStats,
            error: null,
            lastError: null,
            available: true,
            unavailable: false,
            loading: false,
            refreshing: false,
          });
          entry.module.update = () => new Promise((resolve, reject) => {
            rejectRefresh = reject;
          });
          const pendingFailure = dm._runPeriodicUpdate(id, entry);
          styleManager._updateGlobalLoadingFeedback(performance.now());
          await new Promise((resolve) => setTimeout(resolve, 220));
          styleManager._updateGlobalLoadingFeedback(performance.now());
          const working = readBanner();
          rejectRefresh(new Error(`${id} QA refresh failure`));
          await pendingFailure;
          styleManager._updateGlobalLoadingFeedback(performance.now());
          const failed = readBanner();
          const managerError = entry.managerRefreshError;

          entry.module.update = async () => true;
          const pendingRecovery = dm._runPeriodicUpdate(id, entry);
          styleManager._updateGlobalLoadingFeedback(performance.now());
          await pendingRecovery;
          styleManager._updateGlobalLoadingFeedback(performance.now());
          outcomes.push({
            id,
            name: entry.module.name,
            working,
            failed,
            managerError,
            recoveredError: entry.managerRefreshError,
            lifecycleState: entry.lifecycleState,
            enabled: entry.enabled,
          });
        } finally {
          entry.module.update = original.update;
          entry.module.getStats = original.getStats;
          entry.enabled = original.enabled;
          entry.initialized = original.initialized;
          entry.lifecycleState = original.lifecycleState;
          entry.managerRefreshError = original.managerRefreshError;
        }
      }
      return outcomes;
    });
    for (const outcome of refreshFeedback) {
      const passed = !outcome.missing
        && outcome.working.hidden === false
        && outcome.working.label === 'REFRESHING LIVE DATA'
        && outcome.working.detail.includes(outcome.name)
        && outcome.failed.hidden === false
        && outcome.failed.label === 'LOAD FAILED'
        && outcome.failed.state === 'error'
        && outcome.managerError?.includes('QA refresh failure')
        && outcome.recoveredError === null
        && outcome.lifecycleState === 'enabled'
        && outcome.enabled === true;
      record(
        `${outcome.name || outcome.id}: periodic refresh reports work, failure, and recovery`,
        passed,
        JSON.stringify(outcome),
      );
      if (!passed) exitCode = 1;
    }

    console.log('\n(i) AIS invalid-key: enabling ais-live-vessels...');
    const aisStats = await page.evaluate(async () => {
      const dm = window.__godsEyeView.dataManager;
      await dm.setEnabled('ais-live-vessels', true);
      const mod = dm.layers.get('ais-live-vessels').module;

      const deadline = Date.now() + 5000;
      while (mod.getStats().loading && Date.now() < deadline) {
        await new Promise((r) => setTimeout(r, 50));
      }
      return mod.getStats();
    });
    {
      const hasError = typeof aisStats.error === 'string' && aisStats.error.length > 0;
      const cleanEmpty = !hasError && (aisStats.count === 0);
      record(
        'AIS: dead feed surfaces an error (not clean empty)',
        hasError && !cleanEmpty,
        `stats=${JSON.stringify({ error: aisStats.error, count: aisStats.count, lastUpdate: aisStats.lastUpdate })}`,
      );
      if (!hasError) exitCode = 1;
    }
    const aisControl = await readLayerControl(page, 'ais-live-vessels', 'UNAVAILABLE');
    const aisChipHonest = aisControl.feedState === 'unavailable'
      && aisControl.ariaLabel === 'Live AIS Vessels: UNAVAILABLE';
    const aisMetaHonest = /^UNAVAILABLE · AISStream · /i.test(aisControl.meta)
      && aisStats.error
      && aisControl.meta.includes(aisStats.error);
    record(
      'AIS: layer control reads UNAVAILABLE',
      aisChipHonest,
      JSON.stringify(aisControl),
    );
    record(
      'AIS: layer metadata names the upstream error',
      aisMetaHonest,
      `meta=${JSON.stringify(aisControl.meta)}`,
    );
    if (!aisChipHonest || !aisMetaHonest) exitCode = 1;
    await captureLayerControl(page, 'ais-live-vessels', 'failstate-ais-unavailable.png');

    console.log('\n(ii) Satellites: building a good catalog first...');
    const goodStats = await page.evaluate(async () => {
      const dm = window.__godsEyeView.dataManager;
      await dm.setEnabled('satellites', true);
      await new Promise((r) => setTimeout(r, 800));
      const mod = dm.layers.get('satellites').module;
      return mod.getStats();
    });
    record(
      'Satellites: good catalog loaded before outage (baseline)',
      goodStats.count > 0,
      `count=${goodStats.count} error=${goodStats.error ?? null}`,
    );
    if (!(goodStats.count > 0)) {

      record('Satellites: catalog preserved across total outage', null, 'no baseline catalog to preserve');
    } else {
      console.log('     Failing one CelesTrak group and verifying the visible degraded state...');
      mode.celestrak = 'partial';
      const partialStats = await page.evaluate(async () => {
        const dm = window.__godsEyeView.dataManager;
        await dm.setEnabled('satellites', false);
        await new Promise((r) => setTimeout(r, 200));
        await dm.setEnabled('satellites', true);
        await new Promise((r) => setTimeout(r, 800));
        return dm.layers.get('satellites').module.getStats();
      });
      const partialControl = await readLayerControl(page, 'satellites', 'DEGRADED');
      const partialChipHonest = partialStats.count > 0
        && /1 CelesTrak group unavailable/i.test(partialStats.error || '')
        && partialControl.feedState === 'degraded'
        && partialControl.ariaLabel === 'Satellites: DEGRADED';
      const partialMetaHonest = /^DEGRADED · CelesTrak · /i.test(partialControl.meta)
        && /1 CelesTrak group unavailable/i.test(partialControl.meta);
      record(
        'Satellites: partial outage renders a DEGRADED chip',
        partialChipHonest,
        JSON.stringify({ stats: partialStats, control: partialControl }),
      );
      record(
        'Satellites: degraded metadata names partial coverage',
        partialMetaHonest,
        `meta=${JSON.stringify(partialControl.meta)}`,
      );
      if (!partialChipHonest || !partialMetaHonest) exitCode = 1;
      await captureLayerControl(page, 'satellites', 'failstate-satellites-degraded.png');

      console.log('     Flipping ALL CelesTrak groups to 503 and toggling satellites off→on...');
      mode.celestrak = 'down';
      const outageStats = await page.evaluate(async (baseline) => {
        const dm = window.__godsEyeView.dataManager;

        await dm.setEnabled('satellites', false);
        await new Promise((r) => setTimeout(r, 200));
        await dm.setEnabled('satellites', true);
        await new Promise((r) => setTimeout(r, 800));
        const mod = dm.layers.get('satellites').module;
        return { stats: mod.getStats(), baseline };
      }, goodStats.count);

      const s = outageStats.stats;
      const notWiped = s.count > 0;
      const errorSet = typeof s.error === 'string' && s.error.length > 0;
      const outageControl = await readLayerControl(page, 'satellites', 'UNAVAILABLE');
      const outageChipHonest = outageControl.feedState === 'unavailable'
        && outageControl.ariaLabel === 'Satellites: UNAVAILABLE';
      const outageMetaHonest = /^UNAVAILABLE · CelesTrak · /i.test(outageControl.meta)
        && outageControl.meta.includes(s.error || '');
      record(
        'Satellites: catalog NOT wiped to 0 on total outage',
        notWiped,
        `count=${s.count} (baseline=${outageStats.baseline})`,
      );
      record(
        'Satellites: outage surfaces stats.error',
        errorSet,
        `error=${JSON.stringify(s.error)} lastUpdate=${s.lastUpdate}`,
      );
      record(
        'Satellites: total outage renders an UNAVAILABLE chip',
        outageChipHonest,
        JSON.stringify(outageControl),
      );
      record(
        'Satellites: unavailable metadata names the outage',
        outageMetaHonest,
        `meta=${JSON.stringify(outageControl.meta)}`,
      );
      if (!notWiped || !errorSet || !outageChipHonest || !outageMetaHonest) exitCode = 1;
      await captureLayerControl(page, 'satellites', 'failstate-satellites-unavailable.png');
    }

    console.log('\n(iii) DETECT with no data layers: disabling data layers, enabling panoptic...');
    const detect = await page.evaluate(async () => {
      const gev = window.__godsEyeView;
      const dm = gev.dataManager;

      for (const [id, entry] of dm.layers) {
        if (entry.enabled) { try { await dm.setEnabled(id, false); } catch {              } }
      }

      gev.styleManager.setDetection({ enabled: true, mode: 'panoptic' });
      const canvas = document.getElementById('world-overlay-canvas');
      if (!canvas) return { present: false };
      const viewer = gev.viewer;
      const tileset = gev.tileset;
      const priorDefaultLoop = viewer.useDefaultRenderLoop;
      const priorTilesetShow = tileset?.show;
      let nonEmpty = 0;
      let solid = 0;
      let sampled = 0;
      viewer.useDefaultRenderLoop = false;
      if (tileset) tileset.show = false;
      try {
        const deadline = performance.now() + 5000;
        while (performance.now() < deadline && solid <= 20) {
          viewer.render();
          await new Promise((resolve) => setTimeout(resolve, 50));
          const w = canvas.width, h = canvas.height;
          const off = document.createElement('canvas');
          off.width = w; off.height = h;
          const octx = off.getContext('2d');

          const detSurface = document.getElementById('world-overlay-detection-surface');
          if (detSurface) octx.drawImage(detSurface, 0, 0);
          octx.drawImage(canvas, 0, 0);
          const dpr = window.devicePixelRatio || 1;
          const bw = Math.min(w, Math.round(260 * dpr));
          const bh = Math.min(h, Math.round(48 * dpr));
          const data = octx.getImageData(0, 0, bw, bh).data;
          sampled = bw * bh;
          nonEmpty = 0;
          solid = 0;
          for (let i = 3; i < data.length; i += 4) {
            if (data[i] > 4) nonEmpty++;

            if (data[i] > 128) solid++;
          }
        }
      } finally {
        if (tileset) tileset.show = priorTilesetShow;
        viewer.useDefaultRenderLoop = priorDefaultLoop;
        viewer.scene.requestRender();
      }
      const detState = gev.styleManager.getDetectionState?.() || null;
      return { present: true, nonEmpty, solid, sampled, mode: detState?.detectionMode ?? null };
    });

    if (!detect.present) {
      record('DETECT: mode banner drawn on 0 objects', false, 'world-overlay canvas absent');
      exitCode = 1;
    } else {

      const bannerDrawn = detect.solid > 20;
      record(
        'DETECT: mode banner drawn on 0 objects (opaque banner fill present)',
        bannerDrawn,
        `solidPx=${detect.solid} nonEmptyPx=${detect.nonEmpty}/${detect.sampled} mode=${detect.mode}`,
      );
      if (!bannerDrawn) exitCode = 1;
    }

  } catch (e) {
    console.error('\x1b[31mHarness error:\x1b[0m', e);
    exitCode = 3;
  } finally {
    await browser.close();
  }

  const pass = results.filter((r) => r.ok === true).length;
  const fail = results.filter((r) => r.ok === false).length;
  const inconclusive = results.filter((r) => r.ok === null).length;
  console.log('\n' + '─'.repeat(60));
  console.log(`  RESULT: ${pass} passed, ${fail} failed, ${inconclusive} inconclusive`);
  console.log('─'.repeat(60) + '\n');
  process.exit(exitCode || (fail > 0 ? 1 : 0));
}

main().catch((e) => {
  console.error(e);
  process.exit(3);
});
