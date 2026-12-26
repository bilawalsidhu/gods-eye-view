import assert from 'node:assert/strict';
import test from 'node:test';
import { readFileSync } from 'node:fs';
import {
  buildTfrSnapshot,
  parseTfrDetail,
  tfrNoticeIds,
  tfrNoticeUrl,
  tfrPeriodsLeft,
  tfrStatus,
} from './records.js';
import { createUsTfrSource } from './source.js';

// Real FAA answers of 26 Dec 2026, trimmed to a few notices and vertices.
const fixture = (name) =>
  readFileSync(new URL(`./fixtures/${name}`, import.meta.url), 'utf8');
const list = JSON.parse(fixture('list.json'));
const polygons = JSON.parse(fixture('polygons.json'));
const detailOf = (id) =>
  parseTfrDetail(fixture(`detail_${id.replace('/', '_')}.xml`));
const snapshot = () =>
  buildTfrSnapshot(
    list,
    polygons,
    new Map(tfrNoticeIds(polygons).map((id) => [id, detailOf(id)])),
  );
const rowsOf = (id) => snapshot().rows.filter((row) => row.noticeId === id);
const at = (time) => Date.parse(`2026-12-${time}:00Z`);
const iso = (ms) => ms && new Date(ms).toISOString().slice(5, 16);

const square = (west, south, size = 1) => [
  [west, south],
  [west + size, south],
  [west + size, south + size],
  [west, south + size],
  [west, south],
];
const feature = (overrides = {}, geometry = {}) => ({
  properties: {
    NOTAM_KEY: '6/6654-1-FDC-F',
    TITLE: '28NM W TWISP, WA',
    LEGAL: 'HAZARDS',
    GID: 7,
    ...overrides,
  },
  geometry: { type: 'Polygon', coordinates: [square(-121, 48)], ...geometry },
});
const listed = [{ notam_id: '6/6654' }];

test('listed notices without a polygon are counted, not dropped', () => {
  const { rows, withoutShape } = snapshot();
  assert.equal(list.length, 8);
  assert.equal(new Set(rows.map((row) => row.noticeId)).size, 5);
  assert.equal(withoutShape, 3);
  // A polygon that cannot be drawn leaves its notice without a shape.
  const broken = buildTfrSnapshot([...listed, { notam_id: '6/0001' }], {
    features: [
      feature(),
      feature({ NOTAM_KEY: '6/0001-1-FDC-F' }, { coordinates: [[[0, 0]]] }),
    ],
  });
  assert.deepEqual([broken.rows.length, broken.withoutShape], [1, 1]);
});

test('each area keeps its own time window; areas that share an outline share a shape', () => {
  const periods = rowsOf('6/5102').map((row) =>
    row.periods.map(({ startMs, endMs }) => [iso(startMs), iso(endMs)]),
  );
  assert.deepEqual(periods, [
    [
      ['12-27T19:45', '12-27T21:00'],
      ['12-28T10:30', '12-28T12:30'],
    ],
    [['12-27T20:15', '12-28T11:15']],
  ]);
  const statusAt = (time) =>
    rowsOf('6/5102').map((row) => tfrStatus(row, at(time)));
  assert.deepEqual(statusAt('26T10:00'), ['upcoming', 'upcoming']);
  assert.deepEqual(statusAt('27T20:00'), ['active', 'upcoming']);
  assert.deepEqual(statusAt('27T22:00'), ['upcoming', 'active']);
  assert.deepEqual(statusAt('28T12:00'), ['active', 'ended']);
  assert.deepEqual(statusAt('28T12:30'), ['ended', 'ended']);
});

test('one area with several windows is active only inside them', () => {
  const [row] = rowsOf('6/4990');
  assert.equal(row.periods.length, 3);
  assert.equal(tfrStatus(row, at('30T04:00')), 'active');
  assert.equal(tfrStatus(row, at('30T12:00')), 'upcoming');
  assert.equal(tfrPeriodsLeft(row, at('30T12:00')).length, 2);
});

test('an area is matched by its merged outline, with its own heights', () => {
  assert.deepEqual(
    rowsOf('6/2481').map((row) =>
      row.periods.map((p) => `${p.lowerAltitude} - ${p.upperAltitude}`),
    ),
    [
      ['2,600 ft AGL - FL430', '1,000 ft AGL - 2,600 ft AGL'],
      ['FL320 - FL430'],
      ['1,500 ft AGL - FL430'],
      ['1,000 ft AGL - FL430'],
    ],
  );
  // No area has this outline: nothing is claimed.
  const [stray] = buildTfrSnapshot(
    listed,
    { features: [feature()] },
    new Map([['6/6654', detailOf('6/2481')]]),
  ).rows;
  assert.equal(stray.periods, null);
  assert.equal(tfrStatus(stray, at('26T10:00')), 'unknown');
});

test('a missing start or end is open-ended; a missing detail is unknown', () => {
  const [noStart] = rowsOf('6/3909');
  assert.equal(noStart.periods[0].startMs, null);
  assert.equal(tfrStatus(noStart, at('26T10:00')), 'active');
  const [standing] = rowsOf('6/6925');
  assert.deepEqual(
    [standing.periods[0].startMs, standing.periods[0].endMs],
    [null, null],
  );
  assert.equal(tfrStatus(standing, at('26T10:00')), 'active');
  const [bare] = buildTfrSnapshot(listed, { features: [feature()] }).rows;
  assert.equal(tfrStatus(bare, 0), 'unknown');
});

