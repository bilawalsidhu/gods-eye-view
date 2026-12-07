- Keep the Cesium ion and Mapillary tokens on the server. CesiumJS asks this
  app for ion asset endpoints and MapillaryJS calls a Graph proxy that adds
  the token, so neither token is defined into the browser bundle any more;
  the Google browser key is unchanged. The ion routes still work behind a
  reverse proxy with the key in `.env`. They return ion's endpoint documents,
  never the account token, and anyone who can reach the route can read them:
  the Bing documents carry a Bing Maps key issued by ion, and the Google 3D
  Tiles document points at Google's tile service and may carry a provider key
  in its URL. Those credentials' lifetime is ion's to set. Mapillary Graph
  lookups (nearest image, viewer metadata) now go through this server's
  `/api/mapillary/graph` route, which sits behind the same cross-site gate as
  the other `/api/mapillary` routes and is therefore refused behind a reverse
  proxy (at the previous release the browser called Mapillary directly) unless
  the proxy is listed in `GEV_TRUSTED_PROXY_IPS`.
  The app now asks the server whether it holds an ion token and a Mapillary
  token before it starts (Street Level still opens on the first keyless source
  when there is no Mapillary token), so `application`, exported by
  `src/main.js`, is a Promise of the application: await it. The MCP Apps panel
  reaches the same routes through its MCP server and runs keyless when they do
  not answer. A key-exposure test and scripts/check-key-exposure.mjs guard it.
  Breaking for embedders: `createMapillarySource({ token })` no longer takes a
  token (the option is ignored and `source.token` is gone) and
  `createBrowserViteConfig` ignores `cesiumToken` and `mapillaryToken`. Run
  the server routes (`server/providers/keyIsolation`, mounted by the servers
  this repository starts) with `MAPILLARY_CLIENT_TOKEN` and `CESIUM_ION_TOKEN`
  set on the server, or pass `graphEndpoint` to `createMapillarySource` to
  use a Graph proxy of your own that adds the token (Byrd-IT, #1315).
  Refuse Mapillary and ion answers that reflect their configured server token,
  including common percent, JSON-unicode and base64 encodings. An answer that
  hides the token behind a JSON escape inside a JSON body (the escape of an
  escape, the form `JSON.stringify` writes) is refused as well.
  A startup failure no longer repeats itself: the error was shown on the
  loading screen and logged to the console, so a failure carrying a credential
  (a key in a URL, a bearer token, a password in a URL's userinfo) put it in
  front of whoever opened the page. The loading screen now says only that the
  application could not start, and the console reports the same without the
  failure. The promise `application` still rejects, but with a fixed error of
  its own: the failure is dropped rather than passed on, so its message,
  stack, cause and serialization cannot carry a credential either.
