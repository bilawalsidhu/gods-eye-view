import test from 'node:test';
import assert from 'node:assert/strict';
import { createDefaultMapSources } from './defaultSources.js';

const photorealOf = (registry) =>
  registry.sources.find((source) => source.descriptor.id === 'photoreal');

/** A map engine that records what the photoreal source asks of it. */
function engineDouble() {
  const calls = [];
  return {
    calls,
    showTileset: (tileset, shown) => calls.push(['show', tileset, shown]),
    release: (value) => calls.push(['release', value]),
  };
}

test('Google 3D is as before without a load for later, and a start tileset wins', () => {
  const keyless = photorealOf(createDefaultMapSources());
  assert.equal(keyless.available, false);
  assert.equal('createTileset' in keyless, false);
  const tileset = { id: 'start' };
  const started = createDefaultMapSources({
    googleTileset: tileset,
    loadPhotoreal: () => assert.fail('the start tileset is used'),
  });
  const source = photorealOf(started);
  assert.equal(source.available, true);
  assert.equal(source.tileset, tileset);
  assert.equal('createTileset' in source, false);
  assert.equal(started.defaultId, 'photoreal');
  assert.equal(started.recoveryId, 'photoreal');
});

test('a start that left Google 3D out offers it, loaded only when chosen and hidden until shown', async () => {
  const tileset = { id: 'google' };
  let loads = 0;
  const engine = engineDouble();
  const registry = createDefaultMapSources({
    loadPhotoreal: async (...args) => {
      loads += 1;
      assert.deepEqual(args, []);
      return { tileset, route: 'google', errors: [] };
    },
    engine,
  });
  assert.equal(registry.defaultId, 'esri-imagery');
  assert.equal(registry.unknownId, 'photoreal');
  assert.equal(registry.recoveryId, null, 'a failed switch never loads it');
  const source = photorealOf(registry);
  assert.equal(source.available, true);
  assert.equal(source.tileset, null);
  assert.equal(loads, 0, 'nothing loads before it is chosen');
  const signal = new AbortController().signal;
  assert.equal(await source.createTileset({ signal }), tileset);
  assert.equal(loads, 1);
  assert.deepEqual(engine.calls, [['show', tileset, false]]);
});

test('a load that brings no tileset rejects with the reason the chip gives', async (t) => {
  const warned = [];
  t.mock.method(console, 'warn', (...args) => warned.push(args));
  const cause = new Error('quota');
  const keyed = photorealOf(
    createDefaultMapSources({
      googleApiKey: 'key',
      loadPhotoreal: async () => ({
        tileset: null,
        route: 'none',
        errors: [cause],
      }),
      engine: engineDouble(),
    }),
  );
  await assert.rejects(keyed.createTileset(), (error) => {
    assert.equal(error.message, keyed.unavailableReason());
    assert.equal(error.cause, cause);
    return true;
  });
  assert.match(keyed.unavailableReason(), /unavailable/);
  assert.deepEqual(warned, [
    ['[MapStack] Google 3D Tiles unavailable:', cause],
  ]);
  // Session tokens only (no key, no ion token): the keyless reason.
  const tokens = photorealOf(
    createDefaultMapSources({
      loadPhotoreal: async () => undefined,
      engine: engineDouble(),
    }),
  );
  await assert.rejects(tokens.createTileset(), {
    message: tokens.unavailableReason(),
  });
  assert.equal(warned.length, 1, 'no cause, nothing more to tell');
});

test('no load starts for a map stack that is gone, and one that lands after is released', async () => {
  const engine = engineDouble();
  let loads = 0;
  let finish;
  const tileset = { id: 'late' };
  const source = photorealOf(
    createDefaultMapSources({
      loadPhotoreal: () => {
        loads += 1;
        return new Promise((done) => {
          finish = done;
        });
      },
      engine,
    }),
  );
  const gone = new AbortController();
  gone.abort();
  await assert.rejects(source.createTileset({ signal: gone.signal }), {
    name: 'AbortError',
  });
  assert.equal(loads, 0);
  const leaving = new AbortController();
  const loading = source.createTileset({ signal: leaving.signal });
  leaving.abort();
  finish({ tileset, route: 'google', errors: [] });
  await assert.rejects(loading, { name: 'AbortError' });
  assert.equal(loads, 1);
  assert.deepEqual(engine.calls, [['release', tileset]]);
});
