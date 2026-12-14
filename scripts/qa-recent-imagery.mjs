#!/usr/bin/env node
/**
 * Rendered acceptance for DATA ▸ Recent Imagery against the real NASA
 * endpoints (CMR catalog, GIBS tiles, Worldview snapshots), driven as a
 * workflow: TOOLS ▸ Imagery opens its Setup, a run on This view shows the
 * readout in Context ▸ Runs (days and the live preview, the three modes
 * IMAGE, VS BASEMAP, A / B with their pins, the divider and the Esri surface
 * on Google 3D, Escape), Edit runs again at another Detail, an oversized
 * view refuses its run, the share link, map-switch rebind (a manual switch
 * to Google 3D keeps the imagery on Esri), Context reach at 900 and 700 px,
 * scroll preservation, a layout-shift measurement across every transition,
 * and Remove.
 *
 * Run: start the app (`./scripts/dev-fresh.sh`) and
 *   node scripts/qa-recent-imagery.mjs
 * Env: QA_BASE_URL (default http://localhost:4173), QA_SHOT_DIR (default
 * qa-shots/recent-imagery), QA_HEADFUL=1.
 * QA_RECENT_IMAGERY_SLOW_RENDER=1 permits loaded SwiftShader CI to use a
 * 4 s ZOOM IN wait (default 2 s).
 * Every wait is bounded. Without NASA CMR access the run skips with code 0.
 * Without Earth Search only the Sentinel-2 checks skip.
 */
import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer';
import { chromeExecutablePath } from './qa-chrome.mjs';

const BASE_URL = process.env.QA_BASE_URL || 'http://localhost:4173';
const SHOT_DIR = process.env.QA_SHOT_DIR || 'qa-shots/recent-imagery';
const HEADFUL = process.env.QA_HEADFUL === '1';
const SLOW_RENDER = process.env.QA_RECENT_IMAGERY_SLOW_RENDER === '1';
const ZOOM_TIMEOUT_MS = SLOW_RENDER ? 4_000 : 2_000;
const STEP_TIMEOUT = 20_000;
const AUSTIN = { lon: -97.74, lat: 30.27, height: 12_000 };
const PANEL = '.view-context__imagery';

async function reachable(url, init = {}) {
  try {
    const response = await fetch(url, {
      ...init,
      signal: AbortSignal.timeout(8_000),
    });
    return response.ok;
  } catch {
    return false;
  }
}

if (
  !(await reachable(
    'https://cmr.earthdata.nasa.gov/search/collections.json?page_size=1',
  ))
) {
  console.log(
    'SKIP: cmr.earthdata.nasa.gov is unreachable — the live Recent Imagery gate needs network access.',
  );
  process.exit(0);
}

// As the app searches, use a plain GET that refuses redirects.
const EARTH_SEARCH = await reachable(
  'https://earth-search.aws.element84.com/v1/search?collections=sentinel-2-l2a&limit=1',
  { redirect: 'error' },
);
if (!EARTH_SEARCH)
  console.log('SKIP (Sentinel-2 checks only): Earth Search is unreachable.');

const browser = await puppeteer.launch({
  headless: !HEADFUL,
  ...(HEADFUL
    ? {
        executablePath: chromeExecutablePath(),
      }
    : {}),
  args: [
    '--no-sandbox',
    '--disable-background-timer-throttling',
    '--disable-renderer-backgrounding',
    ...(HEADFUL ? ['--window-size=1280,860'] : []),
    ...(process.platform === 'darwin'
      ? ['--use-angle=metal', '--enable-gpu']
      : ['--use-gl=angle', '--use-angle=swiftshader']),
  ],
});
const page = await browser.newPage();
const errors = [];
page.on('pageerror', (error) => errors.push(`pageerror: ${error.message}`));
let failures = 0;
let checks = 0;
function check(name, passed, detail = '') {
  checks += 1;
  console.log(
    `[${passed ? 'PASS' : 'FAIL'}] ${name}${detail ? ` — ${detail}` : ''}`,
  );
  if (!passed) failures++;
}
fs.mkdirSync(SHOT_DIR, { recursive: true });
const shots = [];
const shot = async (name) => {
  const file = path.join(SHOT_DIR, `${name}.jpg`);
  await page.screenshot({ path: file, type: 'jpeg', quality: 82 });
  shots.push(file);
};
const panelShot = async (name) => {
  const panel = await page.$(PANEL);
  if (!panel) return;
  const file = path.join(SHOT_DIR, `${name}.png`);
  await panel.screenshot({ path: file });
  shots.push(file);
};
const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));

/** Poll a page predicate; false on timeout instead of throwing. */
async function until(fn, arg, timeout = STEP_TIMEOUT) {
  try {
    await page.waitForFunction(fn, { timeout, polling: 250 }, arg);
    return true;
  } catch {
    return false;
  }
}

/**
 * Page-side helpers every predicate can use: the layer handle, GIBS layers
 * per host with their split directions, and whether a header is on screen.
 */
function installPageHelpers() {
  window.__riQa = {
    layer: () => window.__gevRecentImagery.layer,
    snap: () => window.__gevRecentImagery.layer.getSnapshot(),
    owned: () => window.__gevRecentImagery.layer.diagnostics().ownedCount,
    drapes(collection) {
      const out = [];
      for (let i = 0; i < (collection?.length || 0); i += 1) {
        const layer = collection.get(i);
        const url = String(layer?.imageryProvider?.url || '');
        if (url.startsWith('cog://')) this.lastCogUrl ??= url;
        if (url.includes('earthdata.nasa.gov') || url.startsWith('cog://'))
          out.push({ url, split: layer.splitDirection });
      }
      return out;
    },
    hosts() {
      const gev = window.__godsEyeView;
      const globe = this.drapes(gev.viewer.imageryLayers);
      const tileset = this.drapes(gev.tileset?.imageryLayers);
      return {
        globe: globe.length,
        tileset: tileset.length,
        splits: [...globe, ...tileset].map((d) => d.split),
        urls: [...globe, ...tileset].map((d) => d.url),
        globeShown: gev.viewer.scene.globe.show,
      };
    },
    async cogTileDrawn() {
      const { viewer, tileset } = window.__godsEyeView;
      const { west, east, south, north } = this.snap().box;
      const lon = (west + east) / 2;
      const lat = (south + north) / 2;
      const level = 12;
      const count = 2 ** level;
      const x = Math.floor(((lon + 180) / 360) * count);
      const y = Math.floor(
        ((1 - Math.asinh(Math.tan((lat * Math.PI) / 180)) / Math.PI) / 2) *
          count,
      );
      for (const layers of [viewer.imageryLayers, tileset?.imageryLayers]) {
        for (let i = 0; i < (layers?.length ?? 0); i++) {
          const provider = layers.get(i).imageryProvider;
          if (!String(provider?.url).startsWith('cog://')) continue;
          try {
            const image = provider.requestImage(x, y, level);
            if (image === undefined) return null;
            return (await image)?.width > 0;
          } catch {
            return false;
          }
        }
      }
      return false;
    },
    splitShown() {
      const line = document.getElementById('recent-imagery-split-line');
      return Boolean(line && !line.hidden);
    },
    imageryCount() {
      const row = document.querySelector(
        '.view-context__imagery .ri-days-head > .ri-label',
      );
      const filtered = document.querySelector(
        '.view-context__imagery .ri-days-hidden .ri-label__part',
      );
      return {
        label: row?.checkVisibility()
          ? row.firstChild.textContent.trim()
          : null,
        filtered: filtered?.checkVisibility()
          ? filtered.textContent.trim()
          : null,
      };
    },
    /** What scrolls the readout: its list body or the nearest scrolling ancestor. */
    scroller() {
      for (
        let node = document.getElementById('recent-imagery-panel-body');
        node;
        node = node.parentElement
      ) {
        const overflow = getComputedStyle(node).overflowY;
        if (
          /auto|scroll/.test(overflow) &&
          node.scrollHeight > node.clientHeight
        )
          return node;
      }
      return document.getElementById('recent-imagery-panel-body');
    },
    headerOnScreen(id) {
      const element = document.getElementById(id);
      const header =
        element?.querySelector('.panel-header, .pp-header-row') || element;
      const rect = header?.getBoundingClientRect();
      return rect
        ? rect.height > 0 && rect.top >= 0 && rect.bottom <= window.innerHeight
        : false;
    },
    activeStack: () =>
      window.__godsEyeView.mapStackController?.getActiveId?.() ?? null,
  };
}

