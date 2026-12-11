import test from 'node:test';
import assert from 'node:assert/strict';
import {
  parseCsv,
  parseIbtracsCsv,
  parseStormEventsCsv,
  parseTornadoCsv,
  selectHistoric,
  spanDates,
  tornadoTrack,
} from './parse.js';
import {
  clockLabel,
  cycloneClass,
  damageLine,
  isStrong,
  laterEndLabel,
  legendItems,
  ratingLabel,
  spcLossLabel,
  reportedMoney,
  statusCopy,
  tornadoCard,
  tornadoWidthPx,
  windCard,
  windColor,
} from './present.js';
import { normalizeHistoricSnapshot } from './records.js';
import { createHistoricWeatherLayer } from './index.js';

const TORNADO_CSV = `om,yr,mo,dy,date,time,tz,st,mag,inj,fat,loss,slat,slon,elat,elon,len,wid
1,1999,5,3,1999-05-03,15:51:00,3,OK,5,583,36,1000,35.20,-97.50,35.60,-97.20,38,1760
1,1999,5,3,1999-05-03,15:51:00,3,OK,1,0,0,0,35.20,-97.50,35.21,-97.49,1,10
9,1995,3,2,1995-03-02,12:00:00,3,TX,2,0,0,1,32.00,-97.00,32.10,-97.00,4,50
`;

const STORM_CSV = `EVENT_ID,BEGIN_YEARMONTH,BEGIN_DAY,BEGIN_TIME,END_TIME,STATE,CZ_NAME,CZ_TIMEZONE,EVENT_TYPE,MAGNITUDE,MAGNITUDE_TYPE,BEGIN_LAT,BEGIN_LON,END_LOCATION,BEGIN_LOCATION,DEATHS_DIRECT,DEATHS_INDIRECT,INJURIES_DIRECT,INJURIES_INDIRECT,DAMAGE_PROPERTY,DAMAGE_CROPS,EVENT_NARRATIVE,EPISODE_NARRATIVE,EPISODE_ID
10,199905,3,1551,1730,OKLAHOMA,CLEVELAND,CST,Tornado,5,F,35.24,-97.48,Moore,Bridge Creek,1,0,0,0,1.50M,0,"Crossed Bridge Creek, then Moore.",,
11,199905,3,1600,1610,OKLAHOMA,MCCLAIN,CST,Tornado,1,F,35.40,-97.40,Newcastle,Newcastle,0,0,0,0,2.00K,0,A short one.,,
12,199905,3,1800,1810,TEXAS,DALLAS,CST,Tornado,2,F,32.80,-96.80,Dallas,Dallas,0,0,0,0,,,Far away.,,
20,201206,29,1400,1800,OHIO,FRANKLIN,EST,Thunderstorm Wind,70,KT,39.96,-82.99,Columbus,Columbus,0,0,1,0,10.00M,0,"The text says derecho, and, also, more.",A line of storms.,77
21,201206,29,1500,1510,OHIO,FRANKLIN,EST,Hail,2.00,IN,39.96,-82.99,Columbus,Columbus,0,0,0,0,,,Golf-ball hail.,,
26,201206,29,1515,1520,OHIO,FRANKLIN,EST,Hail,175,IN,39.97,-82.98,Columbus,Columbus,0,0,0,0,,,Stored as hundredths.,,
24,201206,29,1700,1900,OHIO,FRANKLIN,EST,Flash Flood,,,39.90,-83.00,Columbus,Columbus,1,0,2,0,50.00K,0,Water in the streets.,,
25,201206,29,1710,1720,OHIO,FRANKLIN,EST,Flood,,,39.91,-83.01,Columbus,Columbus,0,0,0,0,,,River up.,,
22,201102,1,0600,1800,ILLINOIS,COOK,CST,Blizzard,20,IN,41.85,-87.65,Chicago,Chicago,0,0,0,0,500.00K,0,Heavy snow and wind.,,
23,201206,29,1600,1615,OHIO,LICKING,EST,High Wind,40,KT,40.05,-82.40,Newark,Newark,0,0,0,0,,,Ordinary high wind.,,
`;

