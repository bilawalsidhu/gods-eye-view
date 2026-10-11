import assert from 'node:assert/strict';
import test from 'node:test';
import { tsunamiProxy } from '../../../server/providers/tsunami.js';
import { createTsunamiLayer } from './index.js';
import {
  mapAnalystRecord,
  tsunamiIsCurrent,
  tsunamiLevelText,
} from './model.js';
import {
  normalizeTsunamiSnapshot,
  parseTsunamiFeed,
  tsunamiSeverity,
} from './records.js';
import { createTsunamiSource } from './source.js';

const ISSUED = '2026-10-09T20:37:44Z';
const UUID = '31715b06-fb43-4add-9ef7-53bb4433fd6a';
/** One entry shaped like the live tsunami.gov Atom feeds. */
const entry = ({
  id = UUID,
  category = 'Information',
  lat = '7.800',
  lon = '-81.400',
  updated = ISSUED,
  magnitude = '6.9(Mwp)',
  href = 'https://www.tsunami.gov/events/PAAQ/2026/10/09/x/1/WEAK53/WEAK53.txt',
} = {}) => `<entry>
<title>in Panama</title><updated>${updated}</updated>
<geo:lat>${lat}</geo:lat>
<geo:long>${lon}</geo:long>
<summary type="xhtml"><div xmlns="http://www.w3.org/1999/xhtml">
<strong>Category:</strong> ${category}<br/><strong>Preliminary Magnitude: </strong>${magnitude}<br/>
<strong>Affected Region: </strong>in Panama<br/><script>alert(1)</script></div></summary>
<id>urn:uuid:${id}</id>
<link rel="alternate" title="Bulletin" href="${href}" type="application/xml" />
</entry>`;
const feed = (entries = [entry()]) =>
  `<?xml version="1.0"?><feed xmlns="http://www.w3.org/2005/Atom"><title>Tsunami Information Statement Number 1</title>${entries.join('')}</feed>`;

test('a feed entry becomes a bulletin at the epicentre with its level', () => {
  assert.deepEqual(parseTsunamiFeed(feed(), 'NTWC'), [
    {
      stableId: `NTWC:${UUID}`,
      center: 'NTWC',
      level: 'INFORMATION',
      category: 'Information',
      region: 'in Panama',
      headline: 'Tsunami Information Statement Number 1',
      magnitude: 6.9,
      lat: 7.8,
      lon: -81.4,
      issuedAtMs: Date.parse(ISSUED),
      url: 'https://www.tsunami.gov/events/PAAQ/2026/10/09/x/1/WEAK53/WEAK53.txt',
    },
  ]);
  const [warning] = parseTsunamiFeed(
    feed([entry({ category: 'Warning' })]),
    'PTWC',
  );
  assert.equal(warning.level, 'WARNING');
  assert.equal(tsunamiSeverity(warning), 4);
  assert.equal(tsunamiLevelText(warning), 'TSUNAMI WARNING');
});

test('an unknown category is unclassified; foreign links are dropped', () => {
  const [row] = parseTsunamiFeed(
    feed([
      entry({
        category: 'Cancellation',
        magnitude: 'unknown',
        href: 'https://example.com/bulletin.txt',
      }),
    ]),
    'NTWC',
  );
  assert.equal(row.level, null);
  assert.equal(row.category, 'Cancellation');
  assert.equal(tsunamiSeverity(row), 0);
  assert.equal(tsunamiLevelText(row), 'Tsunami bulletin');
  assert.equal(row.magnitude, null);
  assert.equal(row.url, null);
});

test('a non-feed is rejected; an unusable or repeated entry is skipped', () => {
  assert.equal(parseTsunamiFeed('<html></html>', 'NTWC'), null);
  assert.equal(parseTsunamiFeed(null, 'NTWC'), null);
  assert.equal(parseTsunamiFeed(feed(), 'JMA'), null);
  assert.deepEqual(parseTsunamiFeed(feed([]), 'NTWC'), []);
  assert.deepEqual(
    parseTsunamiFeed(
      feed([
        entry({ id: 'not-a-uuid' }),
        entry({ lat: '95' }),
        entry({ lon: '' }),
        entry({ updated: 'soon' }),
        entry(),
        entry(),
      ]),
      'NTWC',
    ).map((row) => row.stableId),
    [`NTWC:${UUID}`],
  );
});

