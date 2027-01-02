import assert from 'node:assert/strict';
import http from 'node:http';
import { createRequire } from 'node:module';
import { test } from 'node:test';
import { envProxyAgent } from './env-proxy-agent.js';

const WebSocket = createRequire(import.meta.url)('ws');

/**
 * A proxy that records each CONNECT it is asked for and refuses it, so a
 * socket's way out is observable without TLS or a real feed.
 */
async function refusingProxy(t) {
  const asked = [];
  const proxy = http.createServer((req, res) => res.writeHead(405).end());
  proxy.on('connect', (req, client) => {
    asked.push(req.url);
    client.end('HTTP/1.1 502 Bad Gateway\r\n\r\n');
  });
  await new Promise((resolve) => proxy.listen(0, '127.0.0.1', resolve));
  t.after(() => proxy.close());
  return { asked, url: `http://127.0.0.1:${proxy.address().port}` };
}

/** Open a `ws` socket the way the feeds do and wait for it to fail. */
function openAndFail(url, env) {
  return new Promise((resolve) => {
    const agent = envProxyAgent(url, env);
    const socket = agent
      ? new WebSocket(url, { agent, handshakeTimeout: 5000 })
      : new WebSocket(url, { handshakeTimeout: 5000 });
    socket.on('error', (error) => resolve(error));
    socket.on('open', () => {
      socket.terminate();
      resolve(null);
    });
  });
}

test('no agent when the environment names no proxy for the scheme', () => {
  assert.equal(envProxyAgent('wss://feed.invalid/stream', {}), undefined);
  // A wss: socket takes HTTPS_PROXY, not HTTP_PROXY.
  assert.equal(
    envProxyAgent('wss://feed.invalid/stream', {
      HTTP_PROXY: 'http://127.0.0.1:1',
    }),
    undefined,
  );
  assert.equal(
    envProxyAgent('ws://feed.invalid/stream', {
      HTTPS_PROXY: 'http://127.0.0.1:1',
    }),
    undefined,
  );
});

test('a wss socket asks the proxy for its host and does not resolve it itself', async (t) => {
  for (const key of ['HTTPS_PROXY', 'https_proxy']) {
    const proxy = await refusingProxy(t);
    const error = await openAndFail('wss://feed.invalid/stream', {
      [key]: proxy.url,
    });
    assert.deepEqual(proxy.asked, ['feed.invalid:443'], key);
    // The proxy refused, so the socket failed: it never went around it.
    assert.ok(error, key);
    assert.notEqual(error.code, 'ENOTFOUND', key);
  }
});

test('NO_PROXY sends a socket direct', async (t) => {
  const proxy = await refusingProxy(t);
  await openAndFail('wss://feed.invalid/stream', {
    HTTPS_PROXY: proxy.url,
    NO_PROXY: '.invalid',
  });
  assert.deepEqual(proxy.asked, []);
});

test('a proxy that is down fails the socket rather than dialling direct', async () => {
  const error = await openAndFail('wss://feed.invalid/stream', {
    HTTPS_PROXY: 'http://127.0.0.1:9',
  });
  assert.equal(error?.code, 'ECONNREFUSED');
});