const IBTRACS = `SID,SEASON,NUMBER,BASIN,NAME,ISO_TIME,NATURE,LAT,LON,WMO_WIND,WMO_PRES,CMA_WIND
,Season,,basin,Name,ISO,nature,degrees,degrees,kts,mb,m/s
2005236N23285,2005,1,NA,KATRINA,2005-08-29 12:00:00,TS,25.0,-89.0,100,950,
2005236N23285,2005,1,NA,KATRINA,2005-08-30 00:00:00,TS,29.0,-89.5,110,920,
2017290N00000,2017,2,NA,KATRINA,2017-09-01 00:00:00,TS,30.0,-70.0,40,1000,
2013306N07140,2013,3,WP,HAIYAN,2013-11-07 18:00:00,TS,10.0,128.0,,,40
2013306N07140,2013,3,WP,HAIYAN,2013-11-08 06:00:00,TS,11.0,125.0,,,50
2013306N07140,2013,3,WP,"HAIYAN, ""YOLANDA""",2013-11-08 12:00:00,TS,11.2,124.0,170,895,
EMPTY000000001,2005,4,EP,UNNAMED,2005-08-29 00:00:00,TS,15.0,-120.0,30,,
`;

test('quoted CSV keeps commas, quotes, and newlines inside a field', () => {
  const rows = parseCsv('a,b\n"one, ""two""\nstill",3\n');
  assert.deepEqual(rows, [
    ['a', 'b'],
    ['one, "two"\nstill', '3'],
  ]);
});

test('tornado file dedupes on om and date and keeps the longer track', () => {
  const rows = parseTornadoCsv(TORNADO_CSV);
  const moore = rows.find((row) => row.id === 'spc:1:1999-05-03');
  assert.equal(rows.filter((row) => row.date === '1999-05-03').length, 1);
  assert.equal(moore.mag, 5);
  assert.equal(moore.lenMi, 38);
  assert.equal(moore.fat, 36);
  assert.equal(moore.tz, 3);
});

test('23 March 1999 can be an empty day', () => {
  const index = new Map([['1999-05-03', parseTornadoCsv(TORNADO_CSV)]]);
  const day = selectHistoric({
    date: '1999-03-23',
    kinds: { tornado: true, cyclone: false, wind: false, winter: false },
    tornadoIndex: index,
    reportsReady: true,
    reports: new Map(),
  });
  assert.deepEqual(day.tornadoes, []);
  assert.match(statusCopy({ date: '1999-03-23', kinds: { tornado: true } }), /Nothing in these NOAA files/);
});

test('storm reports match Oklahoma by full name and leave SPC deaths alone', () => {
  const tornadoes = parseTornadoCsv(TORNADO_CSV);
  const reports = parseStormEventsCsv(STORM_CSV);
  const selected = selectHistoric({
    date: '1999-05-03',
    kinds: { tornado: true, wind: false, winter: false, cyclone: false },
    tornadoIndex: new Map(tornadoes.map((row) => [row.date, tornadoes.filter((item) => item.date === row.date)])),
    reports,
    reportsReady: true,
  });
  const moore = selected.tornadoes[0];
  assert.equal(moore.fat, 36);
  assert.equal(moore.endTime, '17:30:00');
  assert.equal(moore.endZone, 'CST');
  assert.ok(moore.towns.includes('Bridge Creek'));
  assert.ok(moore.towns.includes('Moore'));
  assert.equal(moore.narrative.includes('Bridge Creek'), true);
  assert.equal(moore.towns.includes('Dallas'), false);
});

