// OpenStreetMap facts: what each queryable property reads from real tag
// spellings, and that an unreadable or absent value is unknown, never "no".
//
// Run with: npm test
import test from 'node:test';
import assert from 'node:assert/strict';
import {
  normalizeOsmCondition,
  OSM_FACT_IDS,
  osmConditionHolds,
  osmFactValue,
} from './osmFacts.js';

/** yes / no / unknown for one condition over one tag set. */
const holds = (field, op, value, tags) => {
  const { condition, error } = normalizeOsmCondition({ field, op, value });
  assert.equal(error, undefined, error);
  const held = osmConditionHolds(condition, tags);
  return held === null ? 'unknown' : held ? 'yes' : 'no';
};

test('round-the-clock opening is read from the schedule, not only from 24/7', () => {
  const open = (opening_hours) =>
    holds('open24h', 'eq', true, opening_hours ? { opening_hours } : {});
  for (const value of [
    '24/7',
    '24/7; PH off',
    'Mo-Su 00:00-24:00',
    'PH,Mo-Su 00:00-24:00',
    '00:00-24:00',
    'Mo-Fr 00:00-24:00; Sa,Su 00:00-24:00',
    'Mo-Su 08:00-08:00',
    '00:00-23:59',
    'Mo-Su 00:00-23:59',
    'Mo-Su 00:00-12:00,12:00-24:00',
  ])
    assert.equal(open(value), 'yes', value);
  for (const value of [
    'Mo-Fr 09:00-19:00; Sa 09:00-13:00',
    'Mo-Su 06:30-01:00',
    'Mo-Fr 09:00-13:00,14:00-20:00; Sa 09:00-13:00; Su off',
    'Mo-Fr 09:00-19:30, Sa 09:00-13:00; Su closed',
    'Mo-Fr 08:30-00:00; Sa, Su 10:00-00:00',
    'Mo-Fr 09:00 - 21:00; Sa 09:00-19:00',
    '24/7; Su off',
    'Mo-Fr 00:00-24:00',
    'closed',
    'Mo-Su 08:00-23:59',
    '08:30-20:30',
  ])
    assert.equal(open(value), 'no', value);
  for (const value of [
    '',
    'Fechado Permanentemente',
    'by appointment',
    '24/7 "ring the bell"',
    'Apr-Oct 00:00-24:00',
    'Mo-Su sunrise-sunset',
    'Mo-Fr 09:00-19:00 || "on call"',
    'Mo-Su 09:00-21:',
    'Mo-Su 45:00-99:00',
  ])
    assert.equal(open(value), 'unknown', value);
  assert.equal(
    holds('open24h', 'eq', false, { opening_hours: 'Mo-Fr 09:00-19:00' }),
    'yes',
  );
  assert.equal(holds('open24h', 'eq', false, {}), 'unknown');
});

test('yes/no facts keep unknown apart from no', () => {
  assert.equal(holds('emergency', 'eq', true, { emergency: 'yes' }), 'yes');
  assert.equal(holds('emergency', 'eq', 'yes', { emergency: 'no' }), 'no');
  assert.equal(holds('emergency', 'eq', true, {}), 'unknown');
  assert.equal(
    holds('emergency', 'eq', true, { emergency: 'fire_hydrant' }),
    'unknown',
  );
  assert.equal(holds('fee', 'eq', false, { fee: 'donation' }), 'yes');
  assert.equal(
    holds('fee', 'eq', false, { fee: 'Mo-Fr 09:00-18:00' }),
    'unknown',
  );
});

test('who runs a place, its access and its step-free access use closed values', () => {
  const sector = (tags) => holds('sector', 'eq', 'public', tags);
  assert.equal(sector({ 'operator:type': 'public' }), 'yes');
  assert.equal(sector({ 'operator:type': 'government' }), 'yes');
  assert.equal(sector({ ownership: 'municipal' }), 'yes');
  assert.equal(sector({ 'operator:type': 'cooperative' }), 'no');
  assert.equal(
    sector({ 'operator:type': 'private', ownership: 'municipal' }),
    'no',
    'who runs it comes before who owns it',
  );
  assert.equal(sector({ operator: 'Santa Casa' }), 'unknown');
  assert.equal(sector({ 'operator:type': 'something' }), 'unknown');
  assert.equal(
    holds('wheelchair', 'eq', 'yes', { wheelchair: 'limited' }),
    'no',
  );
  assert.equal(
    holds('wheelchair', 'eq', true, { wheelchair: 'designated' }),
    'yes',
  );
  assert.equal(
    holds('wheelchair', 'eq', 'yes', { wheelchair: '?' }),
    'unknown',
  );
  assert.equal(
    holds('access', 'eq', 'public', { access: 'permissive' }),
    'yes',
  );
  assert.equal(holds('access', 'eq', 'public', { access: 'customers' }), 'no');
});

