import test from 'node:test';
import assert from 'node:assert/strict';
import { admitSameSiteRequest, PROXY_SIGNALS } from './localRequestGate.mjs';
import { admitKeySetupRequest } from './keySetupCore.mjs';

const same = {
  hostHeader: 'localhost:4173',
  protocol: 'http:',
  origin: 'http://localhost:4173',
  secFetchSite: 'same-origin',
};

test('the honest same-origin browser request is admitted', () => {
  assert.equal(admitSameSiteRequest(same).ok, true);
});

test('a cross-site Origin is refused', () => {
  const r = admitSameSiteRequest({ ...same, origin: 'https://evil.example' });
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
});

test('an opaque Origin ("null") is refused even when Host would match', () => {
  const r = admitSameSiteRequest({ ...same, origin: 'null' });
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
});

test('Sec-Fetch-Site cross-site without an Origin is refused (the <img> case)', () => {
  const r = admitSameSiteRequest({
    hostHeader: 'localhost:4173',
    protocol: 'http:',
    secFetchSite: 'cross-site',
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
});

test('Sec-Fetch-Site same-site (cross-origin sibling) is refused', () => {
  const r = admitSameSiteRequest({
    ...same,
    origin: 'http://localhost:4173',
    secFetchSite: 'same-site',
  });
  assert.equal(r.ok, false, 'same-site is not same-origin');
  assert.equal(r.status, 403);
});

test('a reverse-proxy signal header is refused', () => {
  for (const header of ['x-forwarded-for', 'forwarded', 'via', 'cf-connecting-ip', 'cf-ray', 'x-real-ip', 'x-forwarded-host', 'x-forwarded-port', 'x-forwarded-proto']) {
    const r = admitSameSiteRequest({ ...same, proxyHeaders: { [header]: 'anything' } });
    assert.equal(r.ok, false, `${header} present → refused`);
  }
  // An empty forwarding header is not a proxy signal.
  assert.equal(admitSameSiteRequest({ ...same, proxyHeaders: { 'x-forwarded-for': '' } }).ok, true);
});

test('same-origin Origin with Sec-Fetch-Site same-origin is admitted', () => {
  assert.equal(admitSameSiteRequest(same).ok, true);
});

test('no Origin and no Sec-Fetch headers (curl / Node harness) is admitted', () => {
  const r = admitSameSiteRequest({
    hostHeader: 'localhost:4173',
    protocol: 'http:',
  });
  assert.equal(r.ok, true, 'non-browser loopback tools pass');
});

test('Sec-Fetch-Site none (typed URL / bookmark) is admitted', () => {
  const r = admitSameSiteRequest({
    hostHeader: 'localhost:4173',
    protocol: 'http:',
    secFetchSite: 'none',
  });
  assert.equal(r.ok, true);
});

test('a LAN remote address is irrelevant: the function takes no remoteAddress', () => {
  // The credential-panel gate requires a loopback socket; this gate does not.
  // Passing a LAN-shaped Host/Origin pair must still match (LAN opt-in works).
  const lan = admitSameSiteRequest({
    hostHeader: '192.168.1.5:4173',
    protocol: 'http:',
    origin: 'http://192.168.1.5:4173',
    secFetchSite: 'same-origin',
  });
  assert.equal(lan.ok, true, 'a same-origin LAN browser request is admitted');
});

test('a cross-port or cross-scheme Origin against the same Host is refused', () => {
  assert.equal(admitSameSiteRequest({ ...same, origin: 'http://localhost:4174' }).ok, false, 'cross-port');
  assert.equal(admitSameSiteRequest({ ...same, origin: 'https://localhost:4173' }).ok, false, 'cross-scheme');
  assert.equal(admitSameSiteRequest({ ...same, origin: 'http://127.0.0.1:4173' }).ok, false, 'different loopback host');
});

test('an unparseable Origin is refused', () => {
  assert.equal(admitSameSiteRequest({ ...same, origin: 'not a url' }).ok, false);
});

test('a missing Host with a present Origin is refused (no authority to match)', () => {
  assert.equal(admitSameSiteRequest({ ...same, hostHeader: '' }).ok, false, 'empty Host → null authority');
  assert.equal(admitSameSiteRequest({ ...same, hostHeader: undefined }).ok, false, 'absent Host → null authority');
});

test('a foreign Host is refused when an Origin is present', () => {
  assert.equal(admitSameSiteRequest({ ...same, hostHeader: 'evil.example:4173' }).ok, false, 'foreign Host does not match local Origin');
});

test('a trusted proxy may forward http, but not an X-Forwarded-For chain or any other forwarding header', () => {
  function admit(proxyHeaders, protocol = 'https:') {
    return admitSameSiteRequest({
      hostHeader: 'example.com',
      protocol,
      origin: protocol + '//example.com',
      secFetchSite: 'same-origin',
      proxyHeaders,
      isTrustedProxy: true,
    });
  }
  assert.equal(admit({ 'x-forwarded-proto': 'http' }, 'http:').ok, true);
  assert.equal(admit({ 'x-forwarded-for': '6.6.6.6, 153.66.23.223' }).error, 'Proxied requests are not accepted');
  for (const header of PROXY_SIGNALS.filter((h) => h !== 'x-forwarded-for' && h !== 'x-forwarded-proto')) {
    assert.equal(admit({ [header]: 'value' }).error, 'Proxied requests are not accepted', header);
  }
});

// The pinned acceptance cases of #978.

test('Acceptance Case 1: Untrusted peer with X-Forwarded-Proto is refused with 403', () => {
  const r = admitSameSiteRequest({
    hostHeader: 'example.com',
    origin: 'https://example.com',
    secFetchSite: 'same-origin',
    proxyHeaders: { 'x-forwarded-proto': 'https' },
    isTrustedProxy: false,
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
  assert.equal(r.error, 'Proxied requests are not accepted');
});

test('Acceptance Case 2: Trusted peer with proto=https and matching Origin passes', () => {
  const r = admitSameSiteRequest({
    hostHeader: 'example.com',
    protocol: 'https:',
    origin: 'https://example.com',
    secFetchSite: 'same-origin',
    proxyHeaders: {
      'x-forwarded-proto': 'https',
      'x-forwarded-for': '203.0.113.195',
    },
    isTrustedProxy: true,
  });
  assert.equal(r.ok, true);
});

test('Acceptance Case 3: Trusted peer with foreign Origin is refused with 403', () => {
  const r = admitSameSiteRequest({
    hostHeader: 'example.com',
    protocol: 'https:',
    origin: 'https://evil.example',
    secFetchSite: 'same-origin',
    proxyHeaders: { 'x-forwarded-proto': 'https' },
    isTrustedProxy: true,
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
  assert.equal(r.error, 'Cross-origin requests are not accepted');
});

test('Acceptance Case 4: Trusted peer with Sec-Fetch-Site=cross-site is refused with 403', () => {
  const r = admitSameSiteRequest({
    hostHeader: 'example.com',
    protocol: 'https:',
    origin: 'https://example.com',
    secFetchSite: 'cross-site',
    proxyHeaders: { 'x-forwarded-proto': 'https' },
    isTrustedProxy: true,
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
  assert.equal(r.error, 'Cross-site requests are not accepted');
});

test('Acceptance Case 5: Trusted peer with malformed/multi proto is refused with 403', () => {
  const multi = admitSameSiteRequest({
    hostHeader: 'example.com',
    origin: 'https://example.com',
    secFetchSite: 'same-origin',
    proxyHeaders: { 'x-forwarded-proto': 'https, http' },
    isTrustedProxy: true,
  });
  assert.equal(multi.ok, false);
  assert.equal(multi.status, 403);
  assert.equal(multi.error, 'Proxied requests are not accepted');

  const invalid = admitSameSiteRequest({
    hostHeader: 'example.com',
    origin: 'https://example.com',
    secFetchSite: 'same-origin',
    proxyHeaders: { 'x-forwarded-proto': 'ws' },
    isTrustedProxy: true,
  });
  assert.equal(invalid.ok, false);
  assert.equal(invalid.status, 403);
  assert.equal(invalid.error, 'Proxied requests are not accepted');
});

test('Acceptance Case 6: Direct same-origin request is admitted unchanged', () => {
  assert.equal(admitSameSiteRequest(same).ok, true);
});

test('Acceptance Case 7: Provider Settings has no trusted-proxy input and refuses a proxied request', () => {
  const r = admitKeySetupRequest({
    method: 'GET',
    remoteAddress: '127.0.0.1',
    hostHeader: 'localhost:4173',
    proxyHeaders: {
      'x-forwarded-for': '203.0.113.9',
      'x-forwarded-proto': 'https',
    },
  });
  assert.equal(r.ok, false);
  assert.equal(r.status, 403);
  assert.equal(r.error, 'Provider Settings does not answer proxied requests');
});
