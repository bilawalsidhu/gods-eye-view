// The place-name build refuses a name that stands for two different places:
// Natural Earth's NAME_<LANG> often gives a sea the name of its island.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nameClashes } from '../../scripts/build-natural-earth-names.mjs';

const boxes = new Map([
  ['bali', [114.5, -8.8, 115.7, -8.1]],
  ['bali sea', [114.4, -9.1, 117.2, -6.9]],
  ['bristol bay', [-162.5, 56.5, -156.5, 59.0]],
  ['bristol channel', [-5.3, 51.1, -2.6, 51.7]],
  ['faroe islands', [-7.7, 61.4, -6.3, 62.4]],
  ['føroyar', [-7.6, 61.4, -6.3, 62.4]],
]);

test('a sea named like its island is a clash', () => {
  assert.deepEqual(
    nameClashes(boxes, { bali: 'Бали', 'bali sea': 'Бали' }, 'ru'),
    ['ru: "бали" names both "bali" and "bali sea"'],
  );
  assert.deepEqual(
    nameClashes(boxes, { bali: 'Бали', 'bali sea': 'море Бали' }, 'ru'),
    [],
  );
});

test('an untranslated name clashes with a translation that equals it', () => {
  assert.equal(nameClashes(boxes, { 'bali sea': 'Bali' }, 'sv').length, 1);
});

test('one outline under two spellings is one place', () => {
  assert.deepEqual(
    nameClashes(
      boxes,
      { 'faroe islands': 'Färöarna', føroyar: 'Färöarna' },
      'sv',
    ),
    [],
  );
});

test('a listed namesake shares a name in its language only', () => {
  const bristol = {
    'bristol bay': 'Бристольский залив',
    'bristol channel': 'Бристольский залив',
  };
  assert.deepEqual(nameClashes(boxes, bristol, 'ru'), []);
  assert.equal(nameClashes(boxes, bristol, 'uk').length, 1);
});