test('the browser re-validates served rows', () => {
  const rows = parseTsunamiFeed(feed(), 'NTWC');
  assert.deepEqual(normalizeTsunamiSnapshot({ rows }), rows);
  assert.equal(
    normalizeTsunamiSnapshot({
      rows: [{ ...rows[0], url: 'https://example.com/', extra: 1 }],
    })[0].url,
    null,
  );
  assert.equal(normalizeTsunamiSnapshot({}), null);
  for (const bad of [
    { stableId: 'JMA:1' },
    { center: 'PTWC' },
    { level: 'PANIC' },
    { lat: 'north' },
    { issuedAtMs: null },
    { magnitude: 'big' },
  ])
    assert.equal(
      normalizeTsunamiSnapshot({ rows: [{ ...rows[0], ...bad }] }),
      null,
      JSON.stringify(bad),
    );
  assert.equal(normalizeTsunamiSnapshot({ rows: [rows[0], rows[0]] }), null);
});

test('information ages out in two days, an alert in a week', () => {
  const issuedAtMs = 0;
  const hour = 3_600_000;
  assert.equal(
    tsunamiIsCurrent({ level: 'INFORMATION', issuedAtMs }, 47 * hour),
    true,
  );
  assert.equal(
    tsunamiIsCurrent({ level: 'INFORMATION', issuedAtMs }, 49 * hour),
    false,
  );
  assert.equal(
    tsunamiIsCurrent({ level: 'ADVISORY', issuedAtMs }, 49 * hour),
    true,
  );
  assert.equal(
    tsunamiIsCurrent({ level: 'ADVISORY', issuedAtMs }, 8 * 24 * hour),
    false,
  );
  assert.equal(mapAnalystRecord({}, 1, 0).id, 'TSUNAMI-0001');
  assert.equal(mapAnalystRecord({}, 1, 0).current, false);
});

function install(options) {
  let handler;
  tsunamiProxy(options).configureServer({
    middlewares: {
      use(path, callback) {
        assert.equal(path, '/api/tsunami');
        handler = callback;
      },
    },
  });
  return async (url = '/', method = 'GET', peer = 'local') => {
    const res = {
      writeHead(status, headers) {
        this.status = status;
        this.headers = headers;
      },
      end(body) {
        this.body = JSON.parse(body);
      },
    };
    await handler({ url, method, socket: { remoteAddress: peer } }, res);
    return res;
  };
}

test('the route reads both fixed feeds and survives one centre failing', async () => {
  const calls = [];
  let clock = 0;
  let pacificDown = false;
  const request = install({
    now: () => clock,
    fetchImpl: async (url, options) => {
      calls.push([url, options.redirect]);
      if (pacificDown && url.includes('PHEB'))
        return new Response('down', { status: 503 });
      return new Response(
        feed([
          entry({ id: url.includes('PHEB') ? UUID.replace('3', '4') : UUID }),
        ]),
      );
    },
  });
  let res = await request();
  assert.equal(res.status, 200);
  assert.deepEqual(
    res.body.rows.map((row) => row.center),
    ['NTWC', 'PTWC'],
  );
  assert.deepEqual(calls, [
    ['https://www.tsunami.gov/events/xml/PAAQAtom.xml', 'error'],
    ['https://www.tsunami.gov/events/xml/PHEBAtom.xml', 'error'],
  ]);
  await request();
  assert.equal(calls.length, 2);
  // One centre down: its last bulletins are kept and the outage is named.
  pacificDown = true;
  clock = 2 * 60_000;
  res = await request();
  assert.equal(res.body.rows.length, 2);
  assert.deepEqual(res.body.unavailable, ['PTWC']);
  assert.equal((await request('/', 'POST')).status, 405);
  assert.equal((await request('/other')).status, 404);
});