test('one surveyed track keeps its own county segments and not the tornado next door', () => {
  const csv = `EVENT_ID,BEGIN_YEARMONTH,BEGIN_DAY,BEGIN_TIME,END_TIME,STATE,CZ_NAME,EVENT_TYPE,BEGIN_LAT,BEGIN_LON,END_LOCATION,BEGIN_LOCATION,DEATHS_DIRECT,INJURIES_DIRECT,DAMAGE_PROPERTY,EVENT_NARRATIVE,EPISODE_NARRATIVE
1,199905,3,1726,1800,OKLAHOMA,GRADY,Tornado,35.13,-97.85,TUTTLE,AMBER,12,0,90.00M,Tornado A9 (Grady County portion).,
2,199905,3,1800,1830,OKLAHOMA,CLEVELAND,Tornado,35.30,-97.60,MOORE,MOORE,11,0,450.00M,Tornado A9 (Cleveland County portion).,
3,199905,3,1800,1848,OKLAHOMA,OKLAHOMA,Tornado,35.40,-97.45,MIDWEST CITY,DEL CITY,12,0,450.00M,Tornado A9 (Oklahoma County portion).,
4,199905,3,1600,1652,OKLAHOMA,CADDO,Tornado,34.97,-98.12,CEMENT,CEMENT,0,0,,Tornado A6.,
`;
  const track = {
    id: 'spc:1:1999-05-03',
    date: '1999-05-03',
    state: 'OK',
    slat: 35.13,
    slon: -97.85,
    elat: 35.45,
    elon: -97.43,
    lenMi: 37,
    fat: 36,
    loss: 1000,
    year: 1999,
  };
  const selected = selectHistoric({
    date: '1999-05-03',
    kinds: { tornado: true, wind: false, winter: false, cyclone: false },
    tornadoIndex: new Map([['1999-05-03', [track]]]),
    reports: parseStormEventsCsv(csv),
    reportsReady: true,
  });
  const row = selected.tornadoes[0];
  assert.equal(row.fat, 36);
  assert.equal(row.endTime, '18:48:00');
  assert.deepEqual(row.towns, ['Amber', 'Tuttle', 'Moore', 'Del City', 'Midwest City']);
  assert.equal(row.towns.includes('Cement'), false);
  assert.equal(row.damageProperty, null);
});

test('derecho is a word in the report, and hail and flood stay', () => {
  const reports = parseStormEventsCsv(STORM_CSV);
  const day = reports.get('2012-06-29');
  assert.equal(day.wind.length, 2);
  assert.equal(day.wind.filter((row) => row.derecho).length, 1);
  assert.equal(day.hail.length, 2);
  assert.equal(day.hail.find((row) => row.id === 'se:26').mag, 1.75);
  assert.equal(day.flood.length, 2);
  assert.equal(day.flood[0].deaths, 1);
  assert.equal(reports.get('2011-02-01').winter[0].type, 'Blizzard');
  assert.equal(isStrong('hail', { mag: 2 }), true);
  assert.equal(isStrong('hail', { mag: 1.75 }), false);
  assert.equal(isStrong('tornado', { mag: 3, fat: 0 }), false);
  assert.equal(isStrong('tornado', { mag: 2, fat: 1 }), true);
  const span = selectHistoric({
    date: '1999-05-03',
    end: '1999-05-10',
    kinds: { tornado: true, cyclone: false, wind: false, hail: false, flood: false, winter: false },
    tornadoIndex: new Map([
      ['1999-05-03', [{ id: 'a', date: '1999-05-03', state: 'OK', slat: 1, slon: 1, elat: 1, elon: 2, lenMi: 1, fat: 0, mag: 1 }]],
      ['1999-05-04', [{ id: 'b', date: '1999-05-04', state: 'OK', slat: 1, slon: 1, elat: 1, elon: 2, lenMi: 1, fat: 0, mag: 1 }]],
    ]),
    reports: new Map(),
    reportsReady: true,
  });
  assert.equal(span.tornadoes.length, 2);
  assert.deepEqual(spanDates('2011-04-25', '2011-05-20'), [
    '2011-04-25', '2011-04-26', '2011-04-27', '2011-04-28', '2011-04-29', '2011-04-30', '2011-05-01',
  ]);
});

test('IBTrACS skips the units row, prefers knots, and falls back from metres per second', () => {
  const storms = parseIbtracsCsv(IBTRACS);
  const haiyan = storms.find((storm) => storm.sid === '2013306N07140');
  assert.equal(storms.length, 4);
  assert.equal(haiyan.name, 'HAIYAN');
  assert.ok(Math.abs(haiyan.points[0][3] - 40 * 1.943844) < 1e-6);
  assert.equal(haiyan.points[2][3], 170);
});

test('a name draws that season only and names the other years', () => {
  const storms = parseIbtracsCsv(IBTRACS);
  const named = selectHistoric({
    date: '2005-08-29',
    name: 'katrina',
    kinds: { cyclone: true, tornado: false, wind: false, winter: false },
    cyclones: storms,
  });
  assert.equal(named.cyclones.length, 1);
  assert.equal(named.cyclones[0].name, 'KATRINA');
  assert.equal(named.cyclones[0].points.length, 2);
  assert.deepEqual(named.nameYears, [2017]);
  assert.match(
    statusCopy({
      date: '1999-05-03',
      name: 'Katrina',
      nameYears: [2005, 2017],
      kinds: { cyclone: true },
    }),
    /No Katrina in 1999/,
  );
});

