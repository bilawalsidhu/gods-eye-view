#!/usr/bin/env node
/**
 * qa-perimeters-release.mjs — the WebGL buffers and scene primitives the
 * Fire Perimeters layer leaves after each turn off, over a few on/off
 * cycles, on Cesium.
 *
 *   GOOGLE_MAPS_API_KEY= CESIUM_ION_TOKEN= npm run dev -- --port 5199
 *   node scripts/qa-perimeters-release.mjs --url http://localhost:5199
 *
 * The layer serves the synthetic peak day (scripts/fixtures/perimeterPeak.mjs)
 * and is registered through `__gevQaRegisterLayer`, so the data manager
 * turns it on and off as it does a catalog layer. A read waits until the
 * layer's primitives are ready and no WebGL buffer has changed for
 * `--quiet-ms`. A refused turn on or off, a read that times out, or a turn
 * on that draws nothing ends the run with exit code 1 and no result.
 *
 * Options:
 *   --cycles 3
 *   --height 900000  camera height, metres
 *   --no-ids         pieces without `pieces[].id`, drawn whole
 *   --catalog        the app's own Fire Perimeters layer and its live WFIGS
 *                    feed instead (needs the network; --no-ids is unused)
 *   --quiet-ms 3000
 *   --json out.json
 *   --no-sandbox     Chromium without its sandbox, where it cannot start with it
 */

import puppeteer from 'puppeteer';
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
const IDS = !argv.includes('--no-ids');
const JSON_OUT = opt('--json', null);
const CATALOG = argv.includes('--catalog');
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));
const MiB = (bytes) => Math.round((bytes / 1048576) * 10) / 10;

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

const browser = await puppeteer.launch({
  headless: 'new',
  protocolTimeout: 600_000,
  args: [
    ...(argv.includes('--no-sandbox') ? ['--no-sandbox'] : []),
    '--window-size=1440,900',
    ...(process.platform === 'darwin'
      ? ['--use-angle=metal']
      : ['--use-gl=angle', '--use-angle=swiftshader']),
    '--disable-backgrounding-occluded-windows',
    '--disable-renderer-backgrounding',
    '--disable-background-timer-throttling',
  ],
});

const rows = [];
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
    deviceScaleFactor: 2,
  });
  await page.evaluateOnNewDocument(countBuffers);
  // Smart Layers would turn Fire Perimeters back on over the fires between reads.
  await page.evaluateOnNewDocument(() => {
    try {
      localStorage.setItem('gev:smart-layers:v1', '0');
    } catch {
      /* storage unavailable */
    }
  });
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
  const left = await page.evaluate(async (height) => {
    const gev = window.__godsEyeView;
    const v = gev.viewer;
    v.camera.cancelFlight?.();
    const refused = [];
    for (const [id, entry] of gev.dataManager.layers)
      if (entry.enabled)
        try {
          if (
            (await gev.dataManager.setEnabled(id, false, {
              origin: 'user',
            })) === false
          )
            refused.push(id);
        } catch {
          refused.push(id);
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

    const all = (collection, out = []) => {
      for (let i = 0; i < collection.length; i++) {
        const p = collection.get(i);
        out.push(p);
        if (typeof p?.get === 'function' && Number.isFinite(p.length))
          all(p, out);
      }
      return out;
    };
    const primitives = () => [
      ...all(v.scene.primitives),
      ...all(v.scene.groundPrimitives),
    ];
    let before = new WeakSet();
    // The primitives there before a turn on are not the layer's.
    window.__qaMarkPrimitives = () => {
      before = new WeakSet(primitives());
    };
    window.__qaPrimitivesReady = () =>
      primitives().every((p) => before.has(p) || p?.ready !== false);
    return refused;
  }, HEIGHT);
  if (left.length) throw new Error(`could not turn off: ${left.join(', ')}`);

  const layerId = CATALOG
    ? 'fire-perimeters'
    : await page.evaluate(async (ids) => {
        const { createFirePerimetersLayer } =
          await import('/src/layers/perimeters/index.js');
        const { overlayHost } = await import('/src/app/layers/overlayHost.js');
        const { perimeterPeak, peakSnapshot } =
          await import('/scripts/fixtures/perimeterPeak.mjs');
        const peak = perimeterPeak();
        const layer = createFirePerimetersLayer({
          source: {
            getSnapshot: async () => peakSnapshot(peak, peak.start, { ids }),
          },
          overlayHost,
        });
        layer.id = 'qa-fire-perimeters-release';
        const gev = window.__godsEyeView;
        return window.__gevQaRegisterLayer(gev.dataManager, layer);
      }, IDS);

  async function read(label, { turnedOn = false } = {}) {
    const deadline = Date.now() + 120_000;
    let timedOut = false;
    if (turnedOn) {
      while (!(await page.evaluate(() => window.__qaPrimitivesReady()))) {
        if (Date.now() >= deadline) break;
        await sleep(250);
      }
      const remaining = deadline - Date.now();
      timedOut =
        remaining <= 0 ||
        !(await page.evaluate(
          (remaining) =>
            new Promise((resolve) => {
              const scene = window.__godsEyeView.viewer.scene;
              const off = scene.postRender.addEventListener(() => {
                clearTimeout(timer);
                off();
                resolve(true);
              });
              const timer = setTimeout(() => {
                off();
                resolve(false);
              }, remaining);
              scene.requestRender();
            }),
          remaining,
        ));
    }
    if (!timedOut) {
      const since = await page.evaluate(() => performance.now());
      while (true) {
        const idle = await page.evaluate(
          (since) =>
            performance.now() - Math.max(since, window.__glBuffers.changedAt),
          since,
        );
        if (idle >= QUIET_MS) break;
        if (Date.now() >= deadline) {
          timedOut = true;
          break;
        }
        await sleep(250);
      }
    }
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
    const row = { label, ...page_ };
    if (timedOut) row.timedOut = true;
    if (turnedOn && row.buffers <= base.buffers) row.noLoad = true;
    console.log(
      `${label.padEnd(10)} buffers ${String(row.buffers).padStart(5)} / ${String(MiB(row.bufferBytes)).padStart(6)} MiB, primitives ${row.primitives}+${row.groundPrimitives} ground${row.noLoad ? ' (no load)' : ''}${timedOut ? ' (timed out)' : ''}`,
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
    if (done === false) throw new Error(`setEnabled(${on}) refused`);
  };

  const base = await read('baseline');
  rows.push(base);
  for (let i = 1; i <= CYCLES; i++) {
    await page.evaluate(() => window.__qaMarkPrimitives());
    await setEnabled(true);
    rows.push(await read(`on ${i}`, { turnedOn: true }));
    await setEnabled(false);
    rows.push(await read(`off ${i}`));
  }
  const problems = [];
  for (const row of rows) {
    if (row.timedOut) problems.push(`${row.label} timed out`);
    if (row.noLoad)
      problems.push(`${row.label} draws nothing over the baseline`);
  }
  if (problems.length) {
    for (const reason of problems) console.error(`no result: ${reason}`);
    process.exitCode = 1;
  } else {
    const lastOff = rows.at(-1);
    console.log(
      `after ${CYCLES} cycles, off vs baseline: buffers ${lastOff.buffers - base.buffers} (${MiB(lastOff.bufferBytes - base.bufferBytes)} MiB), primitives ${lastOff.primitives - base.primitives}+${lastOff.groundPrimitives - base.groundPrimitives} ground`,
    );
  }
} finally {
  await browser.close();
  if (JSON_OUT) fs.writeFileSync(JSON_OUT, JSON.stringify(rows, null, 2));
}