// The readout paints on the frame after the layer changes, so the DOM is
// read after a frame has passed.
const state = () =>
  page.evaluate(async () => {
    await new Promise((resolve) =>
      requestAnimationFrame(() => requestAnimationFrame(resolve)),
    );
    const qa = window.__riQa;
    const snapshot = qa.snap();
    const gev = window.__godsEyeView;
    const split = document.getElementById('recent-imagery-split-line');
    const text = (id) => document.getElementById(id)?.textContent || '';
    // A slot row is read by its tag and its value, not by its unpin
    // button, whose glyph is an icon and not part of what the row says.
    const slot = (id) =>
      ['.ri-slot-tag', '.ri-slot-value']
        .map(
          (part) =>
            document.getElementById(id)?.querySelector(part)?.textContent || '',
        )
        .join('');
    const hosts = qa.hosts();
    return {
      box: snapshot.box,
      boxError: snapshot.boxError,
      mode: snapshot.mode,
      candidates: snapshot.candidates.map((c) => ({
        key: c.key,
        drapable: c.drapable,
      })),
      focus: snapshot.focus?.key || null,
      pinA: snapshot.pins.a.key,
      pinB: snapshot.pins.b.key,
      preview: snapshot.preview.key,
      shown: snapshot.shown,
      notice: snapshot.notice,
      comparison: snapshot.comparison,
      borrowedEsri: snapshot.borrowedEsri,
      error: snapshot.error,
      diagnostics: qa.layer().diagnostics(),
      cards: document.querySelectorAll('.view-context__imagery .ri-card')
        .length,
      imageryCount: window.__riQa.imageryCount(),
      noticeText: text('ri-notice-text'),
      hintText: text('ri-hint'),
      rowA: slot('ri-slot-a'),
      rowB: slot('ri-slot-b'),
      splitVisible: Boolean(
        split && !split.hidden && split.getBoundingClientRect().height > 0,
      ),
      splitLabels: split
        ? [
            split.querySelector('span.before')?.textContent,
            split.querySelector('span.after')?.textContent,
          ]
        : null,
      splitLeft: split ? split.getBoundingClientRect().left : null,
      splitPosition: gev.viewer.scene.splitPosition,
      canvasWidth: gev.viewer.scene.canvas.clientWidth,
      activeStack: qa.activeStack(),
      gibsOnGlobe: hosts.globe,
      gibsOnTileset: hosts.tileset,
      gibsSplits: hosts.splits,
    };
  });
const hostsDetail = (s) =>
  `owned=${s.diagnostics.ownedCount} host=${s.diagnostics.host} globe=${s.gibsOnGlobe} tileset=${s.gibsOnTileset} splits=${s.gibsSplits}`;

/** Put the camera straight down over a point at a height, no flight. */
const setView = (view) =>
  page.evaluate((target) => {
    const viewer = window.__godsEyeView.viewer;
    viewer.camera.cancelFlight?.();
    viewer.scene.tweens?.removeAll?.();
    viewer.camera.setView({
      destination: viewer.scene.globe.ellipsoid.cartographicToCartesian({
        longitude: (target.lon * Math.PI) / 180,
        latitude: (target.lat * Math.PI) / 180,
        height: target.height,
      }),
      orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
    });
    viewer.scene.requestRender();
  }, view);

/** Ground width of the camera's view rectangle, in km (0 without one). */
const viewWidthKm = () =>
  page.evaluate(() => {
    const rect = window.__godsEyeView.viewer.camera.computeViewRectangle?.();
    if (!rect) return 0;
    const lat = (rect.south + rect.north) / 2;
    return Math.abs(rect.east - rect.west) * 6371 * Math.cos(lat);
  });

const click = (selector) =>
  page.evaluate((target) => {
    const button = document.querySelector(target);
    if (!button || button.disabled || button.hidden) return false;
    button.click();
    return true;
  }, selector);
const clickMode = (mode) => click(`${PANEL} .ri-mode-btn[data-mode="${mode}"]`);
const focusStrip = async () => {
  // A new box lists its days once its catalogue searches answer, which can
  // take tens of seconds.
  await until(
    (panel) => Boolean(document.querySelector(`${panel} .ri-card-open`)),
    PANEL,
    60_000,
  );
  const focused = await page.evaluate((panel) => {
    const button =
      document.querySelector(`${panel} .ri-card.focused .ri-card-open`) ||
      document.querySelector(`${panel} .ri-card-open`);
    button?.focus({ preventScroll: true });
    return Boolean(button) && document.activeElement === button;
  }, PANEL);
  if (!focused)
    throw new Error('Recent Imagery keyboard input has no focused day button');
};
const pressOnStrip = async (key) => {
  await focusStrip();
  await page.keyboard.press(key);
};

/** Average colour of the canvas centre — the inside of a centred 10 km box. */
async function probe() {
  const base64 = await page.screenshot({
    clip: { x: 540, y: 330, width: 200, height: 200 },
    type: 'png',
    encoding: 'base64',
  });
  return page.evaluate(async (data) => {
    const bitmap = await createImageBitmap(
      await (await fetch(`data:image/png;base64,${data}`)).blob(),
    );
    const canvas = new OffscreenCanvas(bitmap.width, bitmap.height);
    const context = canvas.getContext('2d');
    context.drawImage(bitmap, 0, 0);
    const pixels = context.getImageData(0, 0, bitmap.width, bitmap.height).data;
    const sum = [0, 0, 0];
    for (let i = 0; i < pixels.length; i += 4)
      for (let c = 0; c < 3; c += 1) sum[c] += pixels[i + c];
    return sum.map((value) => Math.round(value / (pixels.length / 4)));
  }, base64);
}

const tilesSettled = () =>
  until(() => {
    const gev = window.__godsEyeView;
    if (gev.viewer.scene.globe.show) return gev.viewer.scene.globe.tilesLoaded;
    return !gev.tileset || gev.tileset.tilesLoaded;
  });
const backOnPhotoreal = () =>
  until(() => window.__riQa.activeStack() === 'photoreal');
const onEsri = () =>
  until(() => window.__riQa.activeStack() === 'esri-imagery');
const ownedIs = (count) =>
  until((n) => window.__riQa.owned() === n, count, 10_000);

