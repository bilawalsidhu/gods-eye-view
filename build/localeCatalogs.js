import { readFileSync } from 'node:fs';
import { shippedCatalogLocales, shippedCatalogPath } from './localeChunks.js';

/**
 * Serve each translation catalog (src/i18n/locales/<code>.json) as JSON in the
 * dev server. The page imports a catalog with `{ with: { type: 'json' } }`
 * (src/i18n/index.js), which a browser accepts only with a JSON media type.
 * Vite's dev server would answer that request with a JavaScript module
 * (text/javascript), the browser refuses it, and every language but English
 * stays unavailable. Dev only: a build puts each catalog in a JavaScript
 * chunk of its own (localeChunks.js checks that), so it is unaffected.
 */
export function localeCatalogsPlugin() {
  const install = (server) => {
    server.middlewares.use('/src/i18n/locales/', (req, res, next) => {
      // Mounted, so the URL is the catalog's name alone: `/zh-CN.json`.
      const file = String(req.url || '')
        .split('?')[0]
        .slice(1);
      const locale = file.endsWith('.json')
        ? file.slice(0, -'.json'.length)
        : '';
      if (
        !shippedCatalogLocales().includes(locale) ||
        (req.method !== 'GET' && req.method !== 'HEAD')
      ) {
        next();
        return;
      }
      let body;
      try {
        body = readFileSync(shippedCatalogPath(locale));
      } catch {
        // Unreadable: leave the request to Vite.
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
