// Which AIS feed Live Vessels reads: the AIS_PROVIDER setting, the keyless
// default, and the Open Waters configuration checks. Pure: every case passes
// its own environment, so nothing here touches process.env or the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  AISSTREAM_SHUTDOWN_MS,
  OPENWATERS_DEFAULT_MAX_AREA_SQ_DEG,
  OPENWATERS_URL,
  boundingBoxAreaSqDeg,
  resolveAisProvider,
} from './ais-provider.js';

const BALTIC_BOX = '[[[53,12],[63,30]]]'; // 10 x 18 = 180 sq deg
const WIDE_BOX = '[[[40,0],[60,30]]]'; // 20 x 30 = 600 sq deg
const OPEN_WATERS = {
  AIS_PROVIDER: 'openwaters',
  OPENWATERS_API_TOKEN: 'ow-token',
  OPENWATERS_BOUNDING_BOXES: '[[[59,10],[61,12]]]',
};

test('with no setting and no key, Live Vessels reads Digitraffic', () => {
  const provider = resolveAisProvider({});
  assert.equal(provider.id, 'digitraffic');
  assert.equal(provider.label, 'Digitraffic');
  assert.equal(
    provider.regional,
    true,
    'its coverage is Finland and the Baltic',
  );
  assert.equal(provider.configError, null);
});

test('an existing AISStream key keeps Live Vessels on AISStream until it shuts down', () => {
  const provider = resolveAisProvider(
    { AISSTREAM_API_KEY: 'existing' },
    AISSTREAM_SHUTDOWN_MS - 1,
  );
  assert.equal(provider.id, 'aisstream');
  assert.equal(provider.label, 'AISStream');
  assert.equal(provider.regional, false);
});

test('once AISStream has shut down, a leftover key no longer picks it', () => {
  assert.equal(AISSTREAM_SHUTDOWN_MS, Date.parse('2027-01-01T00:00:00Z'));
  const key = { AISSTREAM_API_KEY: 'existing' };
  for (const setting of [undefined, '', 'auto'])
    assert.equal(
      resolveAisProvider(
        { ...key, AIS_PROVIDER: setting },
        AISSTREAM_SHUTDOWN_MS,
      ).id,
      'digitraffic',
      String(setting),
    );
  assert.equal(
    resolveAisProvider(
      { ...key, AIS_PROVIDER: 'aisstream' },
      AISSTREAM_SHUTDOWN_MS,
    ).id,
    'aisstream',
    'naming it still wins',
  );
});

test('AIS_PROVIDER overrides the default, ignoring case and spaces', () => {
  const key = { AISSTREAM_API_KEY: 'existing' };
  assert.equal(
    resolveAisProvider({ ...key, AIS_PROVIDER: ' Digitraffic ' }).id,
    'digitraffic',
    'a key does not pull a chosen provider back to AISStream',
  );
  assert.equal(
    resolveAisProvider({ AIS_PROVIDER: 'AISSTREAM' }).id,
    'aisstream',
  );
  assert.equal(
    resolveAisProvider(
      { AIS_PROVIDER: 'auto', ...key },
      AISSTREAM_SHUTDOWN_MS - 1,
    ).id,
    'aisstream',
  );
  assert.equal(resolveAisProvider({ AIS_PROVIDER: '' }).id, 'digitraffic');
});

test('a provider the setting does not name is a configuration error, not a silent fallback', () => {
  const provider = resolveAisProvider({ AIS_PROVIDER: 'marinetraffic' });
  assert.equal(provider.id, null, 'nothing connects');
  assert.match(provider.configError, /AIS_PROVIDER/);
  assert.match(provider.configError, /"marinetraffic"/);
  for (const name of ['digitraffic', 'openwaters', 'aisstream'])
    assert.match(provider.configError, new RegExp(name));
});

test('Open Waters with a token and a box inside the cap connects to its stream', () => {
  const provider = resolveAisProvider(OPEN_WATERS);
  assert.equal(provider.id, 'openwaters');
  assert.equal(provider.label, 'Open Waters');
  assert.equal(provider.configError, null);
  assert.equal(provider.url, OPENWATERS_URL);
  assert.equal(provider.apiKey, 'ow-token');
  assert.deepEqual(provider.boundingBoxes, [
    [
      [59, 10],
      [61, 12],
    ],
  ]);
});