// ── layout-shift measurement ────────────────────────────────────────────────
const CONTROLS = {
  notice: '#ri-notice',
  'strip-heading': `${PANEL} .ri-days-head`,
  show: '#ri-show',
  fold: '#ri-details-fold',
  hint: '#ri-hint',
  'mode-image': `${PANEL} .ri-mode-btn[data-mode="image"]`,
  'mode-basemap': `${PANEL} .ri-mode-btn[data-mode="basemap"]`,
  'mode-ab': `${PANEL} .ri-mode-btn[data-mode="ab"]`,
  'row-a': '#ri-slot-a',
  'row-b': '#ri-slot-b',
  'unpin-a': '#ri-unpin-a',
  'unpin-b': '#ri-unpin-b',
  opacity: '#ri-opacity',
  swap: '#ri-swap',
  'export-a': `${PANEL} [data-action-id="export-a"]`,
  'export-b': `${PANEL} [data-action-id="export-b"]`,
  details: '#ri-details .rail-card-header',
};
// SWAP shows only while a comparison is live, and the exports then share its
// row: their layout differs between modes, so each has its own baseline.
const MODE_SIZED = new Set(['swap', 'export-a', 'export-b']);
const measure = () =>
  page.evaluate((controls) => {
    const panel = document.querySelector('.view-context__imagery');
    const body = window.__riQa.scroller();
    const panelRect = panel?.getBoundingClientRect();
    // The day list lays its parts into the readout's column (display:
    // contents): its heading and state line lead, then the area tools, then
    // its rows. The tools are measured from the bottom of the leading parts,
    // the controls under the list from the lowest of everything laid out
    // before them, and the rest from the panel's top; a part ends at its
    // margin's edge. A control with no box keeps the panel's top.
    const lowest = (parts) =>
      Math.max(
        ...parts
          .filter((part) => part?.checkVisibility())
          .map(
            (part) =>
              part.getBoundingClientRect().bottom +
              parseFloat(getComputedStyle(part).marginBottom),
          ),
      );
    const stripParts = [
      ...(document.querySelector('.view-context__imagery .ri-strip')
        ?.children ?? []),
    ];
    const toolsTop = lowest(
      stripParts.filter((part) =>
        part.matches('.context-list-card__head, .context-list-card__state'),
      ),
    );
    const listBottom = lowest([
      ...stripParts,
      document.getElementById('ri-actions'),
      document.getElementById('ri-notice'),
    ]);
    const origin = (el) => {
      if (!el?.checkVisibility()) return panelRect?.top;
      const at = el.closest(
        '#ri-show, #ri-selection, #ri-hint, #ri-controls, #ri-details-fold, #ri-details',
      )
        ? listBottom
        : el.closest('#ri-actions, #ri-notice')
          ? toolsTop
          : panelRect?.top;
      return Number.isFinite(at) ? at : panelRect?.top;
    };
    const round = (v) => Math.round(v * 10) / 10;
    const controlsRect = document
      .getElementById('ri-controls')
      ?.getBoundingClientRect();
    const out = {
      bodyScroll: body?.scrollTop ?? null,
      noticeShown: Boolean(
        document.getElementById('ri-notice')?.checkVisibility(),
      ),
      swapShown: Boolean(document.getElementById('ri-swap')?.checkVisibility()),
      exportBShown: Boolean(
        document.querySelector(controls['export-b'])?.checkVisibility(),
      ),
      toolsTop:
        Number.isFinite(toolsTop) && panelRect
          ? round(toolsTop - panelRect.top)
          : null,
      stripBottom:
        Number.isFinite(listBottom) && panelRect
          ? round(listBottom - panelRect.top)
          : null,
      controlsLeft:
        controlsRect && panelRect
          ? round(controlsRect.left - panelRect.left)
          : null,
      rects: {},
    };
    for (const [name, selector] of Object.entries(controls)) {
      const el = document.querySelector(selector);
      const rect = el?.getBoundingClientRect();
      const top = origin(el);
      // A hidden control has no place to keep: its box is 0×0 at an offset
      // that follows the panel's scroll in Context.
      if ((!el && name === 'show') || (el && !el.checkVisibility())) {
        out.rects[name] = [0, 0, 0, 0];
        continue;
      }
      out.rects[name] =
        rect && panelRect
          ? [
              rect.left - panelRect.left,
              rect.top - top,
              rect.width,
              // The day count makes the heading taller than its name alone;
              // the parts under it are measured from its bottom.
              name === 'strip-heading' ? 0 : rect.height,
            ].map(round)
          : null;
    }
    return out;
  }, CONTROLS);
const layoutBaselines = new Map();
const modeBaselines = new Map();
/**
 * Every control's rect matches the baseline taken with the same notice-line
 * visibility, within 1 px; SWAP and the exports match the one taken with the
 * same notice line, SWAP and export B shown or hidden.
 */
async function checkLayout(label) {
  await wait(150);
  const now = await measure();
  const key = `notice ${now.noticeShown} · show ${now.rects.show[3]}`;
  const modeKey = `${key} · swap ${now.swapShown ? 'shown' : 'hidden'} · B ${now.exportBShown ? 'shown' : 'hidden'}`;
  const { swap, 'export-a': exportA, 'row-a': rowA } = now.rects;
  check(
    `SWAP and exports share their row: ${label}`,
    Boolean(swap && exportA && rowA) &&
      (now.swapShown
        ? Math.abs(swap[1] - exportA[1]) <= 1 &&
          Math.abs(swap[3] - exportA[3]) <= 1 &&
          swap[2] > 0 &&
          exportA[0] > swap[0]
        : // With SWAP hidden, EXPORT starts at the controls row's edge.
          swap[2] === 0 && Math.abs(exportA[0] - now.controlsLeft) <= 1),
    JSON.stringify({
      swap,
      exportA,
      rowA,
      controlsLeft: now.controlsLeft,
      swapShown: now.swapShown,
    }),
  );
  const pick = (rects, sized) =>
    Object.entries(rects).filter(([name]) => MODE_SIZED.has(name) === sized);
  const moved = [];
  for (const [baselines, baseKey, sized] of [
    [layoutBaselines, key, false],
    [modeBaselines, modeKey, true],
  ]) {
    const baseline = baselines.get(baseKey);
    if (!baseline) {
      baselines.set(baseKey, now);
      check(
        `layout baseline recorded (${label}, ${baseKey})`,
        pick(now.rects, sized).every(([, rect]) => Boolean(rect)),
        JSON.stringify(Object.fromEntries(pick(now.rects, sized))),
      );
      continue;
    }
    for (const [name, rect] of pick(now.rects, sized)) {
      const base = baseline.rects[name];
      if (
        !rect ||
        !base ||
        rect.some((value, i) => Math.abs(value - base[i]) > 1)
      )
        moved.push(`${name} ${JSON.stringify(base)}→${JSON.stringify(rect)}`);
    }
  }
  check(
    `no control moves: ${label}`,
    moved.length === 0,
    `${moved.join(' ')} (tools from ${now.toolsTop}, list bottom ${now.stripBottom})`,
  );
}

