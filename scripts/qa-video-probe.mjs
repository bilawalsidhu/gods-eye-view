// Temporary probe: runs globe.imagery.video many times in one page and prints
// what each run's video and frames looked like.
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { spawn } from 'node:child_process';
import puppeteer from 'puppeteer';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const N = Number(process.env.PROBE_RUNS ?? 30);
const LOAD = Number(process.env.PROBE_LOAD ?? 0);
const ONLY = (process.env.PROBE_ONLY ?? 'globe.imagery.video').split(',');

const { createServer } = await import('vite');
const server = await createServer({
  root: ROOT,
  configFile: path.join(ROOT, 'vite.config.js'),
  server: { port: 5289, strictPort: true, host: '127.0.0.1', hmr: false },
  logLevel: 'warn',
});
await server.listen();
const browser = await puppeteer.launch({
  headless: true,
  executablePath:
    process.env.PUPPETEER_EXECUTABLE_PATH || (await puppeteer.executablePath()),
  defaultViewport: { width: 1280, height: 800 },
  protocolTimeout: 30 * 60_000,
  args: ['--no-sandbox', '--use-gl=angle', '--use-angle=swiftshader'],
});
const hogs = [];
let fails = 0;
try {
  const page = await browser.newPage();
  await page.goto('http://127.0.0.1:5289/dev/conformance/', { waitUntil: 'load' });
  await page.waitForFunction(() => window.conformance?.runLogic, { timeout: 120_000 });
  for (let k = 0; k < LOAD; k++)
    hogs.push(spawn('node', ['-e', 'for(;;){}'], { stdio: 'ignore' }));
  for (let run = 0; run < N; run++) {
    // Each run on a fresh page: the check's video is the page's first, as in CI.
    await page.goto('http://127.0.0.1:5289/dev/conformance/', { waitUntil: 'load' });
    await page.waitForFunction(() => window.conformance?.runLogic, { timeout: 120_000 });
    const out = await page.evaluate(async (only) => {
      const report = await window.conformance.runLogic('cesium', { only });
      return { report, diag: globalThis.__vcheck };
    }, ONLY);
    const f = out.report.failures.map((x) => `${x.id}: ${x.detail}`);
    if (f.length) fails++;
    const d = out.diag ?? {};
    const ticks = d.ticks ?? [];
    console.log(
      JSON.stringify({
        run,
        load: LOAD,
        result: f.length ? f : 'pass',
        mime: d.mime,
        firstTick: ticks[0],
        maxTick: Math.max(...ticks),
        nTicks: ticks.length,
        blocks: d.blocks,
        probe: d.probe,
        samples: d.samples,
      }),
    );
  }
} finally {
  for (const h of hogs) h.kill();
  await browser.close();
  await server.close();
}
console.log(`PROBE: ${fails} of ${N} runs failed (load ${LOAD})`);
