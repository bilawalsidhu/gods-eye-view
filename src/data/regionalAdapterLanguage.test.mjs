import test from 'node:test';
import assert from 'node:assert/strict';
import { configureApplicationServices } from '../services/application.js';
import { createApplicationRequestServices } from '../services/requests.js';
import { fetchRegionalBrief } from './regionalBrief.js';

test("StyleManager's default regional adapter passes the page language on as lang", async (t) => {
  const urls = [];
  const service = createApplicationRequestServices({
    endpoints: { regional: '/custom/region' },
    fetchImpl: async (url) => {
      urls.push(String(url));
      return new Response(JSON.stringify({ status: 'ready' }), {
        headers: { 'content-type': 'application/json' },
      });
    },
  });
  const seen = [];
  const release = configureApplicationServices({
    regional: {
      getBrief: (lat, lon, options) => {
        seen.push(options);
        return service.regional.getBrief(lat, lon, options);
      },
    },
  });
  t.after(release);
  const signal = new AbortController().signal;
  await fetchRegionalBrief(30, -97, { signal, language: 'sv' });
  assert.equal(seen[0].signal, signal);
  assert.equal(seen[0].language, 'sv');
  assert.match(urls[0], /&lang=sv$/);
});
