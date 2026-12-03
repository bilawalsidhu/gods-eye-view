#!/usr/bin/env node
/**
 * Minimal AISStream relay for the Android shell.
 *
 * `/api/vessels` cannot be answered from inside the APK: AISStream allows one
 * backend websocket per key, and a WebView shell has nowhere to hold it, which
 * is why `LiveApi` answers 503 `no_key` on purpose. This process is the
 * smallest thing that can hold that socket: the project's own `aisLiveProxy()`
 * — the middleware the dev server already installs — mounted on a bare HTTP
 * server, with no Vite, no static files and no other route.
 *
 * The key stays out of the repository: `.env` is git-ignored and this file
 * reads `AISSTREAM_API_KEY` from the process environment only. It never logs
 * the value, only whether one is set.
 *
 *   node --env-file=.env server/ais-relay.mjs
 *   AIS_RELAY_HOST=0.0.0.0 AIS_RELAY_PORT=8791 node --env-file=.env server/ais-relay.mjs
 *
 * Routes (GET only):
 *   /api/vessels[?maxRows=N]      snapshot rows the vessels layer parses
 *   /api/vessels/track?mmsi=…     accumulated samples for one vessel
 *   /healthz                      readiness, and whether a key is configured
 *
 * Binding to 127.0.0.1 keeps the feed on this machine; a phone on the LAN needs
 * `AIS_RELAY_HOST=0.0.0.0` (and a firewall rule for the port).
 */
import { createServer } from 'node:http';
import { aisLiveProxy } from './providers/vessels/ais-live.js';

const HOST = process.env.AIS_RELAY_HOST || '127.0.0.1';
const PORT = Number(process.env.AIS_RELAY_PORT || 8791);
const HAS_KEY = Boolean(process.env.AISSTREAM_API_KEY);

/**
 * The mount `aisLiveProxy().configureServer` installs: `{ prefix, handler }`,
 * connect-style. The probe calls `use` once, for `/api/vessels`.
 */
let mounted = null;

const json = (res, status, body) => {
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.end(JSON.stringify(body));
};

const server = createServer((req, res) => {
  const url = new URL(req.url || '/', 'http://relay');

  if (req.method === 'OPTIONS') {
    res.statusCode = 204;
    res.setHeader('Access-Control-Allow-Origin', '*');
    res.setHeader('Access-Control-Allow-Methods', 'GET, HEAD, OPTIONS');
    res.end();
    return;
  }
  if (req.method !== 'GET' && req.method !== 'HEAD') {
    json(res, 405, { error: 'method_not_allowed' });
    return;
  }
  // The snapshot is public, read-only data: a browser on this machine may read
  // it for a check. No credentials travel, so the wildcard grants nothing more.
  res.setHeader('Access-Control-Allow-Origin', '*');

  if (url.pathname === '/healthz') {
    json(res, 200, {
      ok: true,
      hasKey: HAS_KEY,
      routes: ['/api/vessels', '/api/vessels/track'],
    });
    return;
  }

  const { prefix, handler } = mounted || {};
  if (
    !prefix ||
    !(url.pathname === prefix || url.pathname.startsWith(`${prefix}/`))
  ) {
    json(res, 404, { error: 'not_found', path: url.pathname });
    return;
  }
  // Connect mounts the handler at the prefix and hands it the rest of the URL.
  req.url = `${url.pathname.slice(prefix.length) || '/'}${url.search}`;
  handler(req, res);
});

// The same entry point Vite calls: it installs the route, starts the feed's
// silence watchdog, and hangs its dispose on the server's close event.
aisLiveProxy().configureServer({
  middlewares: {
    use(prefix, handler) {
      mounted = { prefix, handler };
    },
  },
  httpServer: server,
});

server.listen(PORT, HOST, () => {
  console.log(
    `ais-relay: http://${HOST}:${PORT} — clé ${HAS_KEY ? 'configurée' : 'ABSENTE (503 no_key)'}`,
  );
});

for (const signal of ['SIGINT', 'SIGTERM']) {
  process.on(signal, () => {
    server.close(() => process.exit(0));
  });
}