test('Open Waters never borrows the AISStream key', () => {
  const provider = resolveAisProvider({
    ...OPEN_WATERS,
    OPENWATERS_API_TOKEN: undefined,
    AISSTREAM_API_KEY: 'aisstream-key',
  });
  assert.match(provider.configError, /OPENWATERS_API_TOKEN/);
  assert.equal(
    provider.apiKey,
    undefined,
    'a key for one host is never sent to another',
  );
});

test('Open Waters refuses a box over the area cap before connecting', () => {
  const provider = resolveAisProvider({
    ...OPEN_WATERS,
    OPENWATERS_BOUNDING_BOXES: WIDE_BOX,
  });
  assert.equal(provider.id, 'openwaters');
  assert.match(provider.configError, /600 sq/);
  assert.match(provider.configError, /400 sq/, 'names the cap it is held to');
  assert.match(provider.configError, /OPENWATERS_BOUNDING_BOXES/);
  assert.equal(OPENWATERS_DEFAULT_MAX_AREA_SQ_DEG, 400);
});

test('the area cap is read from the environment', () => {
  assert.match(
    resolveAisProvider({
      ...OPEN_WATERS,
      OPENWATERS_BOUNDING_BOXES: BALTIC_BOX,
      OPENWATERS_MAX_AREA_SQ_DEG: '100',
    }).configError,
    /180 sq.*100 sq/,
    'a smaller cap refuses a box the default cap accepts',
  );
  assert.equal(
    resolveAisProvider({
      ...OPEN_WATERS,
      OPENWATERS_BOUNDING_BOXES: WIDE_BOX,
      OPENWATERS_MAX_AREA_SQ_DEG: '1000',
    }).configError,
    null,
    'a plan with a larger cap accepts the box the default cap refuses',
  );
  assert.match(
    resolveAisProvider({ ...OPEN_WATERS, OPENWATERS_MAX_AREA_SQ_DEG: 'lots' })
      .configError,
    /OPENWATERS_MAX_AREA_SQ_DEG/,
  );
});

test('every box counts toward the cap, so two boxes cannot slip past it', () => {
  const each = '[[50,0],[60,21]]'; // 210 sq deg, inside the cap on its own
  assert.equal(
    resolveAisProvider({
      ...OPEN_WATERS,
      OPENWATERS_BOUNDING_BOXES: `[${each}]`,
    }).configError,
    null,
  );
  assert.match(
    resolveAisProvider({
      ...OPEN_WATERS,
      OPENWATERS_BOUNDING_BOXES: `[${each},[[60,0],[70,21]]]`,
    }).configError,
    /420 sq/,
  );
});

test('Open Waters without a box asks for one instead of subscribing to the world', () => {
  const provider = resolveAisProvider({
    ...OPEN_WATERS,
    OPENWATERS_BOUNDING_BOXES: undefined,
  });
  assert.match(provider.configError, /OPENWATERS_BOUNDING_BOXES/);
});

test('a box that is not a list of [lat,lon] corners is a configuration error', () => {
  for (const bad of [
    'not json',
    '{}',
    '[]',
    '[[[59,10]]]',
    '[[[95,10],[96,12]]]',
    '[[["a",1],[2,3]]]',
  ]) {
    const provider = resolveAisProvider({
      ...OPEN_WATERS,
      OPENWATERS_BOUNDING_BOXES: bad,
    });
    assert.match(provider.configError, /OPENWATERS_BOUNDING_BOXES/, bad);
  }
});

test('the stream address can be redirected for tests, as AISSTREAM_URL can', () => {
  assert.equal(
    resolveAisProvider({ ...OPEN_WATERS, OPENWATERS_URL: 'ws://127.0.0.1:9' })
      .url,
    'ws://127.0.0.1:9',
  );
});

test('a box covers its corners in either order, and nothing when it is flat', () => {
  assert.equal(
    boundingBoxAreaSqDeg([
      [
        [61, 12],
        [59, 10],
      ],
    ]),
    4,
  );
  assert.equal(
    boundingBoxAreaSqDeg([
      [
        [59, 10],
        [59, 12],
      ],
    ]),
    0,
  );
});
