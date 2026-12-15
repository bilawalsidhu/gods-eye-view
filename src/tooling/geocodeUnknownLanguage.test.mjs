import test from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import {
  createNominatimGate,
  createGateStateStore,
  PUBLIC_NOMINATIM_SEARCH,
} from '../../server/providers/regional/nominatimGate.js';
import { createNominatimSearchProvider } from '../../server/providers/regional/place.js';

const PUBLIC = {
  endpoint: PUBLIC_NOMINATIM_SEARCH,
  isPublic: true,
  dailyCap: 50,
};
const json = (v) =>
  new Response(JSON.stringify(v), {
    status: 200,
    headers: { 'Content-Type': 'application/json' },
  });
function clock(start = Date.UTC(2026, 8, 28, 12)) {
  let t = start;
  return {
    now: () => t,
    sleep: async (ms) => {
      t += ms;
    },
  };
}
function publicGate(t, options) {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-tmp-final1-'));
  t.after(() => fs.rmSync(dir, { recursive: true, force: true }));
  return createNominatimGate({
    ...options,
    settings: PUBLIC,
    usage: createGateStateStore({ file: path.join(dir, 'state.json') }),
  });
}
const hit = [
  {
    lat: '63.17',
    lon: '14.63',
    display_name: 'Östersund, Jämtland County, Sweden',
    address: { country: 'Sweden' },
    type: 'city',
    class: 'place',
  },
];

test('well-formed unknown tags share the English cache entry', async (t) => {
  const calls = [];
  const fetchImpl = async (url) => {
    calls.push(String(url));
    return json(hit);
  };
  const search = createNominatimSearchProvider({
    gate: publicGate(t, { fetchImpl, ...clock() }),
  });
  await search('Östersund', null);
  await search('Östersund', null, { language: 'zz' });
  await search('Östersund', null, { language: 'xx' });
  await search('Östersund', null, { language: 'en' });
  await search('Östersund', null, { language: 'zh-CN' });
  const langs = calls.map((u) =>
    new URL(u).searchParams.get('accept-language'),
  );
  // Unknown tags are documented to fall back to English (cached answer).
  assert.deepEqual(langs, ['en', 'zh-CN,en']);
});
