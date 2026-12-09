// The local MCP server's place lookup without a server geocoder.
import test from 'node:test';
import assert from 'node:assert/strict';
import { createLocalToolServices } from '../../server/mcp/services.js';

function services(photonUrl) {
  const asked = [];
  const { places } = createLocalToolServices({
    photonUrl,
    fetchImpl: async (input) => {
      const url = new URL(String(input));
      asked.push(url.host);
      if (url.pathname === '/api/geocode')
        return Response.json({ code: 'NOMINATIM_DISABLED' }, { status: 503 });
      return Response.json({
        features: [
          {
            type: 'Feature',
            geometry: { type: 'Point', coordinates: [2.3522, 48.8566] },
            properties: { name: 'Paris', country: 'France', type: 'city' },
          },
        ],
      });
    },
  });
  return { places, asked };
}

test('MCP place names go to the Photon the operator chose', async () => {
  const usual = services('https://photon.example.test/api/');
  const paris = await usual.places.resolve('Paris');
  assert.deepEqual(paris.point, { lat: 48.8566, lon: 2.3522 });
  assert.deepEqual(usual.asked, ['localhost:4173', 'photon.example.test']);
});

test('an empty PHOTON_URL keeps MCP place names on the app server', async () => {
  const off = services('');
  await assert.rejects(off.places.resolve('Paris'), /Geocode HTTP 503/);
  assert.deepEqual(off.asked, ['localhost:4173']);
});
