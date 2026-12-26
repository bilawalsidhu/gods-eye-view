// src/ui/omnibarWorkflows.test.mjs — Omnibar lines that ask for a workflow at
// a place, and where their row sits among the others.
import assert from 'node:assert/strict';
import test from 'node:test';
import { CORE_WORKFLOWS } from '../workflows/coreWorkflows.js';
import { placeScope, typedCoordinates } from '../workflows/placeScope.js';
import { createOmnibar } from './omnibarRows.js';
import { setLocale, translateKnown } from '../i18n/index.js';
import {
  workflowAsk,
  workflowRefusal,
  workflowRow,
} from './omnibarWorkflows.js';

const ask = (line) => {
  const found = workflowAsk(line, CORE_WORKFLOWS);
  return found && [found.def.workflowId, found.place, found.asked];
};

test('a workflow by its title or phrase, with a place, "here" or nothing', () => {
  for (const [line, expected] of [
    ['live cameras in Austin', ['live_cameras', 'Austin', true]],
    ['Live cameras here', ['live_cameras', null, true]],
    ['live cameras near here', ['live_cameras', null, true]],
    ['run live cameras at this spot', ['live_cameras', null, true]],
    [
      'show me the traffic cameras in San Antonio, TX',
      ['live_cameras', 'San Antonio, TX', true],
    ],
    ['next satellite pass over Kyiv?', ['satellite_pass', 'Kyiv', true]],
    ['satellite pass here', ['satellite_pass', null, true]],
    ['run satellite pass', ['satellite_pass', null, true]],
    [
      'next iss pass from 50.45, 30.52',
      ['satellite_pass', '50.45, 30.52', true],
    ],
    // Named, but no place said: offered, not run.
    ['satellite pass', ['satellite_pass', null, false]],
    // One word is a layer's word too: offered after the layer's own rows.
    ['cameras in Austin', ['live_cameras', 'Austin', false]],
    ['cctv near austin', ['live_cameras', 'austin', false]],
    ['run cctv here', ['live_cameras', null, true]],
  ])
    assert.deepEqual(ask(line), expected, line);
  for (const line of [
    'show cctv',
    'cameras of Paris',
    'satellites',
    'passengers in Austin',
    'live cameras austin',
  ])
    assert.equal(ask(line), null, line);
});

test('the two passes workflows answer to their names, and to the names they had before', () => {
  for (const [line, expected] of [
    ['imaging passes over Kyiv', ['satellite_passes', 'Kyiv', true]],
    ['satellite passes over Kyiv', ['satellite_passes', 'Kyiv', true]],
    ['next pass of a satellite over Kyiv', ['satellite_pass', 'Kyiv', true]],
    ['next satellite pass over Kyiv', ['satellite_pass', 'Kyiv', true]],
  ])
    assert.deepEqual(ask(line), expected, line);
});

test('a line that asks outright puts the workflow first and Enter runs it', () => {
  const omnibar = createOmnibar({
    layers: [{ id: 'cctv', name: 'CCTV', enabled: false }],
  });
  const asked = omnibar.rows('live cameras in Austin', {
    workflows: CORE_WORKFLOWS,
  });
  assert.equal(asked.rows[0].kind, 'workflow');
  assert.equal(asked.rows[0].workflowId, 'live_cameras');
  assert.equal(asked.rows[0].label, 'Run Live cameras here');
  assert.equal(asked.rows[0].hint, 'Austin');
  assert.equal(asked.defaultIndex, 0);
  const offered = omnibar.rows('cctv near austin', {
    workflows: CORE_WORKFLOWS,
  });
  assert.notEqual(offered.rows[0].kind, 'workflow', 'the layer leads');
  const at = offered.rows.findIndex((row) => row.kind === 'workflow');
  assert.ok(at > 0);
  assert.ok(
    offered.rows.slice(at + 1).every((row) => row.kind === 'ask'),
    'before Ask GEV',
  );
  assert.equal(
    omnibar
      .rows('live cameras in Austin')
      .rows.some((row) => row.kind === 'workflow'),
    false,
    'no workflows registered, no row',
  );
});

