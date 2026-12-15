import { createLiveTvCatalogMiddleware } from './liveTv/catalog.js';

export { createLiveTvCatalogMiddleware };

export function liveTvCatalogProxy(options = {}) {
  const handler = createLiveTvCatalogMiddleware(options);
  const install = (server) => {
    server.middlewares.use('/api/live-tv', handler);
  };
  return {
    name: 'live-tv-catalog-proxy',
    configureServer: install,
    configurePreviewServer: install,
  };
}
