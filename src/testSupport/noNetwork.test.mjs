import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { isLocalHost } from './noNetwork.mjs';

test('a fetch past this machine fails at once and names the address', async () => {
  const started = Date.now();
  await assert.rejects(fetch('https://example.com/'), (error) =>
    /unit tests have no network: example\.com:443/.test(
      String(error.cause?.message ?? error.message),
    ),
  );
  assert.ok(
    Date.now() - started < 2_000,
    'it fails at once, not after a timeout',
  );
});

test('this machine is still reachable', async () => {
  const server = createServer((request, response) => response.end('ok'));
  await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
  try {
    const response = await fetch(`http://127.0.0.1:${server.address().port}/`);
    assert.equal(await response.text(), 'ok');
  } finally {
    server.close();
  }
});

test('local hosts are this machine, and nothing else is', () => {
  for (const host of ['localhost', '127.0.0.1', '127.1.2.3', '::1', undefined])
    assert.ok(isLocalHost(host), String(host));
  for (const host of ['example.com', '10.0.0.1', '192.168.1.1', '1.1.1.1'])
    assert.ok(!isLocalHost(host), host);
});
