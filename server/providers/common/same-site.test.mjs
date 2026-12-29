import test from 'node:test';
import assert from 'node:assert/strict';
import { once } from 'node:events';
import { createServer, request } from 'node:http';
import { admitSameSite, parseTrustedProxyIps, isTrustedProxyPeer } from './same-site.js';

function requestThroughGate(port, headers) {
  return new Promise((resolve, reject) => {
    const req = request(
      { hostname: '127.0.0.1', port, path: '/', method: 'POST', headers },
      (res) => {
        res.setEncoding('utf8');
        let body = '';
        res.on('data', (chunk) => { body += chunk; });
        res.once('end', () => {
          resolve({
            body,
            status: res.statusCode,
            cacheControl: res.headers['cache-control'],
          });
        });
        res.once('error', reject);
      },
    );
    req.once('error', reject);
    req.end();
  });
}

test('trusted proxy allowance is applied at the HTTP socket boundary', async () => {
  const previous = process.env.GEV_TRUSTED_PROXY_IPS;
  const server = createServer((req, res) => {
    if (admitSameSite(req, res)) return;
    res.writeHead(204);
    res.end();
  });

  try {
    server.listen(0, '127.0.0.1');
    await once(server, 'listening');
    const port = server.address().port;
    const proxied = {
      origin: 'https://127.0.0.1:' + port,
      'sec-fetch-site': 'same-origin',
      'x-forwarded-proto': 'https',
      'x-forwarded-for': '203.0.113.25',
    };

    delete process.env.GEV_TRUSTED_PROXY_IPS;
    const direct = {
      origin: 'http://127.0.0.1:' + port,
      'sec-fetch-site': 'same-origin',
    };
    assert.equal((await requestThroughGate(port, direct)).status, 204);

    const defaultDenied = await requestThroughGate(port, proxied);
    assert.equal(defaultDenied.status, 403, 'proxy headers remain blocked by default');
    assert.equal(defaultDenied.cacheControl, 'no-store');

    process.env.GEV_TRUSTED_PROXY_IPS = '10.0.0.0/8';
    assert.equal(
      (await requestThroughGate(port, { ...proxied, 'x-forwarded-for': '10.1.2.3' })).status,
      403,
      'a nonmatching allowlist cannot trust the loopback socket',
    );

    process.env.GEV_TRUSTED_PROXY_IPS = '127.0.0.1';
    assert.equal(
      (await requestThroughGate(port, proxied)).status,
      204,
      'an exact trusted socket peer permits one-hop HTTPS forwarding',
    );

    process.env.GEV_TRUSTED_PROXY_IPS = '127.0.0.0/8';
    assert.equal(
      (await requestThroughGate(port, proxied)).status,
      204,
      'a matching IPv4 CIDR permits the same trusted socket peer',
    );

    process.env.GEV_TRUSTED_PROXY_IPS = '127.0.0.1';
    for (const headers of [
      { ...proxied, 'x-forwarded-proto': 'http' },
      { ...proxied, origin: direct.origin },
      { origin: proxied.origin, 'x-forwarded-for': proxied['x-forwarded-for'] },
    ]) {
      const response = await requestThroughGate(port, headers);
      assert.equal(response.status, 403);
      assert.equal(JSON.parse(response.body).error, 'Cross-origin requests are not accepted');
    }

    process.env.GEV_TRUSTED_PROXY_IPS = '10.0.0.0/8';
    const revoked = await requestThroughGate(port, proxied);
    assert.equal(revoked.status, 403, 'narrowing the list revokes trust on the next request');
    assert.equal(JSON.parse(revoked.body).error, 'Proxied requests are not accepted');
  } finally {
    if (previous === undefined) delete process.env.GEV_TRUSTED_PROXY_IPS;
    else process.env.GEV_TRUSTED_PROXY_IPS = previous;

    if (server.listening) {
      await new Promise((resolve, reject) => {
        server.close((error) => (error ? reject(error) : resolve()));
      });
    }
  }
});

