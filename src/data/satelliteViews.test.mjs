import assert from 'node:assert/strict';
import test from 'node:test';
import {
  registerSatelliteViews,
  SATELLITE_DOT_FALLBACK,
  SATELLITE_SUBJECT_BASE_PX,
  SATELLITE_VIEWS,
  satelliteViewMeta,
  satelliteViewRef,
  satelliteViewSubject,
} from './satelliteViews.js';
import { VIEW_RINGS_MAX, viewLayout } from './viewSheet.js';
import manifest from './satelliteViews.json' with { type: 'json' };

const EXPECTED_SUBJECTS = [
  'iss',
  'tiangong',
  'imaging',
  'telecom',
  'starlink',
  'probes',
  'debrisRB',
  'debrisFrag',
];

test('satellite view sheet manifest satisfies viewLayout with full 0..170 deg sky coverage', () => {
  const layout = viewLayout(SATELLITE_VIEWS.sheet);
  assert.equal(layout.rings.length, VIEW_RINGS_MAX);
  assert.equal(manifest.ringStepDeg, 10);
  assert.equal(
    (layout.rings.length - 1) * manifest.ringStepDeg,
    170,
    'covers 0..170 deg for both globe and ground/Cockpit sky views',
  );
  assert.equal(layout.frames, 226);
  assert.equal(SATELLITE_VIEWS.frames, 226);
  assert.ok(
    EXPECTED_SUBJECTS.length * layout.frames <= layout.columns * layout.rows,
    'all subjects fit inside the sheet grid',
  );
  for (const [i, name] of EXPECTED_SUBJECTS.entries()) {
    assert.equal(SATELLITE_VIEWS.subjects[name], i * layout.frames);
    const meta = satelliteViewMeta(name);
    assert.ok(meta.radiusM > 0, `${name} records positive radiusM`);
    assert.ok(meta.renderRadiusM > 0, `${name} records positive renderRadiusM`);
    assert.ok(meta.spanM > 0, `${name} records positive spanM`);
    assert.ok(SATELLITE_SUBJECT_BASE_PX[name] >= 14);
  }
});

test('satelliteViewSubject maps stations, classes, rocket bodies and fragments cleanly', () => {
  assert.equal(satelliteViewSubject({ noradId: 25544 }), 'iss');
  assert.equal(satelliteViewSubject({ noradId: 48274 }), 'tiangong');
  assert.equal(
    satelliteViewSubject({ satelliteClass: 'stations', name: 'CSS (WENTIAN)' }),
    'tiangong',
  );
  assert.equal(
    satelliteViewSubject({ satelliteClass: 'stations', name: 'SOYUZ MS-26' }),
    'probes',
  );
  assert.equal(satelliteViewSubject({ satelliteClass: 'imaging' }), 'imaging');
  assert.equal(satelliteViewSubject({ satelliteClass: 'telecom' }), 'telecom');
  assert.equal(
    satelliteViewSubject({ satelliteClass: 'starlink' }),
    'starlink',
  );
  assert.equal(satelliteViewSubject({ satelliteClass: 'probes' }), 'probes');
  assert.equal(
    satelliteViewSubject({
      satelliteClass: 'debris',
      satcat: { objectType: 'R/B' },
    }),
    'debrisRB',
  );
  assert.equal(
    satelliteViewSubject({
      satelliteClass: 'debris',
      name: 'FALCON 9 R/B',
    }),
    'debrisRB',
  );
  assert.equal(
    satelliteViewSubject({
      satelliteClass: 'debris',
      satcat: { objectType: 'DEB' },
      name: 'COSMOS 1408 DEB',
    }),
    'debrisFrag',
  );
});

test('satelliteViewRef returns frozen singleton refs carrying a dot fallback', () => {
  const a = satelliteViewRef('iss');
  const b = satelliteViewRef('iss');
  assert.equal(a, b);
  assert.equal(a.views, 'satellite-views');
  assert.equal(a.first, 0);
  assert.equal(a.fallback, SATELLITE_DOT_FALLBACK);
  assert.equal(satelliteViewRef('nonexistent'), null);
});

test('registerSatelliteViews registers once per draw port, only with viewSheets capability', () => {
  const calls = [];
  const drawPort = {
    views(id, sheet) {
      calls.push([id, sheet]);
    },
  };
  assert.equal(registerSatelliteViews(drawPort, new Set()), false);
  assert.equal(calls.length, 0);

  const caps = new Set(['viewSheets']);
  assert.equal(
    registerSatelliteViews(drawPort, caps, (u) => `/cdn${u}`),
    true,
  );
  assert.equal(calls.length, 1);
  assert.equal(calls[0][0], 'satellite-views');
  assert.equal(
    calls[0][1].image,
    `/cdn/sprites/satellite-views.webp?v=${manifest.revision}`,
  );
  assert.equal(
    calls[0][1].halfImage,
    `/cdn/sprites/satellite-views-half.webp?v=${manifest.revision}`,
  );

  // Idempotent on the same draw port.
  assert.equal(registerSatelliteViews(drawPort, caps), true);
  assert.equal(calls.length, 1);
});