const areaXml = (schedule, heights = 'HEI,0,FT,ALT,UNL,FT') => {
  const [lc, lv, lu, uc, uv, uu] = heights.split(',');
  return `<Not><codeDailyOper>false</codeDailyOper><TFRAreaGroup>
<codeDistVerLower>${lc}</codeDistVerLower><valDistVerLower>${lv}</valDistVerLower><uomDistVerLower>${lu}</uomDistVerLower>
<codeDistVerUpper>${uc}</codeDistVerUpper><valDistVerUpper>${uv}</valDistVerUpper><uomDistVerUpper>${uu}</uomDistVerUpper>
${schedule}</TFRAreaGroup></Not>`;
};
const window = (extra = '') =>
  `<ScheduleGroup><dateEffective>2026-12-01T06:00:00</dateEffective><dateExpire>2026-12-05T14:00:00</dateExpire>${extra}</ScheduleGroup>`;

test('unreadable heights are unknown and an unreadable time voids the detail', () => {
  const [{ periods }] = parseTfrDetail(areaXml(window()));
  assert.deepEqual(periods, [
    {
      startMs: Date.UTC(2026, 11, 1, 6),
      endMs: Date.UTC(2026, 11, 5, 14),
      partTime: false,
      lowerAltitude: 'SFC',
      upperAltitude: null,
    },
  ]);
  // The FAA's placeholder for heights given in prose.
  const [flat] = parseTfrDetail(areaXml(window(), 'HEI,0,FT,HEI,0,FT'));
  assert.deepEqual(
    [flat.periods[0].lowerAltitude, flat.periods[0].upperAltitude],
    [null, null],
  );
  assert.equal(
    parseTfrDetail(areaXml(window().replace('2026-12-05T14:00:00', 'Dec 5'))),
    null,
  );
  assert.equal(parseTfrDetail('<XNOTAM-Update/>'), null);
  assert.equal(parseTfrDetail(null), null);
});

test('hours that cover only part of a window are marked', () => {
  const hours = (start, end) =>
    window(`<startTime>${start}</startTime><endTime>${end}</endTime>`);
  const partTime = (xml) => parseTfrDetail(xml)[0].periods[0].partTime;
  assert.equal(
    partTime(areaXml(hours('2026-12-01T06:00:00', '2026-12-05T14:00:00'))),
    false,
  );
  assert.equal(
    partTime(areaXml(hours('2026-12-01T06:00:00', '2026-12-01T14:00:00'))),
    true,
  );
  assert.equal(
    partTime(areaXml(window()).replace('Oper>false', 'Oper>true')),
    true,
  );
});

test('a row carries its place, type, every ring and a fixed FAA link', () => {
  const [vip] = rowsOf('6/5102');
  assert.deepEqual(
    [vip.stableId, vip.place, vip.typeCode],
    ['6/5102#236475', 'Cincinnati, OH', 'VIP'],
  );
  assert.equal(
    tfrNoticeUrl('6/5102'),
    'https://tfr.faa.gov/tfr3/?page=detail_6_5102',
  );
  const hole = square(-120.6, 48.4, 0.2);
  const { rows } = buildTfrSnapshot(listed, {
    features: [
      feature(
        { LEGAL: 'SOMETHING NEW' },
        { coordinates: [square(-121, 48), hole] },
      ),
      feature({ GID: 8 }, { type: 'MultiPolygon', coordinates: [[hole]] }),
      feature({ NOTAM_KEY: 'not-a-notice', GID: 9 }),
    ],
  });
  assert.equal(rows.length, 2);
  assert.equal(rows[0].typeCode, 'OTHER');
  assert.equal(rows[0].polygons[0].length, 2, 'the hole stays open');
});

test('a malformed or empty list or collection is no snapshot', () => {
  const collection = { features: [feature()] };
  for (const [badList, badCollection] of [
    [null, collection],
    [[], collection],
    [[{}], collection],
    [listed, null],
    [listed, { type: 'ServiceException' }],
    [listed, { features: [] }],
  ])
    assert.equal(buildTfrSnapshot(badList, badCollection), null);
});

test('the source reads the same-origin route and checks the snapshot', async () => {
  const urls = [];
  const answering = (body, status = 200) =>
    createUsTfrSource({
      fetchImpl: async (url) => {
        urls.push(url);
        return new Response(JSON.stringify(body), { status });
      },
    }).getSnapshot();
  const { rows } = snapshot();
  const body = { fetchedAt: 5, rows, withoutShape: 3 };
  const read = await answering(body);
  assert.deepEqual(read, JSON.parse(JSON.stringify({ ...body, stale: false })));
  assert.equal((await answering({ ...body, stale: true })).stale, true);
  assert.deepEqual(new Set(urls), new Set(['/api/us-tfr']));
  await assert.rejects(answering({}, 502), /FAA TFR HTTP 502/);
  await assert.rejects(
    answering({ fetchedAt: 5, rows }),
    /Malformed TFR snapshot/,
  );
});
