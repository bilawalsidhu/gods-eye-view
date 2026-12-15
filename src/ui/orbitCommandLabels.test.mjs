// The Orbit camera command used to be named "Orbitar" (es, pt),
// "Rotera runt målet" (sv), "Вращать камеру" (ru), "Обертати камеру" (uk) and
// "دوران حول الهدف" (ar); typing that name ran it. After the catalog turned
// 'Orbit' into the noun ("Órbita", "Omloppsbana", "Орбита", "Орбіта", "المدار"),
// the old name goes to place search.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { createOmnibar } from './omnibarRows.js';

for (const [locale, text] of [
  ['es', 'Orbitar'],
  ['pt', 'Orbitar'],
  ['sv', 'Rotera runt målet'],
  ['ru', 'Вращать камеру'],
  ['uk', 'Обертати камеру'],
  ['ar', 'دوران حول الهدف'],
]) {
  test(`${locale}: "${text}" still runs the orbit camera command`, () => {
    setLocale(locale);
    const { rows, defaultIndex } = createOmnibar({ layers: [] }).rows(text, {
      places: [],
    });
    const row = rows[defaultIndex];
    assert.equal(row?.kind, 'plan', JSON.stringify(row?.label));
    assert.equal(row.named, true);
    assert.deepEqual(row.steps[0].args, { motion: 'orbit', mode: 'continuous' });
  });
}
