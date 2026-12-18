import assert from 'node:assert/strict';
import { mock, test } from 'node:test';
import { HIDDEN_TILESET_TRIM_MS, cesiumMapEngine } from './mapEngine.js';

const tileset = () => ({
  show: true,
  trims: 0,
  destroyed: false,
  trimLoadedTiles() {
    this.trims++;
  },
  isDestroyed() {
    return this.destroyed;
  },
});

test('a tileset hidden for two minutes gives up its loaded tiles, once', (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setTimeout'] });
  const hidden = tileset();
  cesiumMapEngine.showTileset(hidden, false);
  assert.equal(hidden.show, false);
  mock.timers.tick(HIDDEN_TILESET_TRIM_MS - 1);
  // Hidden again (another stack switch) does not put the trim off.
  cesiumMapEngine.showTileset(hidden, false);
  assert.equal(hidden.trims, 0);
  mock.timers.tick(1);
  assert.equal(hidden.trims, 1);
  mock.timers.tick(HIDDEN_TILESET_TRIM_MS * 2);
  assert.equal(hidden.trims, 1);
});

test('a tileset shown again, or destroyed, before two minutes is not trimmed', (t) => {
  t.after(() => mock.timers.reset());
  mock.timers.enable({ apis: ['setTimeout'] });
  const back = tileset();
  cesiumMapEngine.showTileset(back, false);
  mock.timers.tick(HIDDEN_TILESET_TRIM_MS / 2);
  cesiumMapEngine.showTileset(back, true);
  assert.equal(back.show, true);
  mock.timers.tick(HIDDEN_TILESET_TRIM_MS);
  assert.equal(back.trims, 0);
  // Its next hiding starts a fresh two minutes.
  cesiumMapEngine.showTileset(back, false);
  mock.timers.tick(HIDDEN_TILESET_TRIM_MS - 1);
  assert.equal(back.trims, 0);
  mock.timers.tick(1);
  assert.equal(back.trims, 1);

  const gone = tileset();
  cesiumMapEngine.showTileset(gone, false);
  gone.destroyed = true;
  mock.timers.tick(HIDDEN_TILESET_TRIM_MS);
  assert.equal(gone.trims, 0);
});
