import test from 'node:test';
import assert from 'node:assert/strict';

import {
  HACKRF_GAIN_DEFAULTS,
  SDR_GAIN_DEFAULTS,
  SDR_GAIN_STORAGE_KEY,
  normalizeSdrGain,
  readHackrfGainSettings,
  readSdrGainSettings,
  tunerGainValue,
  writeHackrfGainSettings,
  writeSdrGainSettings,
} from './gain.js';
import { memoryStorage } from '../testSupport/memoryStorage.mjs';

test('AUTO hands gain to the tuner AGC; a step passes through', () => {
  assert.equal(tunerGainValue('auto'), null, 'AUTO hands gain to tuner AGC');
  assert.equal(tunerGainValue(20.7), 20.7);
});

test('requested gains normalize to AUTO or the nearest listed step', () => {
  assert.equal(normalizeSdrGain('AUTO'), 'auto');
  assert.equal(normalizeSdrGain('36.4'), 36.4);
  assert.equal(normalizeSdrGain(21), 20.7);
  assert.equal(normalizeSdrGain(100), 49.6);
  assert.equal(normalizeSdrGain(-3), 0);
  assert.equal(normalizeSdrGain('loud'), null);
  assert.equal(normalizeSdrGain(null), null);
});

test('per-mode gain persists in storage and survives unavailable storage', () => {
  const storage = memoryStorage();
  assert.deepEqual(readSdrGainSettings(storage), SDR_GAIN_DEFAULTS);
  assert.equal(writeSdrGainSettings(storage, { fm: 28, adsb: 'auto' }), true);
  assert.equal(
    storage.values.get(SDR_GAIN_STORAGE_KEY),
    '{"fm":28,"adsb":"auto"}',
  );
  assert.deepEqual(readSdrGainSettings(storage), { fm: 28, adsb: 'auto' });

  const corrupt = memoryStorage({ [SDR_GAIN_STORAGE_KEY]: '{not json' });
  assert.deepEqual(readSdrGainSettings(corrupt), SDR_GAIN_DEFAULTS);
  const throwing = {
    getItem() {
      throw new Error('blocked');
    },
    setItem() {
      throw new Error('blocked');
    },
  };
  assert.deepEqual(readSdrGainSettings(throwing), SDR_GAIN_DEFAULTS);
  assert.equal(writeSdrGainSettings(throwing, SDR_GAIN_DEFAULTS), false);
  assert.deepEqual(readSdrGainSettings(null), SDR_GAIN_DEFAULTS);
});

test('HackRF gain settings are read and saved under their own key', () => {
  const hackrfKey = 'gev:sdr:hackrf:gain:v1';
  const storage = memoryStorage({
    [hackrfKey]: '{"lna":"0","vga":21,"amp":false}',
  });
  const gain = readHackrfGainSettings(storage);
  assert.deepEqual(gain, { lna: 0, vga: 16, amp: false });
  assert.ok(Object.isFrozen(gain));
  assert.deepEqual(readHackrfGainSettings(null), HACKRF_GAIN_DEFAULTS);
  writeHackrfGainSettings(storage, { lna: 24, vga: 0, amp: true });
  assert.equal(storage.values.get(hackrfKey), '{"lna":24,"vga":0,"amp":true}');
});

test('a stored ADS-B gain wins over the 28.0 dB default', () => {
  const storage = memoryStorage({
    [SDR_GAIN_STORAGE_KEY]: JSON.stringify({ fm: 'auto', adsb: 20.7 }),
  });
  assert.deepEqual(readSdrGainSettings(storage), { fm: 'auto', adsb: 20.7 });
  const onlyFm = memoryStorage({
    [SDR_GAIN_STORAGE_KEY]: JSON.stringify({ fm: 36.4 }),
  });
  assert.deepEqual(readSdrGainSettings(onlyFm), { fm: 36.4, adsb: 28.0 });
});