test('a date without a name keeps every cyclone that was alive that UTC day', () => {
  const storms = parseIbtracsCsv(IBTRACS);
  const day = selectHistoric({
    date: '2005-08-29',
    kinds: { cyclone: true, tornado: false, wind: false, winter: false },
    cyclones: storms,
  });
  assert.equal(day.cyclones.length, 2);
  assert.equal(day.cyclones[0].dayKt, 100);
});

test('cards and colours stay inside the published rules', () => {
  assert.equal(clockLabel('15:51:00', 'CST'), '3:51 PM CST');
  assert.equal(ratingLabel(5, '1999-05-03'), 'F5');
  assert.equal(ratingLabel(5, '2007-02-01'), 'EF5');
  assert.equal(ratingLabel(-9, '1999-05-03'), 'Unknown rating');
  assert.equal(tornadoWidthPx(0), 3);
  assert.equal(tornadoWidthPx(100000), 18);
  assert.match(spcLossLabel(1995, 1), /under \$50/);
  assert.match(spcLossLabel(1995, 0), /not reported/);
  assert.match(spcLossLabel(1999, 0), /zero is not \$0/);
  assert.match(spcLossLabel(1999, 2), /\$2,000,000/);
  assert.match(reportedMoney('1.50M'), /\$1,500,000/);
  assert.match(reportedMoney('2.00K'), /\$2,000/);
  assert.equal(cycloneClass(33).label, 'Tropical depression');
  assert.equal(cycloneClass(34).label, 'Tropical storm');
  assert.equal(cycloneClass(63).label, 'Tropical storm');
  assert.equal(cycloneClass(64).label, 'Category 1');
  assert.equal(cycloneClass(136).label, 'Category 4');
  assert.equal(cycloneClass(137).label, 'Category 5');
  assert.equal(windColor(0), '#9aa4b2');
  assert.equal(windColor(40), '#7ec8ff');
  assert.notEqual(windColor(80), windColor(0));
  const card = tornadoCard({
    mag: 5,
    date: '1999-05-03',
    year: 1999,
    state: 'OK',
    time: '15:51:00',
    tz: 3,
    lenMi: 38,
    widYd: 100,
    fat: 36,
    inj: 583,
    loss: 1000,
    reportLoaded: true,
    towns: ['Bridge Creek', 'Moore'],
    narrative: 'A surveyed track.',
  });
  assert.match(card.details.join('\n'), /3:51 PM CST/);
  assert.match(card.details.join('\n'), /91 m wide/);
  assert.match(card.details.join('\n'), /36 killed/);
  assert.match(card.title, /F5/);
  assert.match(statusCopy({ date: '1970-01-01', kinds: { cyclone: true } }), /North Atlantic/);
  assert.equal(legendItems('2012-06-29', { hail: true })[0].label, '<1 in');
  const both = legendItems('1999-05-03', {
    tornado: true,
    cyclone: true,
    wind: true,
    winter: true,
  });
  assert.deepEqual(
    both.map((item) => item.label),
    ['F0', 'F1', 'F2', 'F3', 'F4', 'F5', 'TD', 'TS', 'C1', 'C2', 'C3', 'C4', 'C5'],
  );
  assert.equal(
    legendItems('2012-06-29', { wind: true }).some((item) => item.label === 'Derecho'),
    true,
  );
});

test('a blank tornado end is not a line to the Gulf of Guinea', () => {
  const csv = `om,yr,mo,dy,date,time,tz,st,mag,inj,fat,loss,slat,slon,elat,elon,len,wid
1003,1990,9,3,1990-09-03,16:15:00,3,ID,0,0,0,0,42.55,-114.50,0,0,0.1,10
`;
  const row = parseTornadoCsv(csv)[0];
  assert.equal(row.elat, 42.55);
  assert.equal(row.elon, -114.5);
  assert.equal(tornadoTrack(row), null);
  assert.equal(tornadoTrack({ slat: 42.55, slon: -114.5, elat: 0, elon: 0 }), null);
  assert.deepEqual(tornadoTrack({ slat: 35.2, slon: -97.5, elat: 35.6, elon: -97.2 }), {
    slat: 35.2,
    slon: -97.5,
    elat: 35.6,
    elon: -97.2,
  });
});

