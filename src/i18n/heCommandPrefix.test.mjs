// The Hebrew hints show the Omnibar command prefix ">" in RTL text. A bare
// U+003E there is mirrored by the bidi algorithm and drawn as "<", so it must
// be isolated with U+200E (LRM) on both sides, as the Arabic catalog does.
import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale, t } from './index.js';

const KEYS = [
  'Press / to search places, live flights, ships or > commands.',
  'Search places, layers, flights… or ask GEV  ·  > for commands',
];

for (const key of KEYS) {
  test(`he keeps the > command prefix left-to-right: ${key}`, () => {
    setLocale('he');
    const text = t(key);
    const at = text.indexOf('>');
    assert.notEqual(at, -1, text);
    assert.equal(text[at - 1], '‎', `no LRM before >: ${JSON.stringify(text)}`);
    assert.equal(text[at + 1], '‎', `no LRM after >: ${JSON.stringify(text)}`);
  });
}
