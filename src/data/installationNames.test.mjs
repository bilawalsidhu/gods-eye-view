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
  assert.equal(
    installationShownName(
      { ...site, localNames: { ...site.localNames, 'zh-CN': '地区名称' } },
      'zh-CN',
    ),
    '地区名称',
  );
  assert.equal(installationShownName(site, 'zh-Hant'), '巴拉德空軍基地');
  assert.equal(installationShownName(site, 'en'), 'Balad Air Base');
});

test('Chinese falls back from its script to the plain zh name', () => {
  const plain = { ...site, localNames: { en: 'Balad Air Base', zh: '巴拉德' } };
  assert.equal(installationShownName(plain, 'zh-CN'), '巴拉德');
  assert.equal(installationShownName(plain, 'zh-Hant'), '巴拉德');
});

test('without a matching language or script, a site uses its data name', () => {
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
});

test('the kept name keys cover English and every shipped language, and no other', () => {
  for (const language of ['en', ...LOCALES, 'zh-Hans', 'zh'])
    assert.ok(installationNameLanguages.includes(language), language);
  assert.equal(installationNameLanguages.includes('ko'), false);
});

test('a mapped name already in the UI language’s script is kept before English', () => {
  const balad = {
    name: 'Balad Air Base',
    originalName: 'قاعدة بلد الجوية',
    localNames: { en: 'Balad Air Base' },
  };
  assert.equal(installationShownName(balad, 'ar'), 'قاعدة بلد الجوية');
  assert.equal(installationShownName(balad, 'ru'), 'Balad Air Base');
  assert.equal(installationShownName(balad, 'en'), 'Balad Air Base');
  const buchel = {
    name: 'Büchel Air Base',
    originalName: 'Fliegerhorst Büchel',
    localNames: { en: 'Büchel Air Base' },
  };
  assert.equal(installationShownName(buchel, 'de'), 'Fliegerhorst Büchel');
  const iruma = {
    name: 'Iruma Air Base',
    originalName: '入間基地',
    localNames: { en: 'Iruma Air Base' },
  };
  for (const locale of ['ja', 'zh-CN', 'zh-Hant'])
    assert.equal(installationShownName(iruma, locale), '入間基地');
  // Kana is Japanese, not Chinese: a mostly Katakana name stays for ja only.
  const zama = {
    name: 'Camp Zama',
    originalName: 'キャンプ座間',
    localNames: { en: 'Camp Zama' },
  };
  assert.equal(installationShownName(zama, 'ja'), 'キャンプ座間');
  for (const locale of ['zh-CN', 'zh-Hant'])
    assert.equal(installationShownName(zama, locale), 'Camp Zama', locale);
  // A name in the UI language still comes first.
  assert.equal(
    installationShownName(
      {
        ...buchel,
        localNames: { en: 'Büchel Air Base', de: 'Fliegerplatz Büchel' },
      },
      'de',
    ),
    'Fliegerplatz Büchel',
  );
  // Most letters decide: a Latin code inside an Arabic name keeps it Arabic.
  assert.equal(
    installationShownName(
      {
        name: 'K2 Air Base',
        originalName: 'قاعدة K2',
        localNames: { en: 'K2 Air Base' },
      },
      'ar',
    ),
    'قاعدة K2',
  );
});

test('every shipped locale keeps a mapped name written in its own script', () => {
  const latin = 'Fliegerhorst Büchel';
  const cyrillic = 'Авиабаза Балбасово';
  const hanKana = '入間基地';
  const SAMPLES = {
    en: latin,
    de: latin,
    es: latin,
    fr: latin,
    it: latin,
    pt: latin,
    sv: latin,
    tr: latin,
    ar: 'قاعدة بلد الجوية',
    he: 'רמת דוד',
    ru: cyrillic,
    uk: cyrillic,
    ja: hanKana,
    'zh-CN': hanKana,
    'zh-Hant': hanKana,
  };
  for (const locale of LOCALES) {
    assert.ok(SAMPLES[locale], `${locale} has a script sample`);
    const site = {
      name: 'Data name',
      originalName: SAMPLES[locale],
      localNames: {},
    };
    assert.equal(installationShownName(site, locale), SAMPLES[locale], locale);
  }
});
