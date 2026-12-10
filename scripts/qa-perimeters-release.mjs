#!/usr/bin/env node
/**
 * qa-perimeters-release.mjs — what the Fire Perimeters layer keeps after it
 * is turned off, over a few on/off cycles, on Cesium.
 *
 * Drives the real app in headless Chromium against a keyless dev server:
 *   GOOGLE_MAPS_API_KEY= CESIUM_ION_TOKEN= npm run dev -- --port 5199
 *   node scripts/qa-perimeters-release.mjs --url http://localhost:5199
 *
 * The layer is made in the page over the app's viewer, with a source that
 * serves the synthetic peak day (scripts/fixtures/perimeterPeak.mjs), and
 * registered through the dev QA seam, so the data manager turns it on and
 * off as it does a catalog layer (the release trim after a disable
 * included). Smart Layers are off, so nothing else turns a layer on. After
 * each turn on, and each turn off, it waits until no WebGL buffer has
 * changed for `--quiet-ms`, collects garbage and reads:
 * - the WebGL buffers alive and their bytes, counted by wrapping
 *   `bindBuffer`, `bufferData` and `deleteBuffer` before the app starts;
 * - the primitives in the scene (`scene.primitives`, nested collections
 *   counted through);
 * - the page's JS heap after a collection;
 * - the GPU process's footprint (macOS `footprint`, else its RSS).
 *
 * Options:
 *   --cycles 3
 *   --height 900000  camera height, metres
 *   --dpr 2          device scale factor
 *   --layer /src/layers/perimeters/index.js
 *                    the layer module the page imports (see
 *                    qa-perimeters-perf.mjs for timing another version)
 *   --catalog        the app's own Fire Perimeters layer and its live WFIGS
 *                    feed instead (needs the network; --layer is unused)
 *   --quiet-ms 3000
 *   --json out.json
 *   --no-sandbox     Chromium without its sandbox, where it cannot start with it
 */

import puppeteer from 'puppeteer';
import { execFileSync } from 'node:child_process';
import fs from 'node:fs';

const argv = process.argv.slice(2);
const opt = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};
const APP_URL = opt('--url', 'http://localhost:5199');
const CYCLES = Number(opt('--cycles', '3'));
const QUIET_MS = Number(opt('--quiet-ms', '3000'));
const HEIGHT = Number(opt('--height', '900000'));
const DPR = Number(opt('--dpr', '2'));
const LAYER = opt('--layer', '/src/layers/perimeters/index.js');
const JSON_OUT = opt('--json', null);
const CATALOG = argv.includes('--catalog');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MB = (bytes) => Math.round((bytes / 1048576) * 10) / 10;

/** Count WebGL buffers alive and their bytes, in `window.__glBuffers`. */
function countBuffers() {
  const stats = (window.__glBuffers = { count: 0, bytes: 0, changedAt: 0 });
  const sizes = new WeakMap();
  // The buffer last bound to each target, by context.
  const bound = new WeakMap();
  const contexts = [globalThis.WebGLRenderingContext];
  if (globalThis.WebGL2RenderingContext)
    contexts.push(globalThis.WebGL2RenderingContext);
  for (const Context of contexts) {
    const proto = Context.prototype;
    const bindBuffer = proto.bindBuffer;
    proto.bindBuffer = function (target, buffer) {
      let targets = bound.get(this);
      if (!targets) bound.set(this, (targets = new Map()));
      targets.set(target, buffer);
      return bindBuffer.apply(this, arguments);
    };
    const bufferData = proto.bufferData;
    proto.bufferData = function (target, data, usage, offset, length) {
      const buffer = bound.get(this)?.get(target) ?? null;
      if (buffer) {
        let bytes;
        if (typeof data === 'number') bytes = data;
        else if (ArrayBuffer.isView(data)) {
          const each = data.BYTES_PER_ELEMENT ?? 1;
          bytes = length
            ? length * each
            : data.byteLength - (offset ?? 0) * each;
        } else bytes = data?.byteLength ?? 0;
        const before = sizes.get(buffer);
        if (before === undefined) stats.count += 1;
        stats.bytes += bytes - (before ?? 0);
        sizes.set(buffer, bytes);
        stats.changedAt = performance.now();
      }
      return bufferData.apply(this, arguments);
    };
    const deleteBuffer = proto.deleteBuffer;
    proto.deleteBuffer = function (buffer) {
      const before = buffer ? sizes.get(buffer) : undefined;
      if (before !== undefined) {
        stats.count -= 1;
        stats.bytes -= before;
        sizes.delete(buffer);
        stats.changedAt = performance.now();
      }
      return deleteBuffer.apply(this, arguments);
    };
  }
}