test('text facts read every tag that says them, without case or accents', () => {
  assert.equal(
    holds('operator', 'contains', 'shell', { operator: 'XYZ', brand: 'Shell' }),
    'yes',
  );
  assert.equal(
    holds('operator', 'contains', 'shell', { operator: 'BP' }),
    'no',
  );
  assert.equal(holds('operator', 'contains', 'shell', {}), 'unknown');
  assert.equal(
    holds('name', 'contains', ['Sao ', 'Santa', 'Santo'], {
      name: 'Hospital de São José',
    }),
    'yes',
  );
  assert.equal(holds('name', 'contains', 'Santa', {}), 'unknown');
  assert.equal(
    holds('cuisine', 'eq', 'ice cream', { cuisine: 'coffee;ice_cream' }),
    'yes',
  );
  assert.equal(
    holds('religion', 'neq', 'christian', { religion: 'muslim' }),
    'yes',
  );
});

test('heights are metres; a range, a bound or a word is unknown', () => {
  const height = (value) => osmFactValue('heightM', { height: value });
  assert.equal(height('120'), 120);
  assert.equal(height('4.5 m'), 4.5);
  assert.equal(height('4m'), 4);
  assert.equal(height('0,8'), 0.8);
  assert.ok(Math.abs(height('100 ft') - 30.48) < 1e-9);
  assert.ok(Math.abs(height(`7'4"`) - 2.2352) < 1e-9);
  for (const value of [
    '3 - 5',
    '>20',
    '1.2;2.5',
    'full',
    '0',
    '-3',
    '1,234',
    '',
  ])
    assert.equal(height(value), null, value);
  assert.equal(osmFactValue('elevationM', { ele: '-28' }), -28);
  assert.equal(osmFactValue('beds', { 'capacity:beds': '520' }), 520);
  assert.equal(osmFactValue('capacity', { capacity: 'yes' }), null);
});

test('start dates are years or spans of years; a span that straddles is unknown', () => {
  const before = (year, start_date) =>
    holds('startYear', 'lt', year, { start_date });
  assert.equal(before(1900, '1887-04-02'), 'yes');
  assert.equal(before(1900, '1948'), 'no');
  assert.equal(before(1900, 'C18'), 'yes');
  assert.equal(before(1750, 'C18'), 'unknown');
  assert.equal(before(1900, 'late 1920s'), 'no');
  assert.equal(before(1900, 'before 1855'), 'yes');
  assert.equal(before(1900, 'after 1823'), 'unknown');
  assert.equal(before(1800, 'after 1823'), 'no');
  assert.equal(before(1920, '1914..1918'), 'yes');
  assert.equal(before(1857, '~1855'), 'unknown');
  assert.equal(before(1918, 'j:1917-10-25'), 'yes');
  assert.equal(before(-400, '480 BC'), 'yes');
  assert.equal(before('1900-01-01', '1880s'), 'yes');
  for (const value of ['31.03.2010', 'summer 1998', 'old', '1998-2003', '12'])
    assert.equal(before(3000, value), 'unknown', value);
  assert.equal(osmFactValue('startYear', { start_date: '1887-04-02' }), 1887);
  for (const vague of ['before 1855', 'C18', '1860s', '~1855', '1914..1918'])
    assert.equal(osmFactValue('startYear', { start_date: vague }), null, vague);
});

test('a second mapping of the place answers only what the first does not', () => {
  const both = (first, second) => {
    const { condition } = normalizeOsmCondition({
      field: 'sector',
      op: 'eq',
      value: 'public',
    });
    return osmConditionHolds(condition, [first, second]);
  };
  assert.equal(both({}, { 'operator:type': 'public' }), true);
  assert.equal(
    both({ ownership: 'private' }, { 'operator:type': 'public' }),
    false,
    'a known value is never overwritten',
  );
  assert.equal(both({}, {}), null);
});

test('unknown fields, operators and values are refused with what is possible', () => {
  const error = (condition) => normalizeOsmCondition(condition).error;
  assert.match(
    error({ field: 'stars', op: 'gt', value: 3 }),
    /"stars".*open24h.*heightM/,
  );
  assert.match(error({ field: '__proto__', op: 'eq', value: 1 }), /Possible/);
  assert.match(error({ field: 'heightM', op: 'contains', value: 3 }), /gt/);
  assert.match(error({ field: 'heightM', op: 'gt', value: 'tall' }), /number/);
  assert.match(error({ field: 'open24h', op: 'eq', value: 'maybe' }), /true/);
  assert.match(
    error({ field: 'sector', op: 'eq', value: 'state' }),
    /public, private, other/,
  );
  assert.match(error({ field: 'name', op: 'contains', value: ' ' }), /text/);
  assert.match(error(null), /Possible/);
  assert.ok(OSM_FACT_IDS.includes('open24h'));
});
