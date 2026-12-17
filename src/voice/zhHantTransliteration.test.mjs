// Traditional Chinese place names preserve the transliteration characters 里, 布 and 托.
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = (locale) =>
  JSON.parse(
    readFileSync(
      new URL(
        `../data/local_data/natural_earth/names/${locale}.json`,
        import.meta.url,
      ),
      'utf8',
    ),
  ).names;

test('zh-Hant: 里/布/托 in zh-CN never become 裡/佈/託', () => {
  const cn = read('zh-CN');
  const hant = read('zh-Hant');
  // OVERRIDES keeps 裡海 for the Caspian on purpose.
  const bad = Object.entries(hant).filter(
    ([key, value]) =>
      !key.startsWith('caspian') &&
      [...value].some((ch, i) => {
        const src = [...(cn[key] || '')][i];
        return (
          (ch === '裡' && src === '里') ||
          (ch === '佈' && src === '布') ||
          (ch === '託' && src === '托')
        );
      }),
  );
  assert.deepEqual(
    bad.map(([k, v]) => `${k}=${v}`),
    [],
  );
});
