#!/usr/bin/env node
/**
 * Real-app regression: the wheel zooms with an over-depth icon under the
 * centre of the canvas. Start a dev server (`npm run dev`), then run this
 * file with QA_BASE_URL set to it.
 *
 * Below 150 km Cesium sizes a zoom step from the depth it picks at the canvas
 * centre. An icon drawn over depth must leave nothing there for that pick, or
 * the camera takes the icon (a metre away, on the near plane) for the ground
 * and stops zooming.
 */
import assert from 'node:assert/strict';
import puppeteer from 'puppeteer';

const origin = process.env.QA_BASE_URL || 'http://localhost:4173';
const CAMERA_HEIGHT_M = 15_000;
const browser = await puppeteer.launch({
  headless: true,
  args: [
    '--no-sandbox',
    ...(process.platform === 'darwin'
      ? ['--use-angle=metal', '--enable-gpu']
      : [
          '--use-gl=angle',
          '--use-angle=swiftshader',
          '--enable-unsafe-swiftshader',
        ]),
  ],
  protocolTimeout: 120_000,
});
const errors = [];
try {
  const page = await browser.newPage();
  page.on('pageerror', (error) => errors.push(error.message));
  const viewport = { width: 1200, height: 800 };
  await page.setViewport(viewport);
  await page.goto(`${origin}/?welcome=0`, { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(
    () =>
      window.__godsEyeView?.viewer &&
      window.__godsEyeView.viewer.scene.screenSpaceCameraController
        .enableInputs &&
      document.getElementById('loading-screen')?.classList.contains('hidden'),
    { timeout: 90_000 },
  );
  const setup = await page.evaluate(async (cameraHeight) => {
    const C = await import('/node_modules/cesium/Build/Cesium/index.js');
    const { drawOf } = await import('/src/render/rendererOf.js');
    const viewer = window.__godsEyeView.viewer;
    const scene = viewer.scene;
    viewer.camera.cancelFlight();
    viewer.trackedEntity = undefined;
    // Explicit real renders make each gesture independent of host frame rate.
    viewer.useDefaultRenderLoop = false;
    const controller = scene.screenSpaceCameraController;
    controller.inertiaZoom = 0;
    controller.inertiaSpin = 0;
    const lon = -30;
    const lat = 40; // open Atlantic: nothing else of the app's draws here
    const icons = drawOf(viewer).icons({ id: 'qa-zoom-under-icon' });
    const surfaceIcons = drawOf(viewer).icons({
      id: 'qa-zoom-under-surface-icon',
      drawOrder: -1,
    });
    // Elevated 5 km above sea level under the 15 km camera so any PickDepth
    // leak onto the icon produces a 5,000 m error vs the 15,000 m ground.
    const item = {
      id: 'qa-icon',
      pos: C.Cartesian3.fromDegrees(lon, lat, 5_000),
      // Held in place on the GPU, as a live aircraft or vessel icon is.
      motion: { kind: 'hold', courseDeg: 0 },
      image: `data:image/svg+xml;charset=utf-8,${encodeURIComponent(
        '<svg xmlns="http://www.w3.org/2000/svg" width="64" height="64"><rect width="64" height="64" fill="#f0f"/></svg>',
      )}`,
      size: [64, 64],
      disableDepthTest: Infinity,
    };
    const centre = () =>
      new C.Cartesian2(
        scene.canvas.clientWidth / 2,
        scene.canvas.clientHeight / 2,
      );
    const frame = () => {
      scene.requestRender();
      viewer.render();
    };
    const qa = {
      height: () => viewer.camera.positionCartographic.height,
      setIcon(shown, surface = false) {
        icons.set(shown && !surface ? [item] : []);
        surfaceIcons.set(shown && surface ? [item] : []);
      },
      reset() {
        viewer.camera.cancelFlight();
        viewer.camera.lookAtTransform(C.Matrix4.IDENTITY);
        viewer.camera.setView({
          destination: C.Cartesian3.fromDegrees(lon, lat, cameraHeight),
          orientation: { heading: 0, pitch: -C.Math.PI_OVER_TWO, roll: 0 },
        });
        frame();
      },
      async frames(count) {
        for (let i = 0; i < count; i++) {
          frame();
          await new Promise((resolve) => setTimeout(resolve, 0));
        }
        return qa.height();
      },
      /** Whether the icon is what a click at the canvas centre picks. */
      iconAtCentre() {
        const picked = scene.pick(centre());
        return JSON.stringify(picked?.id ?? null).includes('qa-icon');
      },
      /** Metres from the camera to what the depth pick finds at the centre. */
      centreDepthM() {
        frame();
        const point = scene.pickPositionWorldCoordinates(centre());
        return point
          ? C.Cartesian3.distance(point, viewer.camera.positionWC)
          : null;
      },
      /**
       * Pick the icon, then immediately call pickPositionWorldCoordinates with
       * NO intervening render frame: verifies scene.pick does not write icon
       * depth into globeDepth / PickDepth.
       */
      pickThenDepthM() {
        frame();
        const picked = scene.pick(centre());
        const hitIcon = JSON.stringify(picked?.id ?? null).includes('qa-icon');
        const point = scene.pickPositionWorldCoordinates(centre());
        return {
          hitIcon,
          depthM: point
            ? C.Cartesian3.distance(point, viewer.camera.positionWC)
            : null,
        };
      },
    };
    window.__zoomUnderIconQa = qa;
    const gl = scene.context._gl;
    const debug = gl.getExtension('WEBGL_debug_renderer_info');
    return {
      renderer: gl.getParameter(
        debug ? debug.UNMASKED_RENDERER_WEBGL : gl.RENDERER,
      ),
      logDepth: scene.logarithmicDepthBuffer,
      pickPosition: scene.pickPositionSupported,
    };
  }, CAMERA_HEIGHT_M);
  console.log(
    `[INFO] WebGL renderer: ${setup.renderer}; log depth ${setup.logDepth}`,
  );
  assert.ok(setup.pickPosition, 'the context must support depth picks');

  const qa = (method, ...args) =>
    page.evaluate(
      (name, rest) => window.__zoomUnderIconQa[name](...rest),
      method,
      args,
    );
  const x = viewport.width / 2;
  const y = viewport.height / 2;
  await page.mouse.move(x, y);
  /** Wheel `deltaY` at the canvas centre, then the settled camera height. */
  const wheel = async (deltaY) => {
    await qa('reset');
    await page.evaluate(
      ({ x, y, deltaY }) => {
        window.__godsEyeView.viewer.canvas.dispatchEvent(
          new WheelEvent('wheel', {
            deltaY,
            clientX: x,
            clientY: y,
            bubbles: true,
            cancelable: true,
          }),
        );
      },
      { x, y, deltaY },
    );
    return qa('frames', 40);
  };

  // The ground alone: what the icon must not change.
  await qa('setIcon', false);
  await qa('reset');
  await qa('frames', 10);
  const groundDepth = await qa('centreDepthM');
  const groundIn = await wheel(-600);
  const groundOut = await wheel(600);
  console.log(
    `[INFO] no icon: centre depth ${groundDepth?.toFixed(1)} m, wheel in to ${groundIn.toFixed(0)} m, out to ${groundOut.toFixed(0)} m`,
  );
  assert.ok(
    groundDepth !== null && Math.abs(groundDepth - CAMERA_HEIGHT_M) < 500,
    `control: ground depth pick must find ocean surface near ${CAMERA_HEIGHT_M} m (got ${groundDepth})`,
  );
  assert.ok(groundIn < CAMERA_HEIGHT_M * 0.95, 'control: wheel in zooms in');
  assert.ok(groundOut > CAMERA_HEIGHT_M * 1.05, 'control: wheel out zooms out');

  for (const [label, surface] of [
    ['overlay (drawOrder 0)', false],
    ['surface (drawOrder -1)', true],
  ]) {
    await qa('setIcon', true, surface);
    await qa('reset');
    await page.waitForFunction(
      async () => {
        await window.__zoomUnderIconQa.frames(1);
        return window.__zoomUnderIconQa.iconAtCentre();
      },
      { timeout: 30_000 },
    );
    console.log(`[PASS] ${label}: icon draws under the canvas centre`);

    const depth = await qa('centreDepthM');
    const afterPick = await qa('pickThenDepthM');
    const zoomedIn = await wheel(-600);
    const zoomedOut = await wheel(600);
    console.log(
      `[INFO] ${label}: depth pick ${depth === null ? 'null' : `${depth.toFixed(3)} m`} (after pick: ${afterPick.depthM === null ? 'null' : `${afterPick.depthM.toFixed(3)} m`}, ground ${groundDepth.toFixed(3)} m), wheel in to ${zoomedIn.toFixed(0)} m, out to ${zoomedOut.toFixed(0)} m`,
    );
    if (surface) {
      assert.ok(
        depth !== null && Math.abs(depth - groundDepth) < 10,
        `${label}: depth pick must preserve underlying ground (${depth} m vs ground ${groundDepth} m)`,
      );
      assert.ok(
        afterPick.depthM !== null &&
          Math.abs(afterPick.depthM - groundDepth) < 10,
        `${label}: uncached pickPosition immediately after scene.pick must still match ground (${afterPick.depthM} m vs ground ${groundDepth} m)`,
      );
    } else {
      assert.ok(
        depth === null || Math.abs(depth - groundDepth) < 10,
        `${label}: depth pick must return null or ground, never the elevated icon (${depth} m vs ground ${groundDepth} m)`,
      );
      assert.ok(
        afterPick.depthM === null ||
          Math.abs(afterPick.depthM - groundDepth) < 10,
        `${label}: uncached pickPosition after scene.pick must not return the elevated icon (${afterPick.depthM} m vs ground ${groundDepth} m)`,
      );
    }
    assert.ok(afterPick.hitIcon, `${label}: click pick hits icon`);
    console.log(
      `[PASS] ${label}: depth pick ignores the elevated icon before and after scene.pick`,
    );
    assert.ok(
      zoomedIn < CAMERA_HEIGHT_M * 0.95,
      `${label}: wheel in must zoom in under an icon (height ${zoomedIn.toFixed(1)} m)`,
    );
    assert.ok(
      zoomedOut > CAMERA_HEIGHT_M * 1.05,
      `${label}: wheel out must zoom out under an icon (height ${zoomedOut.toFixed(1)} m)`,
    );
    assert.ok(await qa('iconAtCentre'), `${label}: icon still picks by click`);
  }

  assert.deepEqual(errors, [], 'no JavaScript page errors');
  console.log('[PASS] no JavaScript page errors');
} finally {
  await browser.close();
}
