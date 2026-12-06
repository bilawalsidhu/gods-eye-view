import assert from 'node:assert/strict';
import test from 'node:test';
import { bindRenderer } from '../render/rendererOf.js';
import { fakeCameraPort } from '../testSupport/fakeCameraPort.mjs';
import { createGeocodePlaceService } from '../tools/places.js';
import { composeCatalog, coreTools } from '../tools/index.js';
import { viewBounds } from './viewBounds.js';

const AUSTIN = { lat: 30.27, lon: -97.74, height: 3000 };
const LAS_VEGAS = { lat: 36.2, lon: -115.12, height: 3000 };

function viewerAt(pose, viewRectangle = null) {
  const camera = fakeCameraPort({ pose, viewRectangle });
  const viewer = {};
  const binding = bindRenderer(viewer, { camera: camera.port });
  return { viewer, camera, binding };
}

test('the view box is the view rectangle, else a box around the camera', (t) => {
  const { viewer, camera, binding } = viewerAt(AUSTIN, {
    west: -97.85,
    south: 30.2,
    east: -97.7,
    north: 30.32,
  });
  t.after(() => binding?.dispose?.());
  assert.equal(viewBounds(viewer), '30.2000,-97.8500|30.3200,-97.7000');
  // A tilted view with the horizon in frame has no rectangle.
  camera.setViewRectangle(null);
  const [south, north] = viewBounds(viewer)
    .split('|')
    .map((corner) => corner.split(',').map(Number));
  assert.ok(south[0] < AUSTIN.lat && north[0] > AUSTIN.lat);
  assert.ok(south[1] < AUSTIN.lon && north[1] > AUSTIN.lon);
  assert.ok(north[0] - south[0] < 1, 'a box of a few tens of km');
  assert.equal(viewBounds({}), null);
});

test('each plan_route lookup uses the view at the moment of the call', async (t) => {
  const { viewer, camera, binding } = viewerAt(AUSTIN);
  t.after(() => binding?.dispose?.());
  const requests = [];
  const places = createGeocodePlaceService({
    bounds: () => viewBounds(viewer),
    fetchImpl: async (url) => {
      const asked = new URL(url, 'http://app.test');
      requests.push(asked.searchParams.get('bounds'));
      return Response.json({
        results: [
          {
            formatted_address: asked.searchParams.get('q'),
            geometry: { location: { lat: 30.27, lng: -97.77 } },
          },
        ],
      });
    },
  });
  const catalog = composeCatalog({
    tools: coreTools,
    services: {
      places,
      routing: {
        route: async (points) => ({
          ok: true,
          distanceM: 2400,
          durationS: 1800,
          geometry: points.map(({ lon, lat }) => [lon, lat]),
        }),
      },
    },
  });
  const route = {
    from: { place: 'Texas State Capitol' },
    to: { place: 'Zilker Park' },
    mode: 'walk',
  };
  await catalog.call('plan_route', route);
  const overAustin = requests.slice();
  assert.equal(overAustin.length, 2);
  assert.ok(overAustin.every((box) => box && box.startsWith('30.')));
  // The camera moves: the same names are looked up again, near the new view.
  camera.setPose(LAS_VEGAS);
  await catalog.call('plan_route', route);
  assert.equal(requests.length, 4);
  assert.ok(requests.slice(2).every((box) => box.startsWith('36.')));
});