/** The GPU process's footprint in bytes (RSS where `footprint` fails). */
function gpuProcessBytes(browserPid) {
  const rows = execFileSync('ps', ['-A', '-o', 'pid=,ppid=,rss=,command='], {
    encoding: 'utf8',
  })
    .split('\n')
    .map((line) => line.trim().match(/^(\d+)\s+(\d+)\s+(\d+)\s+(.*)$/))
    .filter(Boolean);
  const gpu = rows.find(
    ([, , ppid, , command]) =>
      Number(ppid) === browserPid && command.includes('--type=gpu-process'),
  );
  if (!gpu) return null;
  const pid = gpu[1];
  try {
    const out = execFileSync('footprint', ['-p', pid], {
      encoding: 'utf8',
      stdio: ['ignore', 'pipe', 'ignore'],
    });
    const m = out.match(/Footprint:\s+([\d.]+)\s+(KB|MB|GB)/i);
    if (m)
      return {
        kind: 'footprint',
        bytes:
          Number(m[1]) *
          { KB: 1024, MB: 1048576, GB: 1073741824 }[m[2].toUpperCase()],
      };
  } catch {
    /* RSS below */
  }
  return { kind: 'rss', bytes: Number(gpu[3]) * 1024 };
}

const browser = await puppeteer.launch({
  headless: 'new',
  protocolTimeout: 600_000,
  args: [
    ...(argv.includes('--no-sandbox') ? ['--no-sandbox'] : []),
    '--window-size=1440,900',
    '--use-angle=metal',
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
  ],
});

