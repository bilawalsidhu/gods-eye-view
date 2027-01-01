// Which AIS feed Live Vessels reads: the AIS_PROVIDER setting and the keyless
// default. Pure: every case passes its own environment, so nothing here
// touches process.env or the network.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import {
  OPENWATERS_ANONYMOUS_AREA_SQ_DEG,
  OPENWATERS_TOKEN_AREA_SQ_DEG,
  resolveAisProvider,
} from './ais-provider.js';

test('with no setting, Live Vessels reads Open Waters without a key', () => {
  for (const setting of [undefined, '', 'auto', ' Auto ']) {
    const provider = resolveAisProvider({ AIS_PROVIDER: setting });
    assert.equal(provider.id, 'openwaters', String(setting));
    assert.equal(provider.label, 'Open Waters');
    assert.equal(provider.configError, null);
    assert.equal(provider.token, '');
    assert.equal(provider.maxAreaSqDeg, OPENWATERS_ANONYMOUS_AREA_SQ_DEG);
  }
});

test('an Open Waters token allows a larger area', () => {
  const provider = resolveAisProvider({ OPENWATERS_API_TOKEN: ' ow-token ' });
  assert.equal(provider.token, 'ow-token');
  assert.equal(provider.maxAreaSqDeg, OPENWATERS_TOKEN_AREA_SQ_DEG);
});

test('a leftover AISStream key does not pick the closed service', () => {
  assert.equal(
    resolveAisProvider({ AISSTREAM_API_KEY: 'existing' }).id,
    'openwaters',
  );
});

test('AIS_PROVIDER overrides the default, ignoring case and spaces', () => {
  const provider = resolveAisProvider({ AIS_PROVIDER: ' Digitraffic ' });
  assert.equal(provider.id, 'digitraffic');
  assert.equal(provider.regional, true, 'it covers Finland and the Baltic');
  assert.equal(provider.configError, null);
});

test('AISStream itself is refused; a compatible server is not', () => {
  const closed = resolveAisProvider({
    AIS_PROVIDER: 'aisstream',
    AISSTREAM_API_KEY: 'existing',
  });
  assert.equal(closed.id, 'aisstream');
  assert.match(closed.configError, /closed on 31 Dec 2026/);
  assert.match(closed.configError, /AISSTREAM_URL/);
  const compatible = resolveAisProvider({
    AIS_PROVIDER: 'AISSTREAM',
    AISSTREAM_URL: 'wss://ais.example.org/v0/stream',
  });
  assert.equal(compatible.configError, null);
});

test('a provider the setting does not name is a configuration error, not a silent fallback', () => {
  const provider = resolveAisProvider({ AIS_PROVIDER: 'marinetraffic' });
  assert.equal(provider.id, null, 'nothing connects');
  assert.match(provider.configError, /AIS_PROVIDER "marinetraffic"/);
  for (const name of ['digitraffic', 'openwaters', 'aisstream'])
    assert.match(provider.configError, new RegExp(name));
});