test('a found place is an area when it has an extent, else a point; typed coordinates are a point', () => {
  assert.deepEqual(
    placeScope({
      name: 'Austin',
      latitude: 30.27,
      longitude: -97.74,
      extent: [-97.94, 30.52, -97.56, 30.1],
    }),
    {
      kind: 'aoi',
      geometry: 'polygon',
      positions: [
        { lat: 30.1, lon: -97.94 },
        { lat: 30.52, lon: -97.94 },
        { lat: 30.52, lon: -97.56 },
        { lat: 30.1, lon: -97.56 },
      ],
      name: 'Austin',
    },
  );
  assert.deepEqual(
    placeScope({ name: 'Kyiv', latitude: 50.45, longitude: 30.52 }),
    {
      kind: 'aoi',
      geometry: 'point',
      positions: [{ lat: 50.45, lon: 30.52 }],
      name: 'Kyiv',
    },
  );
  assert.equal(placeScope({ name: 'Nowhere' }), null);
  const at = (text) => {
    const found = typedCoordinates(text);
    return found && [found.latitude, found.longitude];
  };
  assert.deepEqual(at('50.45, 30.52'), [50.45, 30.52]);
  assert.deepEqual(at('-33.9 151.2'), [-33.9, 151.2]);
  // Every form search reads, not decimals alone.
  assert.deepEqual(at('50.45N, 30.52E'), [50.45, 30.52]);
  assert.deepEqual(at('geo:50.45,30.52'), [50.45, 30.52]);
  const dms = at('50°27′N 30°31′E');
  assert.ok(
    Math.abs(dms[0] - 50.45) < 1e-9 && Math.abs(dms[1] - 30.5167) < 1e-3,
  );
  assert.equal(typeof typedCoordinates('50.45, 30.52').name, 'string');
  assert.equal(typedCoordinates('95, 10'), null);
  assert.equal(typedCoordinates('Austin'), null);
});

test('"drawn area", "selected area" and "this shape" are the drawn shape, never a place to look up', () => {
  const where = (line) => {
    const found = workflowAsk(line, CORE_WORKFLOWS);
    return found && [found.def.workflowId, found.place, found.where];
  };
  for (const line of [
    'get live cameras from drawn area',
    'live cameras in the drawn area',
    'live cameras in my drawn shape',
    'run live cameras on the selected area',
    'live cameras in this shape',
    'live cameras in the area I drew',
    'live cameras in the selection',
    'live cameras in my area',
  ])
    assert.deepEqual(where(line), ['live_cameras', null, 'drawn'], line);
  // A real place that only starts like one stays a place.
  assert.deepEqual(where('live cameras in Drawn Lake'), [
    'live_cameras',
    'Drawn Lake',
    'here',
  ]);
  assert.equal(
    workflowRow(workflowAsk('live cameras in the drawn area', CORE_WORKFLOWS))
      .hint,
    'Drawn area',
  );
});

test('"me" is here, "in this view" is the view, and a time or a subject is no place', () => {
  const where = (line) => {
    const found = workflowAsk(line, CORE_WORKFLOWS);
    return found && [found.def.workflowId, found.place, found.where];
  };
  assert.deepEqual(where('live cameras near me'), [
    'live_cameras',
    null,
    'here',
  ]);
  assert.deepEqual(where('satellite pass from my location'), [
    'satellite_pass',
    null,
    'here',
  ]);
  assert.deepEqual(where('live cameras in this view'), [
    'live_cameras',
    null,
    'view',
  ]);
  assert.deepEqual(where('run cctv in view'), ['live_cameras', null, 'view']);
  assert.deepEqual(where('live cameras here'), ['live_cameras', null, 'here']);
  for (const line of [
    'next satellite pass in 2 hours',
    'next satellite pass in the next 3 hours',
    'satellite pass tonight',
    'next satellite pass for the ISS',
  ])
    assert.equal(ask(line), null, line);
  assert.deepEqual(ask('next iss pass from Kyiv'), [
    'satellite_pass',
    'Kyiv',
    true,
  ]);
});

test('a second step after the place leaves the whole line to the rest of the omnibar', () => {
  for (const line of [
    'live cameras in Austin, then show flights',
    'live cameras in Austin and then zoom out',
    'live cameras here then show flights',
  ])
    assert.equal(ask(line), null, line);
  assert.deepEqual(ask('live cameras in Athens, please'), [
    'live_cameras',
    'Athens',
    true,
  ]);
});

test('a workflow answers to its title in the page language, written with spaces or without', (t) => {
  t.after(() => setLocale('en'));
  for (const [locale, line] of [
    ['fr', 'Caméras en direct ici'],
    ['ja', 'この場所のライブカメラ'],
    ['zh-CN', '此处的实时摄像头'],
  ]) {
    setLocale(locale);
    assert.deepEqual(ask(line), ['live_cameras', null, true], line);
  }
});

test('a workflow row that cannot start says why in the page language', (t) => {
  t.after(() => setLocale('en'));
  setLocale('fr');
  assert.equal(
    workflowRefusal('no_place', { place: 'Atlantide' }),
    'Aucun lieu trouvé pour Atlantide.',
  );
  assert.equal(
    workflowRefusal('busy', { name: 'Caméras en direct ici' }),
    "Caméras en direct ici est déjà en cours d'exécution.",
  );
  assert.match(workflowRefusal('nowhere'), /^Sélectionnez un élément/);
});

test('the row keeps the phrase the line used, so an ISS phrase runs for the ISS', () => {
  const found = workflowAsk('next iss pass from Kyiv', CORE_WORKFLOWS);
  assert.equal(found.phrase, 'next iss pass');
  assert.equal(workflowRow(found).phrase, 'next iss pass');
  assert.equal(
    workflowAsk('satellite pass here', CORE_WORKFLOWS).phrase,
    'satellite pass',
  );
});

