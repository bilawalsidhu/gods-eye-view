// The Japanese bike-station counts must not claim renting or returning is
// allowed: the card shows them next to the "not renting/returning" warnings.
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale, t } from '../i18n/index.js';
import { describeEntity } from './entityContext.js';

function card(record) {
  const d = describeEntity({}, { layerId: 'bikeshare', record: { name: 'Station A', lat: 35.68, lon: 139.76, capacity: 10, installed: true, ...record } });
  const fact = (field) => d.facts.find((f) => f.field === field);
  return { bikes: t(fact('bikesAvailable').label), docks: t(fact('docksAvailable').label), warnings: d.warningWords.map((w) => t(w.text)) };
}

test('ja: bike and dock counts beside a stop warning do not claim the service is open', () => {
  setLocale('ja');
  try {
    const renting = card({ bikesAvailable: 7, docksAvailable: 3, renting: false, returning: true });
    assert.deepEqual(renting.warnings, [t('Not renting')]);
    assert.doesNotMatch(renting.bikes, /可/, `bikes label "${renting.bikes}" beside "${renting.warnings[0]}"`);
    const returning = card({ bikesAvailable: 7, docksAvailable: 3, renting: true, returning: false });
    assert.deepEqual(returning.warnings, [t('Not returning')]);
    assert.doesNotMatch(returning.docks, /可/, `docks label "${returning.docks}" beside "${returning.warnings[0]}"`);
  } finally {
    setLocale('en');
  }
});
