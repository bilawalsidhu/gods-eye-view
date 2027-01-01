#!/usr/bin/env node
/**
 * Boot the whole application on the stub renderer with only the contract's
 * required members (`dev/stub-app/main.js`), headless, and check that:
 *
 * - it starts, with no Cesium module requested at all (no script, no
 *   worker, no asset it would fetch; the one Cesium stylesheet the build's
 *   `vite-plugin-cesium` links into every page is reported, not failed);
 * - the credits show in the application's own line, and its list opens
 *   with the data credits;
 * - left alone, it does not keep laying its right rail out, with Context
 *   closed or open;
 * - each data layer named below turns on, and off, without a page error or
 *   a console error (a feed's failed response is reported as the feed's,
 *   not failed: without network access or keys a feed answers with an
 *   error, and the layer must take that without one of its own; the dev
 *   server's client's own errors are reported as the tooling's);
 * - with `--strict`, each of them draws on the stub: items in its draw sets,
 *   imagery added through the globe port, or a field (`draw.field`).
 *
 * The page is the application's own (`index.html`), served with the stub
 * entry in place of `src/main.js`. Without `--url` it starts a Vite dev
 * server of this checkout on `--port` (default 5290) and stops it after.
 * The default smoke run uses a minimal Shipwrecks fixture for its layer
 * lifecycle. Other feeds use the dev server's providers. `--strict` and
 * `--record` bypass the default fixture.
 *
 * `--all-capabilities` gives the stub every capability instead, to see what
 * the layers draw where a renderer has them all. `--shard i/n` runs every
 * nth layer, from the ith, so CI can run them as several jobs; each boots the
 * application and checks it as a whole run does.
 *
 * `--fixtures dir` answers every feed request (the dev server's `/api/`,
 * or another origin) from a recording, and fails any it has none for, so
 * the run needs no network and every layer draws what it drew when it was
 * recorded; the page's clock is set back to the recording's, so the
 * recorded data is as fresh as it was then. `--record dir` makes that
 * recording from the live feeds, each large JSON answer cut to the start of
 * its longest list. CI replays `scripts/fixtures/stub-boot`: to record it
 * again, run with `--record scripts/fixtures/stub-boot` where the feeds are
 * reachable, and check the layers still draw what they did.
 *
 *   npm run qa:stub-boot [-- --url http://127.0.0.1:5280] [--strict]
 *     [--settle-ms 20000] [--json path] [--all-capabilities] [--shard i/n]
 *     [--fixtures dir | --record dir]
 */
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import puppeteer from 'puppeteer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

/** The data layers the stub must run, by catalog id. */
export const STUB_BOOT_LAYERS = Object.freeze([
  'flights',
  'military',
  'transit',
  'traffic',
  'cctv',
  'ais-live-vessels',
  'weather-radar',
  'weather-satellite',
  'wind',
  'satellites',
  'local-firms',
  'wildlife-sightings',
  'shipwrecks',
  'news',
]);

/** A request that is Cesium: the package, its pre-bundle, or its assets. */
export const isCesiumRequest = (url) =>
  /(?:^|[/._-])cesium(?:[/._-]|$)/i.test(new URL(url).pathname);

const SHIPWRECKS_FIXTURE = JSON.stringify({
  records: [
    { id: 'emodnet:stub-boot', source: 'emodnet', lat: 50.74, lon: -0.92 },
  ],
});

/** The stylesheet `vite-plugin-cesium` links into every page it serves. */
const isPluginStylesheet = (url, type) =>
  type === 'stylesheet' &&
  new URL(url).pathname === '/cesium/Widgets/widgets.css';

/**
 * A browser's line for a feed's response that failed: one of the dev
 * server's providers (`/api/`) or another origin's. The application's own
 * modules and assets failing are the page's.
 */
const isFailedResponse = (text, at, base) => {
  if (!/^Failed to load resource:/.test(text)) return false;
  try {
    const url = new URL(at);
    return (
      url.origin !== new URL(base).origin || url.pathname.startsWith('/api/')
    );
  } catch {
    return false;
  }
};

