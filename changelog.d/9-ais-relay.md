- Give the vessel layer a **process that owns the AISStream socket**. The page
  cannot hold one and must not hold the key: `server/ais-relay.mjs` mounts the
  existing `aisLiveProxy` on a bare `http.createServer` — no Vite, no static
  files — and serves `GET /api/vessels`, `GET /api/vessels/track?mmsi=` and
  `GET /healthz`, answering 404 elsewhere and 405 to a POST. It reads
  `AISSTREAM_API_KEY` from the environment only; started without one it answers
  503, which is also what a shell with no relay configured keeps answering
  (Neo690, #9).
- The in-app shim **no longer answers `/api/vessels`**, so the request reaches
  the shell — and the relay behind it — instead of a socket the page cannot key
  (Neo690, #9).
- **No provider key ships in the bundle.** `DEFAULT_KEYS` disappears entirely —
  the AISStream key had already left it and the TomTom key leaves with this
  branch — because a key compiled into the bundle is a published key, and
  neither was ever read to make a request from the browser: the traffic tiles
  come from `server/providers/traffic.js` reading `process.env.TOMTOM_API_KEY`,
  the vessel socket from the relay. `.env` (ignored, documented in
  `.env.example`) and Provider Settings are where a key lives (Neo690, #9).
- **The dead half of the vessel work is gone.** Removing the page's vessel
  routes left its AIS client behind — the socket, the two maps and
  `vesselsResponse`, 175 lines nothing called — and the `origin` local it read
  in `MainActivity` went with it. The shell also records the `lat`, `lng` and
  `mi` a launch intent carries, so an external caller can open a location
  (Neo690, #9).
