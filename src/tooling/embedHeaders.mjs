/**
 * Drive the embed-framing plugin's header middleware the way a Vite server
 * would, for tests.
 */

/** Install a plugin's middleware on a stub server and return the handler. */
export function embedMiddleware(plugin) {
  let middleware;
  plugin.configureServer({
    middlewares: { use: (handler) => (middleware = handler) },
  });
  return middleware;
}

/** A response stub that records headers by lowercase name. */
export function headerResponse() {
  const headers = new Map();
  return {
    headers,
    setHeader(name, value) {
      headers.set(name.toLowerCase(), value);
      return this;
    },
  };
}

/**
 * Request `url` through `middleware`, write the server's own framing
 * protections as it would at send time, and return the headers sent.
 */
export function embedHeaders(middleware, url = '/?embed=1') {
  const response = headerResponse();
  middleware({ url }, response, () => {});
  response.setHeader('X-Frame-Options', 'DENY');
  response.setHeader('Content-Security-Policy', "frame-ancestors 'none'");
  return Object.fromEntries(response.headers);
}
