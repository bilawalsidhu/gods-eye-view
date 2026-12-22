/**
 * Runs the satellites layer against a catalog that lends its entries
 * (leasedCatalog.mjs), whatever Map a test or the layer puts in
 * `_catalog`: `node --import=./src/testSupport/registerLeasedCatalog.mjs
 * --test src/layers/satellites/*.test.mjs`. As each of the layer's modules
 * (src/layers/satellites/, tests aside) loads, every read of `<x>._catalog`
 * becomes a read of the stand-in in front of that Map; assignments to
 * `_catalog` are left alone. A reader that keeps an entry past the catalog's
 * next read then throws `StaleEntryError`.
 *
 * `LEASED_CATALOG=reuse` lends one re-aimed object instead (see
 * leasedCatalog.mjs). With `LEASED_CATALOG_LOG=<file>`, each process adds a
 * line to the file as it exits: how many entries it lent, so a run can tell
 * the stand-in was read.
 */
import { appendFileSync } from 'node:fs';
import { registerHooks } from 'node:module';
import { leasedReads } from './leasedCatalog.mjs';

const LAYER = /\/src\/layers\/satellites\/[^/]+\.js$/;
const HELPER = JSON.stringify(
  new URL('./leasedCatalog.mjs', import.meta.url).href,
);
const LEASE =
  process.env.LEASED_CATALOG === 'reuse'
    ? '__leasedCatalog.leaseCatalog.reuse'
    : '__leasedCatalog.leaseCatalog';
// `<x>._catalog` read, not assigned (`=` but not `==`), not `_catalogRevision`.
const READ = /\b([A-Za-z_$][\w$]*)\._catalog\b(?!\s*=(?!=))/g;

const LOG = process.env.LEASED_CATALOG_LOG;
if (LOG) process.on('exit', () => appendFileSync(LOG, `${leasedReads()}\n`));

registerHooks({
  load(url, context, nextLoad) {
    const result = nextLoad(url, context);
    if (!LAYER.test(new URL(url).pathname)) return result;
    if (result.source == null) return result;
    const source = Buffer.from(result.source).toString('utf8');
    const rewritten = source.replace(READ, `__leaseCatalog($1._catalog)`);
    if (rewritten === source) return result;
    const prelude =
      `import * as __leasedCatalog from ${HELPER};\n` +
      `const __leaseCatalog = ${LEASE};\n`;
    return { ...result, source: prelude + rewritten };
  },
});
