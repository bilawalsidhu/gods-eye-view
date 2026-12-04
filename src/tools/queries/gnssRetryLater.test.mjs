import assert from 'node:assert/strict';
import test from 'node:test';
import { createLocalMcpServer } from '../../../server/mcp/server.js';

// get_gnss_integrity must pass the app server's HTTP 429 + Retry-After to the
// MCP client as retry_later with retry_after_seconds, as get_air_quality does.
test('get_gnss_integrity reports an HTTP 429 as retry_later with its wait', async () => {
  const server = createLocalMcpServer({
    apiBase: 'http://127.0.0.1:5000',
    fetchImpl: async () =>
      new Response('{}', { status: 429, headers: { 'Retry-After': '30' } }),
  });
  const res = await server.handle({
    jsonrpc: '2.0',
    id: 1,
    method: 'tools/call',
    params: {
      name: 'get_gnss_integrity',
      arguments: { location: { lat: 52, lon: 0 } },
    },
  });
  assert.equal(res.result.isError, true);
  assert.equal(res.result.structuredContent.error, 'retry_later');
  assert.equal(res.result.structuredContent.retry_after_seconds, 30);
});
