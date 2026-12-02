import test from 'node:test';
import assert from 'node:assert/strict';
import {
  installationNameLanguages,
  installationShownName,
} from './installationNames.js';
import { LOCALES } from '../i18n/shippedLocales.js';

const site = {
  name: 'Balad Air Base',
  originalName: 'قاعدة بلد الجوية',
  localNames: {
    en: 'Balad Air Base',
    ru: 'Авиабаза Балад',
    pt: 'Base Aérea de Balad',
    'zh-Hans': '巴拉德空军基地',
    'zh-Hant': '巴拉德空軍基地',
    zh: '巴拉德',
  },
};

test('each UI language reads its own OSM name key first', () => {
  assert.equal(installationShownName(site, 'ru'), 'Авиабаза Балад');
  assert.equal(installationShownName(site, 'pt'), 'Base Aérea de Balad');
  assert.equal(installationShownName(site, 'zh-CN'), '巴拉德空军基地');
  assert.equal(installationShownName(site, 'zh-Hant'), '巴拉德空軍基地');
  assert.equal(installationShownName(site, 'en'), 'Balad Air Base');
});

test('Chinese falls back from its script to the plain zh name', () => {
  const plain = { ...site, localNames: { en: 'Balad Air Base', zh: '巴拉德' } };
  assert.equal(installationShownName(plain, 'zh-CN'), '巴拉德');
  assert.equal(installationShownName(plain, 'zh-Hant'), '巴拉德');
});

test('without a name in the UI language: English, then the original, then the class', () => {
  assert.equal(installationShownName(site, 'de'), 'Balad Air Base');
  const noEnglish = {
    name: 'پادگان',
    originalName: 'پادگان',
    localNames: { ru: 'Казарма' },
  };
  assert.equal(installationShownName(noEnglish, 'de'), 'پادگان');
  assert.equal(installationShownName(noEnglish, 'ru'), 'Казарма');
  const unnamed = { name: 'Firing range', originalName: null, localNames: {} };
  assert.equal(installationShownName(unnamed, 'ar'), 'Firing range');
  // Sites from the names pack or a place search carry only a name.
  assert.equal(installationShownName({ name: 'Camp X' }, 'ru'), 'Camp X');
  assert.equal(installationShownName(null, 'ru'), '');
});

test('the kept name keys are English and the shipped languages only', () => {
  assert.deepEqual(
    [...installationNameLanguages].sort(),
    [
      'ar',
      'de',
      'en',
      'es',
      'fr',
      'he',
      'it',
      'ja',
      'pt',
      'ru',
      'sv',
      'uk',
      'zh',
      'zh-Hans',
      'zh-Hant',
    ].sort(),
  );
  // With no names by language every locale shows the data name.
  for (const locale of LOCALES)
    assert.equal(
      installationShownName({ name: 'x', localNames: {} }, locale),
      'x',
    );
});