try {
  await page.setViewport({ width: 1280, height: 860 });
  await page.goto(`${BASE_URL}/?welcome=0`, { waitUntil: 'domcontentloaded' });
  const booted = await until(
    () =>
      window.__gevRecentImagery &&
      window.__godsEyeView &&
      document.getElementById('loading-screen')?.classList.contains('hidden'),
    null,
    90_000,
  );
  check('the app boots with the Recent Imagery handle', booted);
  if (!booted) throw new Error('boot timeout');
  await page.evaluate(installPageHelpers);

  // The Data Layers rows repaint while the panel is displayed; it starts
  // collapsed. Open it before moving the camera: a click that lands before
  // the address has caught up with a camera move puts the camera back at the
  // view the address names.
  await page.evaluate(() => {
    const panel = document.getElementById('data-panel');
    if (panel?.classList.contains('collapsed'))
      panel.querySelector('[data-collapse-target="data-panel"]')?.click();
  });
  await setView(AUSTIN);
  await tilesSettled();
  const initialStack = await page.evaluate(() => window.__riQa.activeStack());
  const photoreal = initialStack === 'photoreal';
  console.log(`initial map stack: ${initialStack}`);
  console.log(
    `stability: ${SLOW_RENDER ? 'slow-render' : 'default'} (zoom ${ZOOM_TIMEOUT_MS} ms)`,
  );
  const onPhotorealOnly = (name, passed, detail) =>
    photoreal
      ? check(name, passed, detail)
      : console.log(`[SKIP] ${name} — the boot stack is ${initialStack}`);

  // ── enable: TOOLS ▸ Imagery ▸ Recent imagery, Setup, Run on This view ──
  const ROW = '[data-workflow="recent_imagery"]';
  const SETUP = '#workflow-setup-recent_imagery';
  const openPanel = (id) =>
    page.evaluate(
      (panel) =>
        window.__godsEyeView.styleManager.setPanelCollapsed(panel, false, {
          persist: false,
          syncShare: false,
        }),
      id,
    );
  await openPanel('utilities-panel');
  await openPanel('global-context-panel');
  const listOf = (selector, key) =>
    page.evaluate(
      (sel, field) =>
        [...document.querySelectorAll(sel)]
          .map((node) => node.dataset[field] || node.id)
          .join(','),
      selector,
      key,
    );
  check(
    'TOOLS ▸ Imagery lists Recent imagery, and the layer has no switch row',
    Boolean(await page.$(`#utilities-panel [data-section="imagery"] ${ROW}`)) &&
      !(await page.$('[data-layer-id="recent-imagery"]')),
  );
  const setupOpen = async () => {
    if (!(await page.$(SETUP))) await click(ROW);
    return until(
      (form) => Boolean(document.querySelector(form)?.checkVisibility()),
      SETUP,
    );
  };
  check('the row opens Setup', await setupOpen());
  const setupDetail = `${SETUP} [data-segmented-id="detail"]`;
  check(
    'Setup holds Runs on, Detail (Auto | 10 m | 30 m | 250 m) on Auto, and Max cloud',
    (await listOf(`${setupDetail} [data-chip-id]`, 'chipId')) ===
      'auto,10m,30m,250m' &&
      (await page.evaluate(
        (selector) =>
          document.querySelector(selector + ' [aria-checked="true"]')?.dataset
            .chipId,
        setupDetail,
      )) === 'auto' &&
      Boolean(await page.$(`${SETUP} [data-param="maxCloud"]`)) &&
      Boolean(await page.$(`${SETUP} [data-param="scope"] select`)),
  );
  /** Setup on This view, then Run; false when a control is missing. */
  const runOnView = async () => {
    if (!(await setupOpen())) return false;
    await page.select(`${SETUP} [data-param="scope"] select`, 'view');
    return click(`${SETUP} [data-workflow-action="run"]`);
  };
  /** Open the run's "Opacity, details" fold (each run starts it folded). */
  const openMore = async () => {
    // The readout has no box of its own (display: contents): wait on its card.
    await page.waitForSelector('.run-imagery:has(.recent-imagery-readout)', {
      visible: true,
      timeout: STEP_TIMEOUT,
    });
    await page.evaluate(() => {
      const more = document.querySelector('.run-imagery #ri-details-fold');
      if (more?.getAttribute('aria-expanded') !== 'true') more?.click();
    });
    await page.waitForSelector(
      '.run-imagery #ri-details-fold[aria-expanded="true"]',
      { visible: true, timeout: STEP_TIMEOUT },
    );
  };
  const beforeColour = await probe();
  const viewKm = await viewWidthKm();
  check('Run on This view is clickable', await runOnView());
  check(
    'the run turns the layer on',
    await until(() =>
      window.__godsEyeView.dataManager.isEnabled('recent-imagery'),
    ),
  );
  await openMore();
  check(
    'the run is Live and its results are the readout, in Context ▸ Runs',
    await until(
      () =>
        Boolean(document.querySelector('.run-detail [data-run-live]')) &&
        document
          .querySelector(
            '.run-detail .run-imagery:has(.recent-imagery-readout)',
          )
          ?.checkVisibility(),
    ),
  );
  const actionIds = await listOf(
    `${PANEL} .ri-actions-row [data-action-id]`,
    'actionId',
  );
  check(
    'the run’s readout has no SELECT BOX, USE VIEW or CLEAR',
    actionIds === '',
    actionIds,
  );
  const blocks = await listOf(
    `${PANEL} .recent-imagery-readout > *`,
    'listCard',
  );
  check(
    'the run puts optional Show after days and the Details fold before hint and details',
    /^ri-actions,ri-notice,recent-imagery,(?:ri-show,)?ri-selection,ri-controls,ri-details-fold,ri-hint,ri-details$/.test(
      blocks,
    ),
    blocks,
  );
  // Sources answer one after another (NASA, then Earth Search): read the
  // days once their count has held for 3 s.
  const searched = await until(
    () => {
      const snapshot = window.__riQa.snap();
      const count = snapshot.searching ? -1 : snapshot.candidates.length;
      const seen = window.__riQaDays;
      if (count <= 0 || seen?.count !== count) {
        window.__riQaDays = { count, since: Date.now() };
        return false;
      }
      return Date.now() - seen.since >= 3000;
    },
    null,
    60_000,
  );
  let current = await state();
  check(
    `a run on This view at 12 km (${viewKm.toFixed(1)} km wide) sets a box and the catalog's days hold steady within 60 s`,
    searched && Boolean(current.box),
    `${current.candidates.length} candidates, error=${current.error} boxError=${current.boxError}`,
  );
  check(
    'the details hold no credit lines',
    !/NASA GIBS|Copernicus Sentinel data/.test(
      await page.evaluate(
        () => document.getElementById('ri-details')?.textContent ?? '',
      ),
    ),
  );
  await checkLayout('run');
  await panelShot('01-enabled-panel');
  const pageSize = 6;
  const dayKeys = current.candidates.map(({ key }) => key);
  // Two satellites on one day are one calendar day: the range adds "of N"
  // only when the pictures outnumber the days, and one page has no range.
  const calendarDays = await page.evaluate(
    () => new Set(window.__riQa.snap().candidates.map((c) => c.day)).size,
  );
  const pageRange = (start) => {
    if (dayKeys.length <= pageSize) return null;
    const span = `${start + 1}–${Math.min(start + pageSize, dayKeys.length)}`;
    return calendarDays === dayKeys.length
      ? span
      : `${span} of ${dayKeys.length}`;
  };
  const expectPage = (start) =>
    until(
      ({ panel, keys, range }) => {
        const root = document.querySelector(panel);
        const displayed = [...(root?.querySelectorAll('.ri-card') ?? [])].map(
          (card) => card.dataset.key,
        );
        const shownRange = root?.querySelector('[data-list-range]');
        return (
          displayed.length === keys.length &&
          displayed.every((key, index) => key === keys[index]) &&
          (range === null
            ? !shownRange
            : shownRange?.textContent.trim() === range)
        );
      },
      {
        panel: PANEL,
        keys: dayKeys.slice(start, start + pageSize),
        range: pageRange(start),
      },
    );
  check(
    'the first page contains the first six days or fewer',
    dayKeys.length > 0 && (await expectPage(0)),
  );
  if (dayKeys.length > pageSize) {
    check(
      'the next page has the next distinct days and updates its range',
      (await click(`${PANEL} [data-list-next]`)) &&
        (await expectPage(pageSize)),
    );
    check(
      'Previous restores the first page and range',
      (await click(`${PANEL} [data-list-previous]`)) && (await expectPage(0)),
    );
  }
  const countText = await page.evaluate(() => window.__riQa.imageryCount());
  const hiddenDays = await page.evaluate(
    () => window.__riQa.snap().cloudHiddenDays || 0,
  );
  check(
    'the visible heading counts calendar days separately from pictures and filtered days',
    hiddenDays
      ? countText.label === 'Days' &&
          countText.filtered ===
            `${calendarDays} of ${calendarDays + hiddenDays} shown`
      : countText.label === `Days · ${calendarDays}` && !countText.filtered,
    JSON.stringify(countText),
  );
  // START HERE waits for the cloud over the box and may move once measured:
  // read it after it has held the same day for 3 s.
  await until(
    () => {
      const key = window.__riQa.snap().recommended?.key ?? null;
      const seen = window.__riQaStartHere;
      if (!key || seen?.key !== key) {
        window.__riQaStartHere = { key, since: Date.now() };
        return false;
      }
      return Date.now() - seen.since >= 3000;
    },
    null,
    60000,
  );
  const recommended = await page.evaluate(
    () => window.__riQa.snap().recommended?.key ?? null,
  );
  const targetPage = Math.floor(dayKeys.indexOf(recommended) / pageSize);
  let pageIndex = 0;
  while (pageIndex < targetPage && (await click(PANEL + ' [data-list-next]'))) {
    pageIndex += 1;
    if (!(await expectPage(pageIndex * pageSize))) break;
  }
  const startHere = await page.evaluate(() =>
    [...document.querySelectorAll('.view-context__imagery .ri-card-start')]
      .filter((node) => node.checkVisibility({ visibilityProperty: true }))
      .map((node) => node.closest('.ri-card').dataset.key),
  );
  check(
    'exactly one card wears START HERE, on the recommended day',
    startHere.length === 1 && startHere[0] === recommended,
    startHere.join(','),
  );
  check(
    'the START HERE day previews on its own',
    await until((key) => {
      const snap = window.__riQa.snap();
      return (
        Boolean(key) &&
        snap.preview.key === key &&
        snap.preview.slot === 'a' &&
        window.__riQa.owned() === 1
      );
    }, recommended),
  );
  while (pageIndex > 0 && (await click(PANEL + ' [data-list-previous]'))) {
    pageIndex -= 1;
    if (!(await expectPage(pageIndex * pageSize))) break;
  }
  current = await state();
  check(
    'row A reads the previewed day, row B reads the basemap',
    /^IMAGE.+ · preview$/.test(current.rowA) && current.rowB === 'VSBasemap',
    `${current.rowA} | ${current.rowB}`,
  );
  onPhotorealOnly(
    'on Google 3D a shown image borrows the Esri surface',
    await onEsri(),
  );
  const esriNote = await until(
    () =>
      document.getElementById('ri-notice-text')?.textContent ===
      'Imagery on Esri · Google 3D returns when cleared',
    undefined,
    5_000,
  );
  current = await state();
  onPhotorealOnly(
    'the notice says the imagery is on Esri until cleared',
    esriNote,
    current.noticeText,
  );
  check(
    'one owned imagery layer on the globe, no divider',
    current.diagnostics.ownedCount === 1 &&
      current.gibsOnGlobe + current.gibsOnTileset === 1 &&
      !current.splitVisible,
    hostsDetail(current),
  );
  check(
    'at least one thumbnail settles (present/empty/error)',
    await until(() =>
      window.__riQa
        .snap()
        .candidates.some((c) => c.thumbnail.status !== 'unknown'),
    ),
  );
  await tilesSettled();
  let changedColour = null;
  for (let deadline = Date.now() + STEP_TIMEOUT; Date.now() < deadline;) {
    const colour = await probe();
    if (Math.hypot(...colour.map((c, i) => c - beforeColour[i])) > 6) {
      changedColour = colour;
      break;
    }
    await page.evaluate(() =>
      window.__godsEyeView.viewer.scene.requestRender(),
    );
    await wait(1000);
  }
  check(
    'the rendered frame inside the box changes once the preview drapes',
    Boolean(changedColour),
    `before=${beforeColour} after=${changedColour || (await probe())}`,
  );
  await checkLayout('preview');
  await shot('02-preview');
  await panelShot('02-preview-panel');

  // ── arrow keys: the preview follows the focus ───────────────────────────
  await until(() => {
    const snap = window.__riQa.snap();
    return snap.candidates.some(
      (c) => c.key !== snap.preview.key && c.drapable,
    );
  });
  current = await state();
  const targetIndex = current.candidates.findIndex(
    (c) => c.key !== current.preview && c.drapable,
  );
  check(
    'a present day other than the preview is reachable',
    targetIndex >= 0,
    String(targetIndex),
  );
  const targetKey = current.candidates[targetIndex]?.key;
  await focusStrip();
  await page.keyboard.press('Home');
  for (let i = 0; i < targetIndex; i += 1)
    await page.keyboard.press('ArrowRight');
  const pressedAt = Date.now();
  check(
    'arrow keys move focus at once',
    await until(
      (key) => window.__riQa.snap().focus?.key === key,
      targetKey,
      2_000,
    ),
    targetKey,
  );
  const followed = await until(
    (key) => window.__riQa.snap().preview.key === key,
    targetKey,
    1_500,
  );
  const elapsed = Date.now() - pressedAt;
  check(
    'the focused present day previews within 1 s',
    followed && elapsed <= 1_250,
    `preview after ${elapsed} ms`,
  );
  current = await state();
  check(
    'still a single owned layer while scrubbing',
    current.diagnostics.ownedCount === 1,
    hostsDetail(current),
  );
  // The readout paints on the frame after the layer changes: wait for it.
  // A previewed day shows by its outline (the card's preview class).
  check(
    'the previewed card is outlined as the preview and is the day drawn',
    await until(
      (key) => {
        const snap = window.__riQa.snap();
        return (
          Boolean(
            document
              .querySelector(
                `.view-context__imagery .ri-card[data-key="${key}"]`,
              )
              ?.classList.contains('preview'),
          ) &&
          Boolean(snap.preview.slot) &&
          snap.shown[snap.preview.slot] === key
        );
      },
      targetKey,
      2_000,
    ),
    targetKey,
  );
  const cardDate = (key) =>
    document
      .querySelector(
        `.view-context__imagery .ri-card[data-key="${key}"] .ri-card-date`,
      )
      ?.textContent.trim() ?? '';
  const listed = await click(`${PANEL} [data-view="list"]`);
  check(
    "in the list the previewed day reads '· on the map'",
    listed &&
      (await until(
        (key) =>
          document
            .querySelector(
              `.view-context__imagery .ri-card[data-key="${key}"] .ri-card-date`,
            )
            ?.textContent.trim()
            .endsWith('· on the map'),
        targetKey,
        2_000,
      )),
    await page.evaluate(cardDate, targetKey),
  );
  // Back to pictures: the choice is remembered, and later steps expect it.
  await click(`${PANEL} [data-view="pictures"]`);

  // ── IMAGE: S pins the focused day; focus no longer moves the map ────────
  await pressOnStrip('s');
  current = await state();
  check(
    'S pins the focused day and its SHOW chip lights',
    current.pinA === targetKey &&
      (await page.evaluate(
        (key) =>
          document
            .querySelector(
              `.view-context__imagery .ri-card[data-key="${key}"] .ri-chip[data-slot="a"]`,
            )
            ?.getAttribute('aria-pressed'),
        targetKey,
      )) === 'true',
    current.pinA,
  );
  check(
    'row A reads the pinned day without "preview"',
    /^IMAGE.+$/.test(current.rowA) && !/preview/.test(current.rowA),
    current.rowA,
  );
  await checkLayout('pinned');
  await page.keyboard.press(targetIndex > 0 ? 'ArrowLeft' : 'ArrowRight');
  await wait(700);
  current = await state();
  check(
    'with the image pinned, focus moves without changing the map',
    current.focus !== targetKey && current.shown.a === targetKey,
    `focus=${current.focus} shown=${current.shown.a}`,
  );
  await page.evaluate(() => {
    const slider = document.getElementById('ri-opacity');
    slider.value = '60';
    slider.dispatchEvent(new Event('input', { bubbles: true }));
  });
  current = await state();
  check(
    'OPACITY sets the draped alpha',
    Math.abs((await page.evaluate(() => window.__riQa.snap().alpha)) - 0.6) <
      1e-9,
  );
  await checkLayout('opacity');

  // ── VS BASEMAP: the pinned day swipes against the basemap ───────────────
  check('VS BASEMAP is one click', await clickMode('basemap'));
  const basemapSwipe = await until(
    () =>
      window.__riQa.snap().shown.swipe === 'basemap' &&
      window.__riQa.splitShown(),
  );
  current = await state();
  check(
    'VS BASEMAP shows the divider, labelled IMAGE / BASEMAP',
    basemapSwipe &&
      JSON.stringify(current.splitLabels) === '["IMAGE","BASEMAP"]',
    JSON.stringify(current.splitLabels),
  );
  check(
    'the image is on the left and the basemap on the right: one layer, split LEFT',
    current.diagnostics.ownedCount === 1 &&
      JSON.stringify(current.gibsSplits) === '[-1]',
    hostsDetail(current),
  );
  // A run frames the box in the space left by the two rails. The divider
  // follows that centre (rounded to a percent), including asymmetric rails.
  const framedSplit = await page.evaluate(async () => {
    const { mapViewInsets } = await import('/src/ui/mapViewInsets.js');
    const rect = window.__godsEyeView.viewer.canvas.getBoundingClientRect();
    const { left, right } = mapViewInsets(rect);
    const free = rect.width - left - right;
    return free < rect.width / 4
      ? 0.5
      : Math.round((100 * (left + free / 2)) / rect.width) / 100;
  });
  check(
    'the divider starts centred over the framed box',
    Math.abs(current.splitPosition - framedSplit) < 0.001 &&
      Math.abs(current.splitLeft - current.canvasWidth * framedSplit) <= 2,
    `splitPosition=${current.splitPosition} expected=${framedSplit} left=${current.splitLeft} canvas=${current.canvasWidth}`,
  );
  check(
    'row B reads the basemap, lit',
    current.rowB === 'VSBasemap' &&
      (await page.evaluate(() =>
        document.getElementById('ri-slot-b').classList.contains('lit'),
      )),
    current.rowB,
  );
  onPhotorealOnly(
    'the swipe runs on Esri',
    current.activeStack === 'esri-imagery',
    current.activeStack,
  );
  check(
    'the hint says SWAP trades the sides (VS BASEMAP)',
    current.hintText === 'Drag the divider · Swap trades sides',
    current.hintText,
  );
  await checkLayout('vs basemap');
  await tilesSettled();
  await shot('03-vs-basemap');
  await panelShot('03-vs-basemap-panel');

  // ── A / B: pin A, preview then pin B, swipe, SWAP, unpin ────────────────
  check('A / B is one click', await clickMode('ab'));
  current = await state();
  check(
    'A / B keeps the pin as A and waits for B',
    current.mode === 'ab' &&
      current.pinA === targetKey &&
      !current.splitVisible &&
      /^A.+$/.test(current.rowA) &&
      current.rowB === 'BNot set',
    `${current.rowA} | ${current.rowB}`,
  );
  const chipLabels = await page.evaluate(
    (key) =>
      [
        ...document.querySelectorAll(
          `.view-context__imagery .ri-card[data-key="${key}"] .ri-chip`,
        ),
      ].map((chip) => chip.textContent),
    targetKey,
  );
  check(
    'the cards now carry A and B chips',
    JSON.stringify(chipLabels) === '["A","B"]',
    JSON.stringify(chipLabels),
  );
  await checkLayout('A / B, A pinned');
  // Home lands on the first day, so the other day is a later one.
  const secondIndex = (await state()).candidates.findIndex(
    (c, i) => i > 0 && c.key !== targetKey && c.drapable,
  );
  const secondKey = current.candidates[secondIndex]?.key;
  await focusStrip();
  await page.keyboard.press('Home');
  for (let i = 0; i < secondIndex; i += 1)
    await page.keyboard.press('ArrowRight');
  check(
    'arrows preview the other day as B against A',
    await until(
      (key) => {
        const snap = window.__riQa.snap();
        return snap.preview.key === key && snap.preview.slot === 'b';
      },
      secondKey,
      3_000,
    ),
    secondKey,
  );
  await page.keyboard.press('b');
  const abSwipe = await until(
    (key) =>
      window.__riQa.snap().pins.b.key === key &&
      window.__riQa.snap().shown.swipe === 'ab' &&
      window.__riQa.splitShown(),
    secondKey,
  );
  current = await state();
  check(
    'B pins the second day and the divider reads A / B',
    abSwipe && JSON.stringify(current.splitLabels) === '["A","B"]',
    JSON.stringify(current.splitLabels),
  );
  check(
    'two owned layers: A left, B right',
    current.diagnostics.ownedCount === 2 &&
      JSON.stringify([...current.gibsSplits].sort()) === '[-1,1]',
    hostsDetail(current),
  );
  check(
    'the divider recentres for the new comparison',
    Math.abs(current.splitPosition - framedSplit) < 0.001,
    String(current.splitPosition),
  );
  check(
    'row B reads the pinned day',
    /^B.+$/.test(current.rowB) && !/Not set/.test(current.rowB),
    current.rowB,
  );
  onPhotorealOnly(
    'the A / B swipe runs on Esri',
    current.activeStack === 'esri-imagery',
    current.activeStack,
  );
  check(
    'the hint says SWAP trades the sides (A / B)',
    current.hintText === 'Drag the divider · Swap trades sides',
    current.hintText,
  );
  await checkLayout('A / B, both pinned');
  await tilesSettled();
  await shot('04-ab');
  await panelShot('04-ab-panel');
  // SWAP trades the sides (Space is push-to-talk, so no key does this).
  const splitBeforeSwap = current.splitPosition;
  check('SWAP is one click while the swipe is live', await click('#ri-swap'));
  const swapped = await until(
    () =>
      window.__riQa.snap().swapped === true &&
      document.querySelector('#recent-imagery-split-line span.before')
        ?.textContent === 'B',
  );
  current = await state();
  check(
    'SWAP trades the divider labels to B / A and keeps the divider where it was',
    swapped &&
      JSON.stringify(current.splitLabels) === '["B","A"]' &&
      JSON.stringify([...current.gibsSplits].sort()) === '[-1,1]' &&
      Math.abs(current.splitPosition - splitBeforeSwap) < 0.01,
    `${JSON.stringify(current.splitLabels)} ${hostsDetail(current)} split=${current.splitPosition}`,
  );
  await checkLayout('A / B, swapped');
  check('SWAP again is one click', await click('#ri-swap'));
  const restored = await until(
    () =>
      window.__riQa.snap().swapped === false &&
      document.querySelector('#recent-imagery-split-line span.before')
        ?.textContent === 'A',
  );
  current = await state();
  check(
    'SWAP again restores A / B',
    restored && JSON.stringify(current.splitLabels) === '["A","B"]',
    JSON.stringify(current.splitLabels),
  );
  check(
    'both pinned slots have named unpin buttons with independent targets',
    await page.evaluate(() =>
      ['a', 'b'].every((slot) => {
        const row = document.getElementById(`ri-slot-${slot}`);
        const button = row.querySelector(`#ri-unpin-${slot}`);
        button.scrollIntoView({ block: 'center' });
        const rect = button.getBoundingClientRect();
        return (
          row.dataset.state === 'pinned' &&
          !button.disabled &&
          button.getAttribute('aria-label') === `Unpin ${slot.toUpperCase()}` &&
          [rect.top + 1, rect.bottom - 1].every((y) =>
            button.contains(
              document.elementFromPoint(rect.left + rect.width / 2, y),
            ),
          )
        );
      }),
    ),
  );
  check('B unpins from its button', await click('#ri-unpin-b'));
  const singleA = await until(
    () =>
      window.__riQa.owned() === 1 &&
      !document.getElementById('recent-imagery-split-line'),
  );
  current = await state();
  check(
    'unpinning B drops its layer at once: A alone, no divider',
    singleA && current.shown.a === targetKey && !current.shown.b,
    hostsDetail(current),
  );
  check(
    'without a swipe SWAP keeps its slot, disabled and invisible',
    await page.evaluate(() => {
      const swap = document.getElementById('ri-swap');
      return Boolean(
        swap?.disabled &&
        swap.classList.contains('is-reserved') &&
        getComputedStyle(swap).visibility === 'hidden',
      );
    }),
  );
  onPhotorealOnly(
    'A alone stays on Esri',
    current.activeStack === 'esri-imagery',
    current.activeStack,
  );
  check(
    'B reserves its disabled unpin after clearing',
    await page.evaluate(() => {
      const button = document.getElementById('ri-unpin-b');
      return (
        button.disabled &&
        button.getAttribute('aria-hidden') === 'true' &&
        button.classList.contains('is-reserved') &&
        document.getElementById('ri-slot-b').dataset.state === 'empty'
      );
    }),
  );
  await checkLayout('B unpinned');
  check('A unpins from its button', await click('#ri-unpin-a'));
  check('with nothing shown, no layer remains', await ownedIs(0));
  onPhotorealOnly(
    'with nothing shown, Google 3D comes back',
    await backOnPhotoreal(),
  );
  await checkLayout('A unpinned');

  console.log(
    'Sentinel-2 drape template:',
    await page.evaluate(() => window.__riQa.lastCogUrl),
  );
  const sharedDetail = (value) =>
    until((expected) => {
      const options =
        new URLSearchParams(location.hash.slice(1)).get('lo') || '';
      const match = /(?:^|_)1\.d\.(10|30|250)(?:_|$)/.exec(options);
      return (match?.[1] ?? null) === expected;
    }, value);
  check('automatic detail has no share token', await sharedDetail(null));
  /** Edit the live run, pick a Detail and Run: the run replaces itself. */
  const rerunWithDetail = async (value) => {
    if (!(await click('.run-detail [data-run-action="edit"]'))) return false;
    if (!(await setupOpen())) return false;
    const ran =
      (await click(`${setupDetail} [data-chip-id="${value}"]`)) &&
      (await click(`${SETUP} [data-workflow-action="run"]`));
    if (ran) await openMore();
    return ran;
  };
  const hlsCard =
    PANEL + ' .ri-card:is([data-key^="S30:"],[data-key^="L30:"]) .ri-card-open';
  const pages = await page.evaluate(() =>
    Math.ceil(window.__riQa.snap().candidates.length / 5),
  );
  let picked = false;
  for (let i = 0; i < pages && !picked; i++) {
    picked = await click(hlsCard);
    if (!picked) await click(PANEL + ' [data-list-next]');
  }
  check(
    'an HLS card in automatic DETAIL previews one NASA drape',
    picked &&
      (await until(() => {
        const { urls } = window.__riQa.hosts();
        return urls.length === 1 && urls[0].includes('earthdata.nasa.gov');
      })),
  );
  check('Edit ▸ 10 m runs again', await rerunWithDetail('10m'));
  check('10 m detail is shared', await sharedDetail('10'));
  if (EARTH_SEARCH) {
    check(
      '10 m detail lists Sentinel-2 days and no HLS cards',
      await until((panel) => {
        const { candidates } = window.__riQa.snap();
        return (
          candidates.length > 0 &&
          candidates.every((day) => day.product === 'S2') &&
          !document.querySelector(
            panel + ' .ri-card:is([data-key^="S30:"],[data-key^="L30:"])',
          )
        );
      }, PANEL),
    );
    check(
      'a 10 m card previews one Sentinel-2 drape',
      (await click(PANEL + ' .ri-card-open')) &&
        (await until(() => {
          const { urls } = window.__riQa.hosts();
          return urls.length === 1 && urls[0].startsWith('cog://');
        })),
    );
    check(
      'the Sentinel-2 drape draws a COG tile',
      await until(async () => (await window.__riQa.cogTileDrawn()) === true),
    );
  } else
    console.log('[SKIP] 10 m Sentinel-2 checks — Earth Search unreachable');
  check('Edit ▸ 30 m runs again', await rerunWithDetail('30m'));
  check('30 m detail is shared', await sharedDetail('30'));
  await until(
    (panel) => Boolean(document.querySelector(`${panel} .ri-card-open`)),
    PANEL,
    60_000,
  );
  await click(PANEL + ' .ri-card-open');

  // ── the share link carries the pins and the mode ────────────────────────
  await clickMode('basemap');
  // Edit ran afresh with no pins, so the tile clicked above may hold A
  // already; A on the same day would unpin it.
  if (!(await page.evaluate(() => window.__riQa.snap().pins.a.key)))
    await pressOnStrip('a');
  const shared = await until(
    () => {
      const params = new URLSearchParams(window.location.hash.slice(1));
      const layers = (params.get('l') || '').split('.');
      const options = params.get('lo') || '';
      return (
        layers.includes('1') &&
        /(^|_)1\.a\.[SLVE]\d{8}/.test(options) &&
        /(^|_)1\.m\.1(_|$)/.test(options) &&
        /(^|_)1\.w\.-?\d+/.test(options)
      );
    },
    undefined,
    8_000,
  );
  check(
    'the share link carries the layer, the box, the pin and the mode',
    shared,
    await page.evaluate(() => window.location.hash.slice(0, 400)),
  );

  // ── Escape order: preview, then the pins ─────────────────────────────────
  await click('#ri-unpin-a');
  await clickMode('image');
  await ownedIs(0);
  await focusStrip();
  await page.keyboard.press('ArrowRight');
  check(
    'a focus move previews again',
    await until(
      () => Boolean(window.__riQa.snap().preview.key),
      undefined,
      5_000,
    ),
  );
  await page.keyboard.press('Escape');
  check(
    'Escape on the days clears the preview',
    await until(() => !window.__riQa.snap().preview.key, undefined, 3_000),
  );
  onPhotorealOnly(
    'with the preview cleared Google 3D comes back',
    await backOnPhotoreal(),
  );

  // ── an oversized view refuses its run ──────────────────────────────────
  let refusalWidth = 0;
  for (const height of [400_000, 900_000, 1_800_000]) {
    await setView({ ...AUSTIN, height });
    await wait(300);
    refusalWidth = await viewWidthKm();
    if (refusalWidth > 1_100) break;
  }
  check('Run on an oversized view is clickable', await runOnView());
  const refusedText = () =>
    page.evaluate(
      () =>
        document.querySelector(
          '.run-detail[data-status="failed"] .run-detail__status',
        )?.textContent ?? '',
    );
  const refusedRun = await until(
    () => Boolean(document.querySelector('.run-detail[data-status="failed"]')),
    undefined,
    5_000,
  );
  const refusal = await refusedText();
  check(
    `an oversized view (${Math.round(refusalWidth)} km) refuses the run with its size`,
    refusedRun && /View is [\d,]+\s+km wide · limit 1,000\s+km/.test(refusal),
    refusal,
  );
  check(
    'a refused run takes the imagery off the map',
    await until(
      () => !window.__godsEyeView.dataManager.isEnabled('recent-imagery'),
    ),
  );
  await setView(AUSTIN);
  await tilesSettled();
  check('the next run on a 12 km view is clickable', await runOnView());
  await openMore();
  const fitted = await until(() => {
    const snap = window.__riQa.snap();
    return (
      window.__godsEyeView.dataManager.isEnabled('recent-imagery') &&
      Boolean(snap.box) &&
      !snap.boxError
    );
  });
  current = await state();
  check(
    'the next run on This view succeeds',
    fitted,
    `boxError=${current.boxError} notice=${current.noticeText}`,
  );
  // Keep the new run live. Replacing its box with a pin detaches its
  // readout and leaves no run for the subsequent scroll and Remove checks.
  await tilesSettled();
  const redraped = await until(() => {
    const snap = window.__riQa.snap();
    return (
      !snap.searching &&
      Boolean(snap.preview.key) &&
      window.__riQa.owned() === 1
    );
  });
  check('the fitted run previews the START HERE day again', redraped);
  await checkLayout('fitted');
  const stacks = await page.evaluate(() =>
    window.__godsEyeView.mapStackController
      .getStacks()
      .filter((s) => s.available)
      .map((s) => s.id),
  );
  const setStack = (id) =>
    page.evaluate(
      (stack) => window.__godsEyeView.mapStackController.setStack(stack),
      id,
    );
  /** Wait for the one GIBS drape to sit on the given host only. */
  const drapeOn = (host) =>
    until(
      (where) => {
        const hosts = window.__riQa.hosts();
        return where === 'globe'
          ? hosts.globeShown && hosts.globe === 1 && hosts.tileset === 0
          : !hosts.globeShown && hosts.globe === 0 && hosts.tileset === 1;
      },
      host,
      10_000,
    );
  if (photoreal && stacks.includes('esri-imagery')) {
    check('the preview sits on the Esri globe', await drapeOn('globe'));
    // While a day is shown the imagery keeps Esri: a manual switch to
    // Google 3D is answered at once with a new lease.
    await setStack('photoreal');
    const kept = (await onEsri()) && (await drapeOn('globe'));
    current = await state();
    check(
      'switching to Google 3D by hand while a day is shown keeps the imagery on the Esri globe',
      kept && current.diagnostics.host === 'globe',
      `${hostsDetail(current)} stack=${current.activeStack}`,
    );
    check(
      'the notice says the imagery stays on Esri until Remove, and fits',
      current.noticeText ===
        'Imagery stays on Esri · Remove to use Google 3D' &&
        (await page.evaluate(() => {
          const text = document.getElementById('ri-notice-text');
          return text.scrollWidth <= text.clientWidth;
        })),
      current.noticeText,
    );
    await wait(1_500);
    check(
      'Esri holds after the re-lease: no switch loop',
      (await page.evaluate(() => window.__riQa.activeStack())) ===
        'esri-imagery',
    );
    // The divider survives a manual switch too.
    await clickMode('basemap');
    await until(() => window.__riQa.splitShown(), undefined, 10_000);
    await setStack('photoreal');
    const dividerKept =
      (await onEsri()) &&
      (await until(
        () =>
          window.__riQa.splitShown() && window.__riQa.snap().comparison.active,
        undefined,
        10_000,
      ));
    current = await state();
    check(
      'a manual switch to Google 3D during VS BASEMAP keeps the divider',
      dividerKept &&
        current.shown.swipe === 'basemap' &&
        !current.comparison.suspended,
      `${hostsDetail(current)} stack=${current.activeStack} comparison=${JSON.stringify(current.comparison)}`,
    );
    await tilesSettled();
    await shot('06-google-3d-kept-on-esri');
    await clickMode('image');
    await until(() => !window.__riQa.splitShown(), undefined, 5_000);
  } else {
    const other = stacks.find(
      (id) => id !== initialStack && id !== 'photoreal',
    );
    if (other) {
      await setStack(other);
      check(
        `switching to ${other} keeps the drape on the globe`,
        await drapeOn('globe'),
      );
      await setStack(initialStack);
    } else {
      console.log('[SKIP] map-switch rebind — no second map stack available');
    }
  }

  // ── DISPLAY + CONTEXT reachable ─────────────────────────────────────────
  // Check that the list stays reachable in Context at both viewport heights.
  for (const height of [900, 700]) {
    const at = `(${height} px viewport)`;
    await page.setViewport({ width: 1280, height });
    await wait(600);
    const onScreen = await page.evaluate(() => ({
      // Folded, the Visual panel is reached from its left-rail launcher.
      display:
        window.__riQa.headerOnScreen('pp-toggles') ||
        (() => {
          const rect = document
            .querySelector('[data-rail-item="pp-toggles"]')
            ?.getBoundingClientRect();
          return Boolean(
            rect?.height > 0 && rect.top >= 0 && rect.bottom <= innerHeight,
          );
        })(),
      context: window.__riQa.headerOnScreen('global-context-panel'),
      list: Boolean(
        document.querySelector('.view-context__imagery')?.checkVisibility(),
      ),
    }));
    check(
      `DISPLAY and CONTEXT stay reachable with the Imagery list shown ${at}`,
      onScreen.display && onScreen.context && onScreen.list,
      JSON.stringify(onScreen),
    );
    await shot(`07-rail-${height}`);
  }

  // ── scroll preservation (700 px viewport, body scrollable) ───────────────
  await openMore();
  await page.evaluate(() => {
    const header = document.querySelector('#ri-details .rail-card-header');
    if (header?.getAttribute('aria-expanded') !== 'true') header?.click();
  });
  await wait(300);
  const bodyScroll = () =>
    page.evaluate(() => {
      const body = window.__riQa.scroller();
      return {
        top: body.scrollTop,
        max: body.scrollHeight - body.clientHeight,
      };
    });
  const start = await page.evaluate(() => {
    const body = window.__riQa.scroller();
    const max = body.scrollHeight - body.clientHeight;
    if (max > 0) body.scrollTop = Math.round(max / 2);
    return { max, top: body.scrollTop };
  });
  check(
    'with DETAILS open at 700 px the body scrolls',
    start.max > 0,
    JSON.stringify(start),
  );
  if (start.max > 0) {
    await page.evaluate(() => {
      const layer = window.__riQa.layer();
      layer.setAlpha(0.9);
      layer.setToolActive(true);
      layer.setToolActive(false);
    });
    await wait(300);
    const afterNotify = await bodyScroll();
    check(
      'the body scroll position survives alpha and state notifications',
      Math.abs(afterNotify.top - start.top) <= 1,
      `before=${start.top} after=${afterNotify.top}`,
    );
    await focusStrip();
    await page.keyboard.press('ArrowRight');
    await page.keyboard.press('ArrowRight');
    await wait(600);
    const afterArrows = await bodyScroll();
    // Arrows scroll the focused day into view, and no further.
    const focusedInView = await page.evaluate(() => {
      const body = window.__riQa.scroller().getBoundingClientRect();
      const row = document.activeElement?.getBoundingClientRect();
      return (
        Boolean(row) && row.top >= body.top - 1 && row.bottom <= body.bottom + 1
      );
    });
    check(
      'arrow navigation keeps the body scrolled and the focused day in view',
      afterArrows.top > 0 && focusedInView,
      `before=${start.top} after=${JSON.stringify(afterArrows)} inView=${focusedInView}`,
    );
    await shot('08-scrolled');
  }
  await page.setViewport({ width: 1280, height: 860 });

  // ── Remove ──────────────────────────────────────────────────────────────
  check(
    'Remove is clickable',
    await click('.run-detail [data-run-action="clear"]'),
  );
  check(
    'Remove turns the layer off',
    await until(
      () => !window.__godsEyeView.dataManager.isEnabled('recent-imagery'),
    ),
  );
  const cleared = await until(() => {
    const hosts = window.__riQa.hosts();
    return (
      window.__riQa.owned() === 0 &&
      hosts.globe + hosts.tileset === 0 &&
      !document.getElementById('recent-imagery-split-line')
    );
  });
  current = await state();
  check(
    'Remove leaves zero owned layers and no split line',
    cleared,
    `${hostsDetail(current)} split=${current.splitVisible}`,
  );
  check(
    'the readout leaves Context with its run',
    await until(
      () =>
        !document.querySelector('.view-context__imagery')?.checkVisibility(),
    ),
  );
  onPhotorealOnly('Remove hands Google 3D back', await backOnPhotoreal());
  await wait(1_500);
  onPhotorealOnly(
    'removed, the layer never takes Esri again',
    (await page.evaluate(() => window.__riQa.activeStack())) === 'photoreal',
  );
  await shot('09-disabled');

  check(
    'no page errors during the run',
    errors.length === 0,
    errors.join(' | '),
  );
} catch (error) {
  check(
    'run completed',
    false,
    error?.stack || error?.message || String(error),
  );
} finally {
  await browser.close();
}
console.log(`shots: ${shots.join(', ')}`);
console.log(`RESULT: ${checks} checks, ${failures} failures`);
process.exitCode = failures ? 1 : 0;
