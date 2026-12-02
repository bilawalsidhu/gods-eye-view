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
- **GEV NAV** arrives as its own page and entry — `gev-nav.html`,
  `src/main-gev-nav.js`, `src/standalone/gev-nav.js` — running the one catalog the
  standalone application builds, with the shell's source registry extended by the
  four layers the shell answers itself (fires, wind, weather, cyclones) on top of
  the 21 `main` already lists, none dropped. The page is not a reduced
  navigation build: `createApplicationCatalog` composes the whole registry and
  `catalogControlServices` binds fourteen layers by id before the controls start,
  so a catalog trimmed to the globe and routing would throw at startup rather
  than run lean. The page is a second build entry: it moved beside
  `index.html` and `build/vite.js` names it in `rollupOptions.input`, so the
  build emits `assets/gev-nav-<hash>.js` and the stylesheet the page links
  instead of copying a document that pointed at `/src/` paths nothing serves
  (Neo690, #9).
- **No provider key ships in the bundle.** `DEFAULT_KEYS` disappears entirely —
  the AISStream key had already left it and the TomTom key leaves with this
  branch — because a key compiled into the bundle is a published key, and
  neither was ever read to make a request from the browser: the traffic tiles
  come from `server/providers/traffic.js` reading `process.env.TOMTOM_API_KEY`,
  the vessel socket from the relay. `.env` (ignored, documented in
  `.env.example`) and Provider Settings are where a key lives (Neo690, #9).
- **The dead halves of both changes are gone.** Removing the page's vessel
  routes left its AIS client behind — the socket, the two maps and
  `vesselsResponse`, 175 lines nothing called — and `src/app/gev-nav-catalog.js`
  was imported by no file and would have thrown on `createApplication`, which it
  never imports. Both are deleted, with the unused `#gev-nav-root` element and an
  `origin` local in `MainActivity` that no code read (Neo690, #9).
- **The GEV NAV catalog goes too.** `src/standalone/gev-nav-catalog.js` was
  imported by nothing that survived that cleanup: it laid out an `earth`,
  `directions` and `street-level` layer list and then built an ordinary catalog
  from `{ directions }` overrides — which merge back over every default source,
  so the intended-narrow catalog was the full one — and `gev-nav.js` discarded
  its return value. Wiring it would have needed a layer-subset capability the
  control surface does not have, so the file goes, and `gev-nav.js` no longer
  claims a navigation-only page or disables directions on it (Neo690, #9).
- **GEV NAV asks for the icons it draws.** The page carried a nine-glyph
  `icon_names` subset while it mounts the same templates and modules as
  `index.html`; the 32 glyphs it renders from those drew their literal names
  instead of a glyph. It now requests the same list, and
  `src/materialSymbolsSubset.test.mjs` checks every built document rather than
  `index.html` alone (Neo690, #9).
