import assert from 'node:assert/strict';
import test from 'node:test';
import * as Cesium from 'cesium';
import { hookProvider } from './imagery.js';
import { globeMapEngine } from '../../maps/globeEngine.js';

const flush = () => new Promise((r) => setImmediate(r));

// Visible fetchTile requests (Esri, keyless default) must not take every
// global scheduler slot: a throttled request to another, idle host (a 3D
// tile, the terrain pre-load) has to stay admissible.
test('visible fetchTile requests on one host leave room for a throttled request to another host', async () => {
  Cesium.RequestScheduler.clearForSpecs();
  const spec = globeMapEngine.imagery.esri();
  const base = new Cesium.UrlTemplateImageryProvider({
    url: 'https://a.test/{z}/{y}/{x}',
    maximumLevel: 23,
  });
  let started = 0;
  const hooked = hookProvider(
    base,
    {
      ...spec,
      url: 'https://a.test/{z}/{y}/{x}',
      fetchTile: () => {
        started += 1;
        return new Promise(() => {});
      },
    },
    {
      started() {},
      settled() {},
      retrySoon() {},
      laterFrame: () => new Promise(() => {}),
      signals: new Set(),
      requests: new Set(),
    },
  );
  // 50 visible requests, as ImageryLayer makes them.
  for (let i = 0; i < 50; i += 1) {
    const r = new Cesium.Request({
      throttle: false,
      throttleByServer: true,
      type: Cesium.RequestType.IMAGERY,
    });
    hooked.requestImage(i, 0, 8, r)?.catch(() => {});
  }
  await flush();
  let ran = false;
  const other = new Cesium.Request({
    url: 'https://b.test/t/1',
    throttle: true,
    throttleByServer: true,
    type: Cesium.RequestType.TILES3D,
    requestFunction: () => {
      ran = true;
      return Promise.resolve();
    },
  });
  const issued = Cesium.RequestScheduler.request(other);
  Cesium.RequestScheduler.update();
  await flush();
  const hostFull = !Cesium.RequestScheduler.serverHasOpenSlots(
    Cesium.RequestScheduler.getServerKey('https://a.test/8/0/0'),
  );
  Cesium.RequestScheduler.clearForSpecs();
  assert.equal(
    started,
    Cesium.RequestScheduler.maximumRequestsPerServer,
    `visible a.test transfers started: ${started}`,
  );
  assert.equal(hostFull, true, 'the visible requests hold every a.test slot');
  assert.notEqual(issued, undefined, 'the b.test request was declined');
  assert.equal(ran, true);
});