test('a zero gust or a zero damage amount is not a measurement', () => {
  assert.equal(reportedMoney('0'), null);
  assert.equal(reportedMoney('0K'), null);
  assert.equal(reportedMoney('0.00K'), null);
  assert.match(reportedMoney('2.00K'), /\$2,000/);
  assert.match(damageLine('0'), /not reported/);
  assert.match(damageLine('0.00K'), /not reported/);
  assert.equal(damageLine(''), null);
  const card = windCard({
    type: 'Thunderstorm Wind',
    mag: 0,
    beginHms: '16:45:00',
    endHms: '16:45:00',
    zone: 'CST',
    county: 'HAAKON',
    state: 'SOUTH DAKOTA',
    deaths: 0,
    injuries: 0,
    damageProperty: '0',
  });
  const text = card.details.join('\n');
  assert.match(text, /Gust not reported/);
  assert.equal(/\b0 kt\b/.test(text), false);
  assert.match(text, /Damage not reported/);
  assert.equal(text.includes('$0'), false);
  assert.equal(laterEndLabel('16:15:00', 'CST', '15:15:00', 'MST'), null);
  assert.match(laterEndLabel('16:15:00', 'CST', '18:48:00', 'CST'), /6:48 PM CST/);
  const twin = tornadoCard({
    mag: 0,
    date: '1990-09-03',
    year: 1990,
    state: 'ID',
    time: '16:15:00',
    tz: 3,
    endTime: '15:15:00',
    endZone: 'MST',
    lenMi: 0.1,
    widYd: 10,
    fat: 0,
    inj: 0,
    loss: 0,
    reportLoaded: true,
    damageProperty: '0K',
    towns: ['Twin Falls'],
  });
  const twinText = twin.details.join('\n');
  assert.match(twinText, /4:15 PM CST/);
  assert.equal(twinText.includes('Ended'), false);
  assert.match(twinText, /not reported/);
  assert.equal(twinText.includes('$0'), false);
});

test('an empty panel payload is an empty snapshot', () => {
  const snap = normalizeHistoricSnapshot([]);
  assert.deepEqual(snap.tornadoes, []);
  assert.deepEqual(snap.pending, []);
  assert.equal(snap.reports, 'ready');
  const odd = normalizeHistoricSnapshot({ reports: 'nope', nameYears: ['x', 2012] });
  assert.equal(odd.reports, 'ready');
  assert.deepEqual(odd.nameYears, [2012]);
});

test('the row opens on 3 May 1999 with hail, flood, a through date, and a Katrina chip', () => {
  const layer = createHistoricWeatherLayer({
    source: { async getSnapshot() { return normalizeHistoricSnapshot([]); } },
  });
  assert.deepEqual(layer.getParams(), {
    date: '1999-05-03',
    end: '1999-05-03',
    name: '',
    strongest: false,
    kinds: { tornado: true, cyclone: true, wind: true, hail: true, flood: true, winter: true },
  });
  const row = layer.getRowControls();
  assert.equal(row.fields[0].value, '1999-05-03');
  assert.equal(row.fields[1].label, 'Through');
  assert.equal(row.fields[2].label, 'Name');
  assert.equal(row.chips.some((chip) => chip.id === 'kind-hail'), true);
  assert.equal(row.chips.some((chip) => chip.id === 'kind-flood'), true);
  const katrina = row.chips.find((chip) => chip.id === 'day-katrina');
  assert.equal(katrina.params.name, 'KATRINA');
  assert.equal(row.chips.some((chip) => chip.id === 'day-march' || chip.label === '23 Mar 1999'), false);
  assert.equal(katrina.params.frame, true);
  assert.equal(row.legend[0].label, 'F0');
  assert.equal(row.legend.at(-1).label, 'C5');
  layer.setParams({ date: '1999-03-23', name: '', focus: '' });
  assert.equal(layer.getParams().date, '1999-03-23');
  layer.setParams({ date: '2011-04-25', end: '2011-06-01', name: '' });
  assert.equal(layer.getParams().end, '2011-05-01');
  layer.setParams({ playing: true });
  layer.destroy();
});
