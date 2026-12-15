import assert from 'node:assert/strict';
import test from 'node:test';
import { setLocale } from '../i18n/index.js';
import { preloadPlaceNames } from '../ui/placeNames.js';
import { presentResult } from './resultDisplay.js';

const title = (scope) =>
  presentResult('analyst_query', {
    ok: true,
    count: 3,
    complete: true,
    partial: false,
    feedState: 'nominal',
    unanswered: [],
    scopeLabel: scope,
    display: { scope: `${scope} · Natural Earth`, areaLevel: 'natural' },
    coverage: { layersQueried: [{ layerKey: 'flights', source: 'OpenSky' }] },
    items: [],
  }).display;

async function inLocale(locale, fn) {
  setLocale(locale);
  try {
    await preloadPlaceNames();
    return await fn();
  } finally {
    setLocale('en');
  }
}

test('zh-CN: place names are in simplified characters', async () => {
  const cases = [
    ['Bay of Bengal', '孟加拉湾'],
    ['Gulf of Finland', '芬兰湾'],
    ['Strait of Gibraltar', '直布罗陀海峡'],
    ['Alaska Peninsula', '阿拉斯加半岛'],
  ];
  for (const [name, simplified] of cases) {
    const { title: t } = await inLocale('zh-CN', () => title(`over ${name}`));
    assert.ok(t.includes(simplified), `${name}: ${t}`);
  }
});