try {
  const page = await browser.newPage();
  page.on('pageerror', (e) =>
    console.error('[page]', JSON.stringify(String(e.message))),
  );
  page.on('console', (m) => {
    if (/qa-fire-perimeters|FirePerimeters\]/.test(m.text()))
      console.log('[console]', m.text().slice(0, 300));
  });
  await page.setViewport({
    width: 1440,
    height: 860,
    deviceScaleFactor: DPR,
  });
  await page.evaluateOnNewDocument(countBuffers);
  // Smart Layers off: they would turn the catalog's Fire Perimeters on over
  // the fires, beside the layer measured here.
  await page.evaluateOnNewDocument(() => {
    try {
      localStorage.setItem('gev:smart-layers:v1', '0');
    } catch {
      /* storage unavailable */
    }
  });
  const cdp = await page.createCDPSession();
  await cdp.send('Performance.enable');
  await page.goto(`${APP_URL}/?welcome=0`, {
    waitUntil: 'domcontentloaded',
    timeout: 120_000,
  });
  await page.waitForFunction(
    () =>
      window.__godsEyeView?.viewer &&
      window.__godsEyeView?.dataManager &&
      window.__gevQaRegisterLayer,
    { timeout: 120_000 },
  );
  await sleep(8000);
  await page.keyboard.press('Escape');
  await page.evaluate(async (height) => {
    const gev = window.__godsEyeView;
    const v = gev.viewer;
    v.camera.cancelFlight?.();
    for (const [id, entry] of gev.dataManager.layers)
      if (entry.enabled)
        try {
          await gev.dataManager.setEnabled(id, false, { origin: 'user' });
        } catch {
          /* left on */
        }
    v.camera.setView({
      destination: v.scene.globe.ellipsoid.cartographicToCartesian({
        longitude: (-114 * Math.PI) / 180,
        latitude: (40 * Math.PI) / 180,
        height,
      }),
      orientation: { heading: 0, pitch: -Math.PI / 2, roll: 0 },
    });
    // Frames keep coming, so ground primitives finish building.
    const frame = () => {
      v.scene.requestRender();
      requestAnimationFrame(frame);
    };
    requestAnimationFrame(frame);
  }, HEIGHT);

  const layerId = CATALOG
    ? 'fire-perimeters'
    : await page.evaluate(async (layerUrl) => {
        const { createFirePerimetersLayer } = await import(layerUrl);
        const { overlayHost } = await import('/src/app/layers/overlayHost.js');
        const { perimeterPeak, peakSnapshot } =
          await import('/scripts/fixtures/perimeterPeak.mjs');
        const peak = perimeterPeak();
        const layer = createFirePerimetersLayer({
          source: { getSnapshot: async () => peakSnapshot(peak, peak.start) },
          overlayHost,
        });
        layer.id = 'qa-fire-perimeters-release';
        const gev = window.__godsEyeView;
        return window.__gevQaRegisterLayer(gev.dataManager, layer);
      }, LAYER);

  /** Wait until no buffer changed for QUIET_MS, collect, and read. */
  async function read(label) {
    const deadline = Date.now() + 120_000;
    const since = await page.evaluate(() => performance.now());
    while (Date.now() < deadline) {
      const idle = await page.evaluate(
        (since) =>
          performance.now() - Math.max(since, window.__glBuffers.changedAt),
        since,
      );
      if (idle >= QUIET_MS) break;
      await sleep(250);
    }
    await cdp.send('HeapProfiler.collectGarbage');
    await sleep(300);
    const page_ = await page.evaluate(() => {
      const scene = window.__godsEyeView.viewer.scene;
      const count = (collection) => {
        let n = 0;
        for (let i = 0; i < collection.length; i++) {
          const p = collection.get(i);
          n += 1;
          if (typeof p?.get === 'function' && Number.isFinite(p.length))
            n += count(p);
        }
        return n;
      };
      return {
        buffers: window.__glBuffers.count,
        bufferBytes: window.__glBuffers.bytes,
        primitives: count(scene.primitives),
        groundPrimitives: count(scene.groundPrimitives),
      };
    });
    const { metrics } = await cdp.send('Performance.getMetrics');
    const heap = metrics.find((m) => m.name === 'JSHeapUsedSize')?.value ?? 0;
    const gpu = gpuProcessBytes(browser.process().pid);
    const row = { label, ...page_, heap, gpu: gpu?.bytes ?? null };
    console.log(
      `${label.padEnd(10)} buffers ${String(row.buffers).padStart(5)} / ${String(MB(row.bufferBytes)).padStart(6)} MB, primitives ${row.primitives}+${row.groundPrimitives} ground, JS heap ${MB(heap)} MB, GPU process ${gpu ? `${MB(gpu.bytes)} MB (${gpu.kind})` : 'n/a'}`,
    );
    return row;
  }

  const setEnabled = async (on) => {
    const done = await page.evaluate(
      (id, on) =>
        window.__godsEyeView.dataManager.setEnabled(id, on, {
          origin: 'user',
        }),
      layerId,
      on,
    );
    if (done === false) console.warn(`setEnabled(${on}) refused`);
  };

  const rows = [await read('baseline')];
  for (let i = 1; i <= CYCLES; i++) {
    await setEnabled(true);
    rows.push(await read(`on ${i}`));
    await setEnabled(false);
    rows.push(await read(`off ${i}`));
  }
  const base = rows[0];
  const lastOff = rows.at(-1);
  console.log(
    `after ${CYCLES} cycles, off vs baseline: buffers ${lastOff.buffers - base.buffers} (${MB(lastOff.bufferBytes - base.bufferBytes)} MB), primitives ${lastOff.primitives - base.primitives}+${lastOff.groundPrimitives - base.groundPrimitives} ground`,
  );
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify(rows, null, 2));
} finally {
  await browser.close();
}
