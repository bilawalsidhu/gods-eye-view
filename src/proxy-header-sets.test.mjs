import test from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { admitSameSiteRequest } from './localRequestGate.mjs';

const base = { hostHeader: 'gev.example.com', protocol: 'https:', origin: 'https://gev.example.com', secFetchSite: 'same-origin', isTrustedProxy: true };
// Caddy 2.10+ reverse_proxy adds Via unconditionally and sets X-Forwarded-For/-Proto/-Host.
const caddyDefault = { via: '1.1 Caddy', 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https', 'x-forwarded-host': 'gev.example.com' };
// Values for the headers a recipe sets; any other header gets a placeholder the gate still sees.
const forwarded = { 'x-forwarded-for': '203.0.113.9', 'x-forwarded-proto': 'https' };

/** The one paragraph of `file` that gives the trusted-proxy recipes. */
function recipe(file) {
  const text = readFileSync(new URL(`../${file}`, import.meta.url), 'utf8');
  const paragraphs = text.split('\n').filter((line) => line.includes('GEV_TRUSTED_PROXY_IPS') && line.includes('header_up -'));
  assert.equal(paragraphs.length, 1, `${file} has one trusted-proxy recipe paragraph`);
  return paragraphs[0];
}

for (const file of ['README.md', 'SECURITY.md']) {
  test(`the Caddy recipe in ${file} yields a header set the trusted gate admits`, () => {
    const removed = [...recipe(file).matchAll(/header_up -([A-Za-z-]+)/g)].map((m) => m[1].toLowerCase());
    const headers = Object.fromEntries(Object.entries(caddyDefault).filter(([k]) => !removed.includes(k)));
    assert.deepEqual(admitSameSiteRequest({ ...base, proxyHeaders: headers }), { ok: true }, `${file} removes ${removed.join(', ')}`);
  });

  test(`the nginx recipe in ${file} yields a header set the trusted gate admits`, () => {
    const set = [...recipe(file).matchAll(/proxy_set_header ([A-Za-z-]+) /g)].map((m) => m[1].toLowerCase()).filter((name) => name !== 'host');
    assert.ok(set.includes('x-forwarded-proto'), `${file} has an nginx proxy_set_header recipe`);
    const headers = Object.fromEntries(set.map((name) => [name, forwarded[name] ?? 'recipe']));
    assert.deepEqual(admitSameSiteRequest({ ...base, proxyHeaders: headers }), { ok: true }, `${file} sets ${set.join(', ')}`);
  });
}

test('Caddy defaults are refused; without Via and X-Forwarded-Host they are admitted', () => {
  assert.equal(admitSameSiteRequest({ ...base, proxyHeaders: caddyDefault }).ok, false);
  const { via: _via, 'x-forwarded-host': _host, ...rest } = caddyDefault;
  assert.equal(admitSameSiteRequest({ ...base, proxyHeaders: rest }).ok, true);
});

test('a listed proxy may forward a request with neither Origin nor Sec-Fetch-Site', () => {
  assert.equal(admitSameSiteRequest({ hostHeader: 'gev.example.com', protocol: 'https:', isTrustedProxy: true, proxyHeaders: forwarded }).ok, true);
});
