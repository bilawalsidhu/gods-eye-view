import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../i18n/index.js';
import { vesselFacts, vesselTypeLabel } from './vesselFacts.js';

test('uk SAR label for a helicopter with unknown detailed type does not call it an airplane', () => {
  setLocale('uk');
  const facts = vesselFacts({ mmsi: '31937', type: 'Unknown', typeBroad: 'Helicopter' });
  const label = vesselTypeLabel(facts);
  setLocale('en');
  assert.doesNotMatch(label, /літак/i);
});
