#!/usr/bin/env node
/**
 * The AR view on an emulated phone: Chrome's own fake camera, position and
 * motion sensors, so the page runs unchanged. Start a dev server, then run
 * this file (QA_BASE_URL names another one).
 *
 * --shots <dir> also saves the globe and the AR view as PNG files;
 * --fps also prints frame rates, with the frame-rate cap off.
 */
import assert from 'node:assert/strict';
import path from 'node:path';
import puppeteer from 'puppeteer';

const origin = process.env.QA_BASE_URL || 'http://localhost:4173';
const args = process.argv.slice(2);
const shots = args.includes('--shots')
  ? args[args.indexOf('--shots') + 1]
  : null;
const PHONE = { latitude: 38.7, longitude: -9.1, accuracy: 10 };
const DEG = 180 / Math.PI;
const VIEWPORT = {
  width: 390,
  height: 844,
  deviceScaleFactor: 2,
  isMobile: true,
  hasTouch: true,
};

const browser = await puppeteer.launch({
  headless: true,
  args: [
    '--no-sandbox',
    '--use-fake-device-for-media-stream',
    '--use-fake-ui-for-media-stream',
    ...(process.platform === 'darwin'
      ? ['--use-angle=metal', '--enable-gpu']
      : ['--use-gl=angle', '--use-angle=swiftshader']),
  ],
  protocolTimeout: 120_000,
});
const errors = [];
try {
  const context = browser.defaultBrowserContext();
  await context.overridePermissions(new URL(origin).origin, [
    'geolocation',
    'camera',
    'accelerometer',
    'gyroscope',
    'magnetometer',
  ]);
  const page = await browser.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  await page.setViewport(VIEWPORT);
  await page.setGeolocation(PHONE);
  await page.evaluateOnNewDocument(() => {
    localStorage.setItem('godsEyeView.frameRate', '0');
  });
  const sensors = await page.createCDPSession();
  const hold = (alpha, beta, gamma = 0) =>
    sensors.send('DeviceOrientation.setDeviceOrientationOverride', {
      alpha,
      beta,
      gamma,
    });
  await page.goto(`${origin}/?welcome=0&lang=en`, {
    waitUntil: 'domcontentloaded',
  });
  await page.waitForFunction(
    () =>
      window.__godsEyeView?.viewer &&
      document.getElementById('loading-screen')?.classList.contains('hidden'),
    { timeout: 90_000 },
  );
  await page.evaluate(async () => {
    const { dataManager } = window.__godsEyeView;
    for (const id of ['flights', 'satellites'])
      await dataManager.setEnabled(id, true, { origin: 'user' });
  });
  await new Promise((resolve) => setTimeout(resolve, 8000));

  const pose = () =>
    page.evaluate(() => {
      const { camera, imageryLayers } = window.__godsEyeView.viewer.scene;
      const at = camera.positionCartographic;
      return {
        lon: at.longitude,
        lat: at.latitude,
        height: at.height,
        heading: camera.heading,
        pitch: camera.pitch,
        fovy: camera.frustum.fovy,
        imagery: imageryLayers.length,
      };
    });
  /** Frames drawn a second while `turn` runs in the page on every frame. */
  const rate = async (name, turn) => {
    if (!args.includes('--fps')) return;
    const fps = await page.evaluate(async (step) => {
      const { scene } = window.__godsEyeView.viewer;
      const run = step ? new Function('scene', 'n', step) : () => {};
      let frames = 0;
      let n = 0;
      const off = scene.postRender.addEventListener(() => frames++);
      const start = performance.now();
      while (performance.now() - start < 5000) {
        run(scene, n++);
        await new Promise(requestAnimationFrame);
      }
      off();
      return (frames * 1000) / (performance.now() - start);
    }, turn);
    console.log(`fps ${name}: ${fps.toFixed(1)}`);
  };

  const before = await pose();
  if (shots) await page.screenshot({ path: path.join(shots, 'ar-before.png') });
  await rate('globe, camera moving', 'scene.camera.rotateRight(0.004)');
  await rate('globe, still view');
  await page.evaluate(({ lon, lat, height }) => {
    const { viewer } = window.__godsEyeView;
    viewer.camera.setView({
      destination: viewer.scene.globe.ellipsoid.cartographicToCartesian({
        longitude: lon,
        latitude: lat,
        height,
      }),
    });
  }, before);

  if (!(await page.$('#ar-view-btn'))) {
    assert.ok(args.includes('--fps'), 'the AR button is missing');
    console.log('No AR button here: only the globe was measured.');
  } else {
    await new Promise((resolve) => setTimeout(resolve, 1500));
    const start = await pose();
    const startLink = page.url();
    await hold(340, 105);
    // An open panel sets its own visibility; the AR view must still hide it.
    await page.evaluate(() =>
      document.getElementById('data-panel').classList.add('active'),
    );
    await page.click('#ar-view-btn');
    await page.waitForSelector('#ar-view input', { timeout: 30_000 });
    await new Promise((resolve) => setTimeout(resolve, 6000));

    const ar = await pose();
    assert.ok(Math.abs(ar.lat * DEG - PHONE.latitude) < 1e-4, 'at the phone');
    assert.ok(Math.abs(ar.lon * DEG - PHONE.longitude) < 1e-4, 'at the phone');
    assert.ok(Math.abs(ar.heading * DEG - 20) < 0.3, `looks 20° east of north`);
    assert.ok(Math.abs(ar.pitch * DEG - 15) < 0.3, 'looks 15° up');
    const drawn = await page.evaluate(() => {
      const video = document.getElementById('ar-camera');
      const shown = (id) =>
        getComputedStyle(document.getElementById(id)).visibility;
      return {
        playing: video.videoWidth > 0 && !video.paused,
        chrome: ['top-center-actions', 'title-bar', 'data-panel'].map(shown),
      };
    });
    assert.deepEqual(drawn, {
      playing: true,
      chrome: ['hidden', 'hidden', 'hidden'],
    });
    assert.equal(page.url(), startLink, 'the phone’s place is not in the link');
    if (shots)
      await page.screenshot({ path: path.join(shots, 'ar-after.png') });

    // The panel stays clear of the map's credits on every shape of screen.
    for (const [width, height] of [
      [820, 1180],
      [844, 390],
      [390, 844],
    ]) {
      await page.setViewport({ ...VIEWPORT, width, height });
      await new Promise((resolve) => setTimeout(resolve, 1500));
      const [credits, panel] = await page.evaluate(() =>
        ['gev-credits', 'ar-view'].map((id) =>
          document.getElementById(id).getBoundingClientRect().toJSON(),
        ),
      );
      assert.ok(credits.height > 0, 'the credits show');
      assert.ok(
        panel.bottom <= credits.top ||
          panel.top >= credits.bottom ||
          panel.left >= credits.right ||
          panel.right <= credits.left,
        `${width}×${height}: the panel is over the credits`,
      );
    }

    await rate('AR, still phone');
    let angle = 340;
    const timer = setInterval(() => void hold((angle += 0.5) % 360, 105), 16);
    await rate('AR, turning phone');
    clearInterval(timer);

    await page.keyboard.press('Escape');
    await new Promise((resolve) => setTimeout(resolve, 2500));
    const after = await pose();
    for (const [key, value] of Object.entries(start))
      assert.ok(Math.abs(after[key] - value) < 1e-3, `${key} is back`);
    assert.equal(await page.$('#ar-camera'), null, 'the video is gone');
    assert.equal(page.url(), startLink, 'the link is as it was');
    console.log('AR view: entered, aimed, hid the interface and went back.');
  }
  assert.deepEqual(errors, []);
} finally {
  await browser.close();
}
