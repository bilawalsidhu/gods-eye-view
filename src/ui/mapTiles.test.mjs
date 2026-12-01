// src/ui/mapTiles.test.mjs — the card maps' tiles use the same Web
// Mercator position as the rest of the app (stories' thumbnails).
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  cardImagery,
  pinMap,
  legacyPinMap,
  setCardImagery,
  TILE_MAX_LAT,
  tileBlock,
} from './mapTiles.js';
import { ESRI_PLACES_TILES, ESRI_TILES } from '../maps/attribution.js';
import { tilePosition } from '../stories/thumbs.js';

test('the tile block centres on the shared Web Mercator position, to the edge of the map', () => {
  for (const [lat, lon, zoom] of [
    [30.2672, -97.7431, 13],
    [-33.86, 151.21, 9],
    [85.04, 0, 10],
    [-85.04, 179.99, 10],
  ]) {
    const { x, y } = tilePosition(lon, lat, zoom);
    const block = tileBlock(lat, lon, zoom);
    const centre = block.find(
      (tile) =>
        tile.left <= 0 && tile.left > -256 && tile.top <= 0 && tile.top > -256,
    );
    assert.equal(
      centre?.key,
      `${zoom}/${Math.floor(x)}/${Math.floor(y)}`,
      `${lat}, ${lon}`,
    );
  }
  // Near the pole the map's own limit (85.0511°) holds, not a rounder 85°.
  const near = pinMap(85.04, 0, 10);
  const centre = tileBlock(near.lat, near.lon, near.zoom).find(
    (tile) =>
      tile.left <= 0 && tile.left > -256 && tile.top <= 0 && tile.top > -256,
  );
  assert.equal(centre?.key, '10/512/0');
});

test('pin maps retain both tile limits and reject polar positions', () => {
  for (const sign of [-1, 1]) {
    const edge = sign * TILE_MAX_LAT;
    assert.equal(pinMap(edge, 10)?.lat, edge);
    const outside = sign * (TILE_MAX_LAT + 0.000001);
    assert.equal(pinMap(outside, 10), null);
    assert.equal(legacyPinMap(`card-map:13/${outside}/10`), null);
  }
});

test('card imagery is Esri with its place names until the map sources name other, or none', () => {
  const esri = cardImagery();
  assert.equal(esri.tiles, ESRI_TILES);
  assert.equal(esri.labels, ESRI_PLACES_TILES);
  const releaseCustom = setCardImagery({
    tiles: 'https://imagery.example/{z}/{y}/{x}.jpg',
    credit: 'Example',
  });
  const custom = cardImagery();
  assert.equal(custom.tiles, 'https://imagery.example/{z}/{y}/{x}.jpg');
  assert.equal(custom.labels, null, 'no Esri place names');
  assert.equal(custom.creditFull, 'Example');
  assert.equal(custom.labelsCredit, 'Example');
  assert.equal(custom.labelsCreditFull, 'Example');
  assert.ok(Object.isFrozen(custom));
  assert.throws(() => setCardImagery({}), TypeError);
  assert.throws(() => setCardImagery({ tiles: 1 }), TypeError);
  assert.equal(cardImagery(), custom);
  const releaseNone = setCardImagery(null);
  assert.equal(cardImagery(), null);
  releaseCustom();
  assert.equal(cardImagery(), null, 'a release once replaced changes nothing');
  releaseNone();
  assert.equal(cardImagery(), esri);
  const releaseDefault = setCardImagery(undefined);
  assert.equal(cardImagery(), esri);
  releaseDefault();
  assert.equal(cardImagery(), esri);
});
