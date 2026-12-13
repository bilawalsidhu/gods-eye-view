import test from 'node:test';
import assert from 'node:assert/strict';
import { localeCatalogsPlugin } from '../../build/localeCatalogs.js';

/** The plugin's middleware, mounted the way Vite's connect server mounts it. */
function mount() {
  const plugin = localeCatalogsPlugin();
  const mounted = [];
  plugin.configureServer({
    middlewares: { use: (...args) => mounted.push(args) },
  });
  const [route, handler] = mounted[0];
  return { plugin, route, handler };
}

/** Send one request to the middleware without a server. */
function serve(handler, url, method = 'GET') {
  const res = {
    status: 0,
    headers: {},
    body: undefined,
    writeHead(status, headers) {
      this.status = status;
      this.headers = headers;
    },
    end(body) {
      this.body = body;
    },
  };
  let passed = false;
  handler({ url, method }, res, () => {
    passed = true;
  });
  return { res, passed };
}

test('a catalog is served as JSON where the page imports it', () => {
  const { plugin, route, handler } = mount();
  assert.equal(plugin.apply, 'serve');
  assert.equal(route, '/src/i18n/locales/');
  const { res, passed } = serve(handler, '/zh-CN.json?import');
  assert.equal(passed, false);
  assert.equal(res.status, 200);
  assert.match(res.headers['Content-Type'], /^application\/json/);
  const catalog = JSON.parse(res.body.toString('utf8'));
  assert.equal(typeof catalog, 'object');
  assert.ok(Object.keys(catalog).length > 1000);
});

test('HEAD answers with the headers and no body', () => {
  const { handler } = mount();
  const { res, passed } = serve(handler, '/zh-Hant.json?import', 'HEAD');
  assert.equal(passed, false);
  assert.equal(res.status, 200);
  assert.match(res.headers['Content-Type'], /^application\/json/);
  assert.equal(res.body, undefined);
});

test('what is not a catalog is left to Vite', () => {
  const { handler } = mount();
  for (const [url, method] of [
    ['/no-such-locale.json?import', 'GET'],
    ['/zh-CN.json?import', 'POST'],
    ['/..%2F..%2Fi18n.json', 'GET'],
    ['/zh-CN.js', 'GET'],
    ['/', 'GET'],
  ]) {
    const { res, passed } = serve(handler, url, method);
    assert.equal(passed, true, `${method} ${url} should fall through`);
    assert.equal(res.status, 0, `${method} ${url} should not be answered`);
  }
});