/**
 * An error the dev server's own client logs (its socket to the server, which
 * a headless browser can refuse): the tooling's, not the application's.
 */
const isDevClient = (at) => {
  try {
    return new URL(at).pathname === '/@vite/client';
  } catch {
    return false;
  }
};

function parseArgs(argv) {
  const args = { strict: false, port: 5290, settleMs: 20_000 };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--strict') args.strict = true;
    else if (arg === '--url') args.url = argv[++i];
    else if (arg === '--port') args.port = Number(argv[++i]);
    else if (arg === '--settle-ms') args.settleMs = Number(argv[++i]);
    else if (arg === '--json') args.json = argv[++i];
    else if (arg === '--all-capabilities') args.allCapabilities = true;
    else if (arg === '--fixtures') args.fixtures = argv[++i];
    else if (arg === '--record') args.record = argv[++i];
    else if (arg === '--shard') {
      const value = argv[++i] ?? '';
      const match = /^([1-9]\d*)\/([1-9]\d*)$/.exec(value);
      if (!match || Number(match[1]) > Number(match[2])) {
        throw new Error(
          `--shard takes <index>/<total>, index 1 to total: got ${value || 'nothing'}`,
        );
      }
      args.shard = { index: Number(match[1]), total: Number(match[2]) };
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  if (args.fixtures && args.record)
    throw new Error(
      '--fixtures replays a recording, --record makes one: not both',
    );
  return args;
}

/**
 * A feed's request: one of the dev server's providers (`/api/`) or another
 * origin. The application's own modules and assets are not.
 */
export const isFeedRequest = (url, base) => {
  const address = new URL(url);
  if (!/^https?:$/.test(address.protocol)) return false;
  return (
    address.origin !== new URL(base).origin ||
    address.pathname.startsWith('/api/')
  );
};

/** The key a feed request is recorded and answered under: its method and URL without origin when same-origin. */
export const feedKey = (method, url, base) => {
  const address = new URL(url);
  const where =
    address.origin === new URL(base).origin
      ? `${address.pathname}${address.search}`
      : address.href;
  return `${method} ${where}`;
};

/** The same key with no query, the fallback when no exact URL was recorded. */
const pathKey = (key) => key.replace(/\?.*$/, '');

/** A recording of feed responses, written by `--record`, read by `--fixtures`. */
export function createRecording() {
  return { recordedAt: new Date().toISOString(), responses: [] };
}

/**
 * How long a layer's feeds stay quiet, every request answered and no new
 * one, before a layer that has drawn nothing is taken as done.
 */
const QUIET_MS = 4_000;

/** How long the page is left alone while its panel layouts are counted. */
const IDLE_MS = 3_000;
/**
 * The most layouts of the right rail that may fall in it: one for a late
 * answer or font is fair, a loop makes dozens. A slow machine makes fewer, so
 * it cannot fail this by being slow.
 */
const MAX_IDLE_LAYOUTS = 5;

/** A JSON answer over this size keeps only the start of its longest list. */
const TRIM_OVER_BYTES = 100_000;
/** How much of that list it keeps. */
const TRIM_TO_ITEMS = 300;

/**
 * A JSON body cut down for the repository: its longest list, at the top or
 * one level in (aircraft states, camera sources, wreck records), keeps its
 * first `TRIM_TO_ITEMS`. The layers still draw real records, fewer of them.
 */
export function trimJson(value) {
  let longest = null;
  const consider = (list, set) => {
    if (
      Array.isArray(list) &&
      list.length > (longest?.list.length ?? TRIM_TO_ITEMS)
    )
      longest = { list, set };
  };
  if (Array.isArray(value)) consider(value, (kept) => (value = kept));
  else if (value && typeof value === 'object')
    for (const key of Object.keys(value))
      consider(value[key], (kept) => (value[key] = kept));
  longest?.set(longest.list.slice(0, TRIM_TO_ITEMS));
  return value;
}

/** A response as a recording keeps it: text as text, the rest as base64. */
export function recordedResponse({ key, status, contentType, body }) {
  let text = null;
  if (/json|text|javascript|xml|csv/i.test(contentType ?? '')) {
    text = body.toString('utf8');
    if (body.length > TRIM_OVER_BYTES)
      try {
        text = JSON.stringify(trimJson(JSON.parse(text)));
      } catch {
        // Not JSON: kept whole.
      }
  }
  return text == null
    ? { key, status, contentType, base64: body.toString('base64') }
    : { key, status, contentType, text };
}

/** A recorded response's body as bytes. */
const bodyOf = (recorded) =>
  recorded.text != null
    ? Buffer.from(recorded.text, 'utf8')
    : Buffer.from(recorded.base64 ?? recorded.body ?? '', 'base64');

/** Whether a key's last path segment is an id: hex, a number. */
const endsInId = (key) => /\/(?:[0-9a-f]{6,}|\d+)$/i.test(pathKey(key));

/** The same key's folder: its path without the last segment. */
const folderKey = (key) => pathKey(key).replace(/\/[^/]*$/, '/');

/**
 * The recorded answer for a request: the same URL, else the same path, else
 * one from the same folder (a lookup by id, such as an aircraft's type, for
 * an id the recording did not ask for).
 */
export function findRecorded(recording, key) {
  return (
    recording.responses.find((response) => response.key === key) ??
    recording.responses.find(
      (response) => pathKey(response.key) === pathKey(key),
    ) ??
    (endsInId(key)
      ? recording.responses.find(
          (response) =>
            endsInId(response.key) &&
            folderKey(response.key) === folderKey(key),
        )
      : null) ??
    null
  );
}

/**
 * The recording, and after it the answers written by hand in `extra.json`
 * (requests the recording run did not make), which a new recording keeps.
 */
function readRecording(dir) {
  const recording = JSON.parse(
    readFileSync(path.join(dir, 'recording.json'), 'utf8'),
  );
  let extra = [];
  try {
    extra = JSON.parse(readFileSync(path.join(dir, 'extra.json'), 'utf8'));
  } catch (error) {
    if (error.code !== 'ENOENT') throw error;
  }
  return { ...recording, responses: [...recording.responses, ...extra] };
}

function writeRecording(dir, recording) {
  mkdirSync(dir, { recursive: true });
  writeFileSync(
    path.join(dir, 'recording.json'),
    `${JSON.stringify(recording, null, 1)}\n`,
  );
}

async function startViteServer(port) {
  const { createServer } = await import('vite');
  const server = await createServer({
    root: ROOT,
    configFile: path.join(ROOT, 'vite.config.js'),
    // No hot reload: the page is loaded once and nothing edits it.
    server: { port, strictPort: true, host: '127.0.0.1', hmr: false },
    logLevel: 'warn',
  });
  await server.listen();
  return server;
}

/**
 * In the page: how many times the right rail lays itself out while nothing
 * touches the page, with Context closed and then open. The rail marks itself
 * `data-rail-measuring` for each layout.
 */
async function countIdleLayouts(idleMs) {
  const wait = (ms) => new Promise((resolve) => setTimeout(resolve, ms));
  const rail = document.getElementById('right-context-rail');
  const context = document.getElementById('global-context-panel');
  const button = context?.querySelector('.panel-collapse-btn');
  if (!rail || !button)
    throw new Error('Missing the right rail or Context for the idle check');
  const isClosed = () => context.classList.contains('collapsed');
  const wasClosed = isClosed();
  const count = async (closed) => {
    if (isClosed() !== closed) button.click();
    // The panel's own opening or closing, and the layouts it asks for.
    await wait(1_000);
    if (isClosed() !== closed)
      throw new Error(`Context did not ${closed ? 'close' : 'open'}`);
    let layouts = 0;
    const observer = new MutationObserver((records) => {
      for (const record of records) if (record.oldValue === null) layouts += 1;
    });
    observer.observe(rail, {
      attributes: true,
      attributeFilter: ['data-rail-measuring'],
      attributeOldValue: true,
    });
    await wait(idleMs);
    observer.disconnect();
    return layouts;
  };
  const closed = await count(true);
  const open = await count(false);
  if (isClosed() !== wasClosed) button.click();
  return { closed, open };
}

/**
 * In the page: what the stub renderer draws now, its draw sets with how many
 * items each holds and the globe port's imagery layers, and how many calls
 * it has had on each port member.
 */
function readDrawn() {
  const renderer = window.__stubBoot?.renderers?.[0];
  if (!renderer) return null;
  const testing = renderer.testing;
  const calls = {};
  for (const call of testing.calls) {
    const key = `${call.port}.${call.member}`;
    calls[key] = (calls[key] ?? 0) + 1;
  }
  return {
    sets: Object.fromEntries(
      testing.sets().map((id) => [id, testing.setRecord(id)?.items?.size ?? 0]),
    ),
    imagery: renderer.globe.imagery.list().length,
    calls,
  };
}

async function main() {
  const args = parseArgs(process.argv.slice(2));
  const server = args.url ? null : await startViteServer(args.port);
  try {
    await run(args);
  } finally {
    await server?.close();
  }
}

async function run(args) {
  const base = (args.url ?? `http://127.0.0.1:${args.port}`).replace(/\/$/, '');
  const browser = await puppeteer.launch({
    headless: true,
    executablePath:
      process.env.PUPPETEER_EXECUTABLE_PATH ||
      (await puppeteer.executablePath()),
    defaultViewport: { width: 1280, height: 800 },
    protocolTimeout: 300_000,
    args: ['--no-sandbox'],
  });
  /** Every error the page reports, in order: `page`, `console` or `response`. */
  const errors = [];
  const replay = args.fixtures ? readRecording(args.fixtures) : null;
  const recording = args.record ? createRecording() : null;
  const useShipwrecksFixture = !args.strict && !replay && !recording;
  /** Feed requests the recording has no answer for. */
  const unanswered = [];
  /** Feed requests the page is waiting on, and when one last started or ended. */
  const feeds = { inFlight: new Set(), lastActivity: Date.now() };
  const feedDone = (request) => {
    if (feeds.inFlight.delete(request)) feeds.lastActivity = Date.now();
  };
  const cesiumRequests = [];
  const cesiumStylesheets = [];
  const report = { url: base, layers: {}, ok: false, shipwrecksFixtureHits: 0 };
  try {
    const page = await browser.newPage();
    page.on('console', (message) => {
      if (message.type() !== 'error') return;
      const text = message.text();
      const at = message.location()?.url ?? null;
      errors.push({
        kind: isFailedResponse(text, at, base)
          ? 'response'
          : isDevClient(at)
            ? 'tooling'
            : 'console',
        text,
        at,
      });
    });
    page.on('pageerror', (error) =>
      errors.push({ kind: 'page', text: String(error?.stack || error) }),
    );
    if (replay) {
      // The page's clock runs from the recording's moment, so what was
      // fresh then is fresh now.
      const offset = Date.parse(replay.recordedAt) - Date.now();
      await page.evaluateOnNewDocument((shift) => {
        const RealDate = Date;
        const now = () => RealDate.now() + shift;
        class ShiftedDate extends RealDate {
          constructor(...values) {
            super(...(values.length ? values : [now()]));
          }
          static now() {
            return now();
          }
        }
        globalThis.Date = ShiftedDate;
      }, offset);
    }
    page.on('requestfinished', feedDone);
    page.on('requestfailed', feedDone);
    if (recording)
      page.on('response', async (response) => {
        const request = response.request();
        if (!isFeedRequest(request.url(), base)) return;
        const status = response.status();
        if (status >= 300 && status < 400) return;
        let body;
        try {
          body = await response.buffer();
        } catch {
          return;
        }
        recording.responses.push(
          recordedResponse({
            key: feedKey(request.method(), request.url(), base),
            status,
            contentType: response.headers()['content-type'] ?? null,
            body,
          }),
        );
      });
    await page.setRequestInterception(true);
    page.on('request', async (request) => {
      if (isFeedRequest(request.url(), base)) {
        feeds.inFlight.add(request);
        feeds.lastActivity = Date.now();
      }
      if (replay && isFeedRequest(request.url(), base)) {
        const key = feedKey(request.method(), request.url(), base);
        const recorded = findRecorded(replay, key);
        if (!recorded) {
          unanswered.push(key);
          await request.respond({ status: 404, body: '' });
          return;
        }
        await request.respond({
          status: recorded.status,
          ...(recorded.contentType
            ? { contentType: recorded.contentType }
            : {}),
          headers: { 'access-control-allow-origin': '*' },
          body: bodyOf(recorded),
        });
        return;
      }
      const url = request.url();
      if (url.startsWith(base) && isCesiumRequest(url))
        (isPluginStylesheet(url, request.resourceType())
          ? cesiumStylesheets
          : cesiumRequests
        ).push(url);
      // The application's page, with the stub entry in place of its own.
      if (request.isNavigationRequest() && url.startsWith(base)) {
        const response = await fetch(url);
        const html = (await response.text()).replace(
          'src="/src/main.js"',
          'src="/dev/stub-app/main.js"',
        );
        if (!html.includes('/dev/stub-app/main.js'))
          throw new Error('The page has no /src/main.js entry to replace');
        await request.respond({
          status: response.status,
          contentType: 'text/html',
          body: html,
        });
        return;
      }
      if (
        useShipwrecksFixture &&
        pathKey(feedKey(request.method(), url, base)) === 'GET /api/shipwrecks'
      ) {
        await request.respond({
          status: 200,
          contentType: 'application/json',
          headers: { 'Cache-Control': 'no-store' },
          body: SHIPWRECKS_FIXTURE,
        });
        report.shipwrecksFixtureHits++;
        return;
      }
      await request.continue();
    });
    await page.goto(
      `${base}/${args.allCapabilities ? '?capabilities=all' : ''}`,
      { waitUntil: 'load', timeout: 180_000 },
    );
    await page.waitForFunction(() => window.__stubBoot, { timeout: 180_000 });
    const started = await page.evaluate(() => window.__stubBoot.started);
    report.started = started;
    if (!started.ok) throw new Error(`Startup failed: ${started.error}`);
    await page.waitForFunction(() => window.__godsEyeView?.dataManager, {
      timeout: 60_000,
    });
    report.renderer = await page.evaluate(() => {
      const renderer = window.__stubBoot.renderers[0];
      return {
        id: renderer.id,
        capabilities: [...renderer.capabilities],
        canvasInPage: document.contains(renderer.canvas),
      };
    });
    report.startupErrors = errors.slice();
    // The credits show in the application's own line, with no Cesium: the
    // line is on screen and its list opens with the data credits in it.
    report.credits = await page.evaluate(async () => {
      const line = document.getElementById('gev-credits');
      const expand = line?.querySelector('.gev-credits-expand');
      const panel = document.getElementById('gev-credits-panel');
      const box = line?.getBoundingClientRect();
      const visible =
        Boolean(box && box.width > 0 && box.height > 0) &&
        getComputedStyle(line).visibility !== 'hidden';
      // Like an embedded player, the frame handles input in its own document.
      const frame = document.createElement('iframe');
      frame.style.cssText =
        'position:fixed;top:0;left:0;width:40px;height:40px;z-index:2147483647;pointer-events:auto';
      document.body.append(frame);
      const hit = () => document.elementFromPoint(20, 20);
      const reachable = hit() === frame;
      expand?.click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const listed =
        panel?.hidden === false ? panel.querySelectorAll('li').length : 0;
      const blocked = hit() === panel;
      panel?.querySelector('.ui-dialog-close')?.click();
      await new Promise((resolve) => requestAnimationFrame(resolve));
      const restored = hit() === frame;
      frame.remove();
      if (!reachable || !blocked || !restored)
        throw new Error(
          'Data attribution must shield the frame only while open',
        );
      return { visible, line: line?.textContent ?? null, listed };
    });
    console.log(
      `credits: ${report.credits.visible ? 'shown' : 'NOT shown'}; line "${report.credits.line}"; ${report.credits.listed} listed`,
    );
    // At 800x320 with Context expanded and the World Timeline shown, the globe
    // actions shift beside Context and docked Chat must still leave Reset and
    // its own controls hit-testable.
    await page.setViewport({ width: 800, height: 320 });
    report.shortWindow = await page.evaluate(async () => {
      const settle = () =>
        new Promise((resolve) =>
          setTimeout(
            () => requestAnimationFrame(() => requestAnimationFrame(resolve)),
            450,
          ),
        );
      const hitCenter = (element) => {
        const rect = element?.getBoundingClientRect();
        if (!rect || !rect.width || !rect.height) return false;
        const hit = document.elementFromPoint(
          rect.left + rect.width / 2,
          rect.top + rect.height / 2,
        );
        return Boolean(hit && element.contains(hit));
      };
      const cover = document.getElementById('loading-screen');
      const hadCover = cover && !cover.classList.contains('hidden');
      if (hadCover) cover.classList.add('hidden');
      const launcher = document.getElementById('first-run-launcher');
      const launcherWasHidden = launcher?.hidden ?? true;
      if (launcher) launcher.hidden = true;
      const ctxPanel = document.getElementById('global-context-panel');
      const wasCollapsed = Boolean(ctxPanel?.classList.contains('collapsed'));
      const collapseBtn = ctxPanel?.querySelector('.panel-collapse-btn');
      if (wasCollapsed) {
        if (!collapseBtn)
          throw new Error('Missing Context collapse button for 800x320 check');
        collapseBtn.click();
        await settle();
      }
      const expandBtn = document.querySelector(
        '#global-context-panel .context-dock-btn:not(.context-search-toggle)',
      );
      if (!expandBtn)
        throw new Error('Missing Context expand button for 800x320 check');
      const wasDocked = document.body.classList.contains('context-docked');
      if (!wasDocked) {
        expandBtn.click();
        await settle();
      }
      const railRect = document
        .getElementById('right-context-rail')
        ?.getBoundingClientRect();
      if (
        !document.body.classList.contains('context-docked') ||
        !(railRect?.width > 0)
      )
        throw new Error('Context failed to dock for 800x320 check');
      // dev/stub-app/main.js does not expose a worldClock/timeline driver.
      const hadTimeline =
        document.documentElement.classList.contains('has-world-timeline');
      document.documentElement.classList.add('has-world-timeline');
      window.dispatchEvent(new Event('resize'));
      await settle();
      if (launcher) launcher.hidden = true;
      const reset = document.getElementById('reset-globe-view');
      const resetBeforeChat = hitCenter(reset);
      document.getElementById('gev-chat-button')?.click();
      await settle();
      if (launcher) launcher.hidden = true;
      const resetWithChat = hitCenter(reset);
      const chat = document.getElementById('gev-chat-panel');
      let chatControls = false;
      if (chat && !chat.hidden) {
        chat.scrollTop = 0;
        const closeOk = hitCenter(document.getElementById('gev-chat-close'));
        const settingsOk = hitCenter(
          document.getElementById('gev-voice-settings-button'),
        );
        chat.scrollTop = chat.scrollHeight;
        const sendOk = hitCenter(document.getElementById('gev-chat-send'));
        chatControls = closeOk && settingsOk && sendOk;
        chat.scrollTop = 0;
        document.getElementById('gev-chat-close')?.click();
      }
      if (!wasDocked) expandBtn.click();
      if (wasCollapsed) collapseBtn.click();
      if (!hadTimeline)
        document.documentElement.classList.remove('has-world-timeline');
      if (launcher) launcher.hidden = launcherWasHidden;
      if (hadCover) cover.classList.remove('hidden');
      if (!resetBeforeChat || !resetWithChat || !chatControls)
        throw new Error(
          `800x320 short-window hit test failed (resetBeforeChat=${resetBeforeChat}, resetWithChat=${resetWithChat}, chatControls=${chatControls})`,
        );
      return { resetBeforeChat, resetWithChat, chatControls };
    });
    await page.setViewport({ width: 1280, height: 800 });
    report.idleLayouts = await page.evaluate(countIdleLayouts, IDLE_MS);
    console.log(
      `left alone for ${IDLE_MS / 1000} s, the right rail laid out ${report.idleLayouts.closed} time(s) with Context closed, ${report.idleLayouts.open} with it open`,
    );
    const known = await page.evaluate(() =>
      window.__godsEyeView.dataManager.getAll().map((layer) => layer.id),
    );
    report.missingLayers = STUB_BOOT_LAYERS.filter((id) => !known.includes(id));
    const layers = STUB_BOOT_LAYERS.filter(
      (id, at) => !args.shard || at % args.shard.total === args.shard.index - 1,
    );
    for (const id of layers) {
      if (!known.includes(id)) continue;
      const errorsBefore = errors.length;
      const before = await page.evaluate(readDrawn);
      const enabled = await page.evaluate(
        (layerId) =>
          window.__godsEyeView.dataManager
            .setEnabled(layerId, true, { origin: 'user' })
            .then(
              // It can answer false rather than throw: on is what it says.
              (value) => ({
                ok:
                  value !== false &&
                  window.__godsEyeView.dataManager.isEnabled(layerId),
                value: value ?? null,
              }),
              (error) => ({ ok: false, error: String(error?.stack || error) }),
            ),
        id,
      );
      // Feeds load on their own schedule; keep ticking until they draw, or
      // until the layer's feeds have gone quiet with nothing drawn: every
      // request answered and none for QUIET_MS, so nothing more is coming.
      const enabledAt = Date.now();
      const deadline = enabledAt + args.settleMs;
      let drawn = { sets: {}, imagery: 0, calls: {}, fields: 0 };
      while (Date.now() < deadline) {
        await new Promise((resolve) => setTimeout(resolve, 500));
        const now = await page.evaluate(readDrawn);
        drawn = {
          sets: Object.fromEntries(
            Object.entries(now.sets).filter(
              ([setId, items]) => items > 0 && before.sets[setId] !== items,
            ),
          ),
          imagery: Math.max(0, now.imagery - before.imagery),
          calls: Object.fromEntries(
            Object.entries(now.calls)
              .map(([key, n]) => [key, n - (before.calls[key] ?? 0)])
              .filter(([, n]) => n > 0),
          ),
        };
        drawn.fields = drawn.calls['draw.field'] ?? 0;
        if (Object.keys(drawn.sets).length || drawn.imagery || drawn.fields)
          break;
        const quietSince = Math.max(enabledAt, feeds.lastActivity);
        if (!feeds.inFlight.size && Date.now() - quietSince >= QUIET_MS) break;
      }
      const stats = await page.evaluate((layerId) => {
        const row = window.__godsEyeView.dataManager
          .getAll()
          .find((layer) => layer.id === layerId);
        return {
          enabled: row?.enabled ?? null,
          count: row?.stats?.count ?? null,
          error: row?.stats?.error ?? null,
          source: row?.stats?.source ?? null,
        };
      }, id);
      const disabled = await page.evaluate(
        (layerId) =>
          window.__godsEyeView.dataManager
            .setEnabled(layerId, false, { origin: 'user' })
            .then(
              (value) => ({
                ok:
                  value !== false &&
                  !window.__godsEyeView.dataManager.isEnabled(layerId),
              }),
              (error) => ({ ok: false, error: String(error?.stack || error) }),
            ),
        id,
      );
      const layerErrors = errors.slice(errorsBefore);
      report.layers[id] = {
        enabled,
        disabled,
        stats,
        drawn,
        errors: layerErrors.filter(
          (error) => error.kind === 'page' || error.kind === 'console',
        ),
        failedResponses: layerErrors
          .filter((error) => error.kind === 'response')
          .map((error) => error.at),
      };
      const what = [
        ...Object.entries(drawn.sets).map(([setId, n]) => `${setId}=${n}`),
        ...(drawn.imagery ? [`${drawn.imagery} imagery layer(s)`] : []),
        ...(drawn.fields ? [`${drawn.fields} field(s)`] : []),
      ];
      console.log(
        `${id}: ${enabled.ok && disabled.ok ? 'ran' : 'FAILED'}; drew ${
          what.length ? what.join(', ') : 'nothing'
        }${stats.error ? `; feed: ${stats.error}` : ''}${
          report.layers[id].failedResponses.length
            ? `; ${report.layers[id].failedResponses.length} failed response(s)`
            : ''
        }`,
      );
    }
    report.ok = true;
  } catch (error) {
    // Reported with the rest below, so the report and errors are kept.
    report.failure = String(error?.stack || error);
  } finally {
    report.unanswered = [...new Set(unanswered)];
    report.cesiumRequests = cesiumRequests;
    report.cesiumStylesheets = cesiumStylesheets;
    report.errors = errors;
    await browser.close();
  }
  if (recording) {
    writeRecording(args.record, recording);
    console.log(
      `recorded ${recording.responses.length} feed response(s) in ${args.record}`,
    );
  }
  const pageErrors = errors.filter((error) => error.kind === 'page');
  const consoleErrors = errors.filter((error) => error.kind === 'console');
  const failedResponses = errors.filter((error) => error.kind === 'response');
  const toolingErrors = errors.filter((error) => error.kind === 'tooling');
  const problems = [];
  if (report.failure) problems.push(`the run stopped: ${report.failure}`);
  if (!report.started?.ok) problems.push('the application did not start');
  if (!report.renderer?.canvasInPage)
    problems.push("the stub's canvas is not in the page");
  if (
    report.started?.ok &&
    (!report.credits?.visible || !report.credits.listed)
  )
    problems.push('the credits line is not shown, or its list is empty');
  for (const [context, layouts] of Object.entries(report.idleLayouts ?? {}))
    if (layouts > MAX_IDLE_LAYOUTS)
      problems.push(
        `with Context ${context}, the right rail laid itself out ${layouts} times in ${IDLE_MS / 1000} s with nothing changing: a layout that writes what its own observer watches`,
      );
  if (cesiumRequests.length)
    problems.push(`Cesium was requested: ${cesiumRequests.join(', ')}`);
  if (report.unanswered.length)
    problems.push(
      `feed requests with no recorded answer: ${report.unanswered.join(', ')}`,
    );
  if (pageErrors.length) problems.push(`${pageErrors.length} page error(s)`);
  if (consoleErrors.length)
    problems.push(`${consoleErrors.length} console error(s)`);
  if (report.missingLayers?.length)
    problems.push(`layers not in the catalog: ${report.missingLayers}`);
  for (const [id, layer] of Object.entries(report.layers)) {
    if (!layer.enabled.ok || !layer.disabled.ok)
      problems.push(`${id} failed to turn on or off`);
    if (
      args.strict &&
      !Object.keys(layer.drawn.sets).length &&
      !layer.drawn.imagery &&
      !layer.drawn.fields
    )
      problems.push(`${id} drew nothing`);
  }
  report.problems = problems;
  if (args.json) writeFileSync(args.json, JSON.stringify(report, null, 2));
  for (const error of [...pageErrors, ...consoleErrors])
    console.error(`${error.kind} error: ${error.text} (${error.at ?? '?'})`);
  if (cesiumStylesheets.length)
    console.log(
      `note: the build's Cesium plugin linked ${cesiumStylesheets.join(', ')}`,
    );
  if (toolingErrors.length)
    console.log(
      `note: the dev server's client logged ${toolingErrors.length} error(s): ${[
        ...new Set(toolingErrors.map((error) => error.text)),
      ].join(' | ')}`,
    );
  if (failedResponses.length)
    console.log(
      `note: ${failedResponses.length} feed response(s) failed (keys or network)`,
    );
  if (report.shipwrecksFixtureHits)
    console.log(
      `note: ${report.shipwrecksFixtureHits} Shipwrecks fixture response(s) for the stub lifecycle check`,
    );
  if (problems.length) {
    console.error(`FAIL: ${problems.join('; ')}`);
    process.exitCode = 1;
  } else console.log('ok: the application runs on the stub renderer');
}

if (import.meta.url === `file://${process.argv[1]}`)
  main().catch((error) => {
    console.error(error);
    process.exitCode = 1;
  });