test('"on" leads only the drawn shape or the view, so "on the map" or "on Monday" is no place', () => {
  for (const line of [
    'next satellite pass on Monday',
    'next satellite pass on January 12',
    'satellite pass on the ISS',
    'show live cameras on the map',
    'live cameras on the globe',
    'live cameras on screen',
    'live cameras on and flights on',
  ])
    assert.equal(ask(line), null, line);
  assert.equal(
    workflowAsk('run live cameras on the selected area', CORE_WORKFLOWS)?.where,
    'drawn',
  );
  assert.equal(
    workflowAsk('live cameras on this view', CORE_WORKFLOWS)?.where,
    'view',
  );
});

test('in German, the title of Satellite overhead pass alone offers it, and with a place Enter runs it', async (t) => {
  t.after(() => setLocale('en'));
  await setLocale('de');
  const passes = CORE_WORKFLOWS.find(
    (def) => def.workflowId === 'satellite_pass',
  );
  const title = translateKnown(passes.title);
  const ask = (line) => {
    const found = workflowAsk(line, CORE_WORKFLOWS);
    return found && [found.def.workflowId, found.place, found.asked];
  };
  assert.deepEqual(ask(title), ['satellite_pass', null, false], title);
  assert.deepEqual(ask(`${title} in Berlin`), [
    'satellite_pass',
    'Berlin',
    true,
  ]);
});

test('a workflow\u2019s name alone offers its Setup first, in the page language too', (t) => {
  t.after(() => setLocale('en'));
  const museum = {
    name: 'Detection Museum',
    latitude: 13.4,
    longitude: 103.9,
    region: 'Cambodia',
  };
  const check = (def, line) => {
    const { rows, defaultIndex } = createOmnibar({ layers: [] }).rows(line, {
      workflows: [...CORE_WORKFLOWS, DARK],
      places: [museum],
    });
    assert.equal(rows[0].kind, 'workflow', line);
    assert.equal(rows[0].workflowId, def.workflowId, line);
    assert.equal(defaultIndex, 0, line);
    // A title that says "here" names its place and runs there.
    assert.equal(Boolean(rows[0].setup), !/here$/i.test(def.title), line);
  };
  const DARK = {
    ...CORE_WORKFLOWS[0],
    workflowId: 'dark_vessel_detection',
    title: 'Dark Vessel Detection',
    phrases: ['dark vessels'],
  };
  for (const def of [...CORE_WORKFLOWS, DARK]) {
    check(def, def.title);
    check(def, `${def.title.toLowerCase()}?`);
  }
  for (const locale of ['fr', 'ja', 'ru']) {
    setLocale(locale);
    for (const def of CORE_WORKFLOWS) check(def, translateKnown(def.title));
  }
  setLocale('en');
  assert.equal(workflowAsk('traffic cameras', CORE_WORKFLOWS).setup, true);
  assert.equal(
    workflowAsk('live cameras in Austin', CORE_WORKFLOWS).setup,
    undefined,
  );
  assert.equal(workflowAsk('show cctv', CORE_WORKFLOWS), null);
});

test('a layer the line names keeps the first row and Enter, with Setup below it', () => {
  const named = (workflowId, title) => ({
    ...CORE_WORKFLOWS[0],
    workflowId,
    title,
    phrases: [],
  });
  const workflows = [
    ...CORE_WORKFLOWS,
    named('directions', 'Directions'),
    named('recent_imagery', 'Recent imagery'),
    named('dark_vessel_detection', 'Dark Vessel Detection'),
  ];
  const omnibar = createOmnibar({
    layers: [
      { id: 'cctv', name: 'CCTV', enabled: false },
      { id: 'directions', name: 'Directions', enabled: false },
      { id: 'recent-imagery', name: 'Recent Imagery', enabled: false },
      { id: 'ais-live-vessels', name: 'Live Vessels', enabled: false },
    ],
  });
  for (const [line, layer, workflowId] of [
    ['live cameras', 'cctv', 'live_cameras'],
    ['show me live cameras', 'cctv', 'live_cameras'],
    ['recent imagery', 'recent-imagery', 'recent_imagery'],
    ['directions', 'directions', 'directions'],
  ]) {
    const { rows, defaultIndex } = omnibar.rows(line, { workflows });
    assert.deepEqual([rows[0].kind, rows[0].id], ['layer', layer], line);
    assert.equal(defaultIndex, 0, line);
    assert.deepEqual(
      [rows[1].workflowId, rows[1].setup],
      [workflowId, true],
      line,
    );
  }
  // No layer answers to these: Setup leads and Enter opens it.
  for (const line of ['dark vessel detection', 'traffic cameras']) {
    const { rows, defaultIndex } = omnibar.rows(line, { workflows });
    assert.equal(rows[0].setup, true, line);
    assert.equal(defaultIndex, 0, line);
  }
});