test('both centres down serves the last snapshot as stale, else 502', async () => {
  let clock = 0;
  let fail = true;
  const request = install({
    now: () => clock,
    fetchImpl: async () => {
      if (fail) throw new Error('offline');
      return new Response(feed());
    },
  });
  assert.equal((await request()).status, 502);
  fail = false;
  assert.equal((await request()).status, 200);
  fail = true;
  clock = 5 * 60_000;
  const res = await request();
  assert.equal(res.status, 200);
  assert.equal(res.body.stale, true);
  // A document that is not a feed is an outage, not "no bulletins".
  const broken = install({ fetchImpl: async () => new Response('<html/>') });
  assert.equal((await broken()).status, 502);
});

test('the source reads the same-origin route and validates it', async () => {
  const rows = parseTsunamiFeed(feed(), 'NTWC');
  const urls = [];
  const source = createTsunamiSource({
    fetchImpl: async (url) => {
      urls.push(url);
      return Response.json({ rows });
    },
  });
  assert.equal((await source.getSnapshot())[0].center, 'NTWC');
  assert.deepEqual(urls, ['/api/tsunami']);
  await assert.rejects(
    createTsunamiSource({
      fetchImpl: async () => new Response('{}', { status: 502 }),
    }).getSnapshot(),
    /Tsunami HTTP 502/,
  );
  await assert.rejects(
    createTsunamiSource({
      fetchImpl: async () => Response.json({ rows: [{}] }),
    }).getSnapshot(),
    /Malformed tsunami snapshot/,
  );
});

function harness(source, nowMs = Date.parse(ISSUED) + 3_600_000) {
  const sources = [];
  const published = [];
  const viewer = {
    dataSources: {
      add: (value) => sources.push(value),
      remove: (value) => sources.splice(sources.indexOf(value), 1),
    },
  };
  const layer = createTsunamiLayer({
    source,
    now: () => nowMs,
    overlayHost: {
      setEntries: (...args) => published.push(args),
      setVisible() {},
      clearSource() {},
    },
  });
  layer.init(viewer);
  layer.enable(viewer);
  return { layer, viewer, sources, published };
}
const rows = () => parseTsunamiFeed(feed(), 'NTWC');

test('a recent bulletin is drawn and labelled; an old one is only listed', async () => {
  const h = harness({ getSnapshot: async () => rows() });
  assert.equal(await h.layer.update(h.viewer), true);
  assert.equal(h.sources[0].entities.values.length, 1);
  assert.deepEqual(
    h.published.at(-1)[1].map((item) => item.title),
    ['Tsunami information · M6.9 · NTWC'],
  );
  assert.deepEqual(h.layer.getStats().count, 1);
  assert.equal(h.layer.getStats().drawn, 1);
  h.layer.destroy(h.viewer);

  const old = harness(
    { getSnapshot: async () => rows() },
    Date.parse(ISSUED) + 30 * 24 * 3_600_000,
  );
  await old.layer.update(old.viewer);
  assert.equal(old.sources[0].entities.values.length, 0);
  assert.equal(old.layer.getStats().drawn, 0);
  assert.deepEqual(
    old.layer.getAnalystRecords().map((record) => record.current),
    [false],
  );
  old.layer.disable(old.viewer);
  assert.deepEqual(old.layer.getAnalystRecords(), []);
  old.layer.destroy(old.viewer);
});

test('a failed refresh keeps the display; a late one cannot publish', async () => {
  let fail = false;
  const h = harness({
    getSnapshot: async () => {
      if (fail) throw new Error('Tsunami HTTP 502');
      return rows();
    },
  });
  await h.layer.update(h.viewer);
  fail = true;
  assert.equal(await h.layer.update(h.viewer), false);
  assert.equal(h.layer.getStats().error, 'Tsunami HTTP 502');
  assert.equal(h.sources[0].entities.values.length, 1);
  h.layer.destroy(h.viewer);

  let resolve;
  const late = harness({
    getSnapshot: () =>
      new Promise((done) => {
        resolve = done;
      }),
  });
  const pending = late.layer.update(late.viewer);
  late.layer.disable(late.viewer);
  resolve(rows());
  assert.equal(await pending, false);
  assert.equal(late.published.length, 0);
  late.layer.destroy(late.viewer);
  assert.throws(() => createTsunamiLayer({ overlayHost: {} }), TypeError);
  assert.throws(
    () => createTsunamiLayer({ source: { getSnapshot() {} } }),
    TypeError,
  );
});
