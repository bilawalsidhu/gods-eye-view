// The place-name build refuses a name that stands for two different places:
// Natural Earth's NAME_<LANG> often gives a sea the name of its island.
import test from 'node:test';
import assert from 'node:assert/strict';
import { nameClashes } from '../../scripts/build-natural-earth-names.mjs';

const boxes = new Map([
  ['bali', [114.5, -8.8, 115.7, -8.1]],
  ['bali sea', [114.4, -9.1, 117.2, -6.9]],
  ['melville i.', [130.4, -11.9, 131.5, -11.2]],
  ['melville island', [-117.6, 74.4, -105.6, 76.8]],
  ['faroe islands', [-7.7, 61.4, -6.3, 62.4]],
  ['føroyar', [-7.6, 61.4, -6.3, 62.4]],
  ['black hills', [-104.9, 43.4, -103.1, 44.8]],
  ['montenegro', [18.4, 41.9, 20.4, 43.5]],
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

test('listed namesakes share a name, in their languages only', () => {
  const melville = {
    'melville i.': 'Melvilleön',
    'melville island': 'Melvilleön',
  };
  assert.deepEqual(nameClashes(boxes, melville, 'sv'), []);
  const blackHills = { 'black hills': '黑山', montenegro: '黑山' };
  assert.deepEqual(nameClashes(boxes, blackHills, 'zh-CN'), []);
  assert.deepEqual(nameClashes(boxes, blackHills, 'zh-Hant'), []);
  assert.equal(nameClashes(boxes, blackHills, 'ja').length, 1);
});
