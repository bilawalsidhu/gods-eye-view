// src/ui/rideFace.test.mjs — a card's entry button speaks the page's
// language: the built-in faces are worded, a provider's own face is kept.
import test from 'node:test';
import assert from 'node:assert/strict';
import { rideFaceFor } from './rideFace.js';
import { setLocale } from '../i18n/index.js';

test('the built-in entry faces follow the page language', async (t) => {
  t.after(() => setLocale('en'));
  assert.equal(rideFaceFor({ layerId: 'flights' }, null).label, 'Enter Cockpit');
  await setLocale('sv');
  assert.deepEqual(rideFaceFor({ layerId: 'flights' }, null), {
    icon: 'flight',
    label: 'Öppna cockpit',
  });
  assert.equal(rideFaceFor({ layerId: 'military' }, null).label, 'Öppna cockpit');
  assert.equal(rideFaceFor({ layerId: 'satellites' }, null).label, 'Omloppsvy');
  assert.equal(rideFaceFor({ layerId: 'ais-live-vessels' }, null).label, 'Bryggvy');
  assert.equal(rideFaceFor({ layerId: 'trains' }, null).label, 'Förarhyttsvy');
});

test("a provider's face is shown as it gave it", async (t) => {
  t.after(() => setLocale('en'));
  await setLocale('sv');
  const presence = {
    entryAvailable: true,
    entryLayerId: 'example-layer',
    entryId: 'a1',
    entryFace: { icon: 'tram', label: 'BOARD' },
  };
  const card = { layerId: 'example-layer', identity: { id: 'a1' } };
  assert.deepEqual(rideFaceFor(card, presence), { icon: 'tram', label: 'BOARD' });
});