test('empty or malformed proxy lists trust no addresses', () => {
  for (const value of [
    '', null, undefined, '   ',
    '0.0.0.0/0oops, 172.16.0.0/12garbage, 10.0.0.0/24x, 1..3.4/24, 1.2.3.4.5/24, 1.2.3/24',
    '1.2.3.4x, 10.0.0.0/33, /24x, localhost, 1:2:3, 1::2::3, f:f, 10.0.0.0/012',
    '192.168.1.10/2, 10.0.0.5/0, ::ffff:192.0.2.0/24',
  ]) {
    assert.deepEqual(parseTrustedProxyIps(value).rules, [], String(value));
  }
});

test('listed proxy addresses match their IPv4-mapped forms', () => {
  const list = parseTrustedProxyIps('127.0.0.1, 10.0.0.1  ::1, ::ffff:192.168.1.5');
  for (const peer of ['127.0.0.1', '::ffff:127.0.0.1', '10.0.0.1', '::1', '192.168.1.5', '::ffff:192.168.1.5']) {
    assert.equal(isTrustedProxyPeer(peer, list), true, peer);
  }
});

test('a bad entry is skipped without dropping its neighbours', () => {
  const list = parseTrustedProxyIps('10.0.0.1, 0.0.0.0/0oops, 192.168.1.10/2, 10.0.0.2');
  assert.equal(isTrustedProxyPeer('10.0.0.1', list), true);
  assert.equal(isTrustedProxyPeer('10.0.0.2', list), true);
  assert.equal(isTrustedProxyPeer('10.0.0.3', list), false);
  assert.equal(isTrustedProxyPeer('200.0.0.1', list), false);
});

test('only sockets inside a listed IPv4 or IPv6 subnet match', () => {
  const list = parseTrustedProxyIps('127.0.0.1, ::1, 172.16.0.0/12, 10.0.0.0/8, fd00::/8');
  for (const peer of ['172.17.0.2', '::ffff:172.17.0.2', '10.254.1.99', 'fd12::1']) {
    assert.equal(isTrustedProxyPeer(peer, list), true, peer);
  }
  for (const peer of ['192.168.1.5', '172.32.0.1', 'fe00::1', undefined, '1..3.4', '192.168.1.5x']) {
    assert.equal(isTrustedProxyPeer(peer, list), false, String(peer));
  }
  const allIPv4 = parseTrustedProxyIps('0.0.0.0/0');
  assert.equal(isTrustedProxyPeer('1.2.3.4', allIPv4), true);
  assert.equal(isTrustedProxyPeer('::ffff:1:2:3', allIPv4), false);
  const subnet = parseTrustedProxyIps('192.168.1.0/24');
  assert.equal(isTrustedProxyPeer('192.168.1.5', subnet), true);
  assert.equal(isTrustedProxyPeer('192.168.2.1', subnet), false);
});

test('equivalent IPv6 spellings of a configured proxy match the socket peer', () => {
  for (const [configured, peer] of [
    ['0:0:0:0:0:0:0:1', '::1'],
    ['fd00::0001', 'fd00::1'],
    ['2001:db8:0:0:0:0:0:7', '2001:db8::7'],
    ['::ffff:c000:201', '::ffff:192.0.2.1'],
  ]) {
    assert.equal(isTrustedProxyPeer(peer, parseTrustedProxyIps(configured)), true, `${configured} vs ${peer}`);
  }
  assert.equal(isTrustedProxyPeer('::1', parseTrustedProxyIps('::1')), true);
  assert.equal(isTrustedProxyPeer('::2', parseTrustedProxyIps('0:0:0:0:0:0:0:1')), false);
  assert.equal(isTrustedProxyPeer('::ffff:192.0.2.2', parseTrustedProxyIps('::ffff:c000:201')), false);
});
