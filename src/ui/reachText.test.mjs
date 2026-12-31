/** A flight-time area's place is found in its name, whatever language made it. */
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../i18n/index.js';
import { LOCALES } from '../i18n/locale.js';
import { reachPlace, reachTitle, reachView } from './reachText.js';

test('the place is found in an automatic name made in any language, whole or cut, and not in a renamed one', (t) => {
  t.after(() => setLocale('en'));
  const place = '37.78, -122.44';
  const reaches = [45, 60, 90].flatMap((minutes) =>
    [false, true].map((roundTrip) => ({
      place,
      minutes,
      roundTrip,
      by: 'jetliner',
    })),
  );
  const names = LOCALES.flatMap((locale) => {
    setLocale(locale);
    return reaches.map((reach) => ({ reach, name: reachTitle(reach) }));
  });
  for (const locale of ['en', 'ar', 'he', 'ja']) {
    setLocale(locale);
    for (const { reach, name } of names)
      for (const kept of [name, name.slice(0, -5)])
        assert.equal(reachPlace(kept, reachView(reach)), place, kept);
    for (const own of [place, `${place} · West`, `${place} · Zone 45`, 'West'])
      assert.equal(reachPlace(own, reachView(reaches[0])), '', own);
  }
});
