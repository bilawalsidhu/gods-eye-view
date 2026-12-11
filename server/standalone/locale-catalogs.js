import { readFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const LOCALES_DIR = fileURLToPath(
  new URL('../../src/i18n/locales/', import.meta.url),
);

/** A catalog's URL under the mount point: a locale code, then `.json`. */
const CATALOG_URL = /^\/([A-Za-z]+(?:-[A-Za-z]+)?)\.json$/;

/**
 * Serve each translation catalog (src/i18n/locales/<code>.json) as JSON in the
 * dev server. The page imports a catalog with `{ with: { type: 'json' } }`
 * (src/i18n/index.js), which a browser accepts only with a JSON media type.
 * Vite's dev server would answer that request with a JavaScript module
 * (text/javascript), the browser refuses it, and every language but English
 * stays unavailable. Dev only: a build already emits each catalog as a JSON
 * file.
 */
export function localeCatalogsPlugin() {
  const install = (server) => {
    server.middlewares.use('/src/i18n/locales/', (req, res, next) => {
      const match = CATALOG_URL.exec(String(req.url || '').split('?')[0]);
      if (!match || (req.method !== 'GET' && req.method !== 'HEAD')) {
        next();
        return;
      }
      let body;
      try {
        body = readFileSync(`${LOCALES_DIR}${match[1]}.json`);
      } catch {
        // No such catalog: leave the request to Vite.
        next();
        return;
      }
      res.writeHead(200, {
        'Content-Type': 'application/json',
        'Cache-Control': 'no-cache',
      });
      res.end(req.method === 'HEAD' ? undefined : body);
    });
  };

  return {
    name: 'locale-catalogs',
    apply: 'serve',
    configureServer: install,
  };
}
