import assert from 'node:assert/strict';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

import * as fleet from './index.js';
import * as fleetModels from '../data/fleetModels.js';
import * as policy from '../layers/flights/policy.js';
import * as partDrivers from '../data/modelPartDrivers.js';
import * as vesselSprites from '../data/vesselSprites.js';

test('hands out the layers’ own functions and constants, not copies', () => {
  assert.equal(fleet.loadFleetModelSet, fleetModels.loadFleetModelSet);
  assert.equal(fleet.fleetModelSet, fleetModels.fleetModelSet);
  assert.equal(fleet.resolveAircraft, fleetModels.resolveAircraft);
  assert.equal(fleet.resolveVessel, fleetModels.resolveVessel);
  assert.equal(fleet.FLEET_MODEL_POLICY, policy.FLEET_MODEL_POLICY);
  assert.equal(fleet.MODEL_WHITE, policy.MODEL_WHITE);
  assert.equal(fleet.vesselPartState, partDrivers.vesselPartState);
  assert.equal(fleet.vesselSprite, vesselSprites.vesselSprite);
});

test('the handover is the aircraft layers’ distances, the policy every fleet layer takes', () => {
  assert.equal(fleet.FLEET_MODEL_POLICY.addM, fleet.MODEL_ADD_M);
  assert.equal(fleet.FLEET_MODEL_POLICY.keepM, fleet.MODEL_KEEP_M);
  assert.equal(
    fleet.FLEET_MODEL_POLICY.altitudeCeilingM,
    fleet.MODEL_ALT_CEIL_M,
  );
  assert.ok(fleet.MODEL_KEEP_M > fleet.MODEL_ADD_M);
});

test('a vessel kind’s hull sprite is an SVG data URI, the same each time', () => {
  const hull = fleet.vesselSprite(fleet.vesselKind('70'));
  assert.match(hull, /^data:image\/svg\+xml;base64,/);
  assert.equal(fleet.vesselSprite('cargo'), hull);
  assert.notEqual(fleet.aidSprite(), hull);
});

test('hands out the layers’ own view sheets, not copies', async () => {
  const aircraft = await import('../data/aircraftViews.js');
  const transit = await import('../data/transitViews.js');
  const satellites = await import('../data/satelliteViews.js');
  assert.equal(fleet.AIRCRAFT_VIEWS, aircraft.AIRCRAFT_VIEWS);
  assert.equal(fleet.aircraftViewRef, aircraft.aircraftViewRef);
  assert.equal(fleet.registerAircraftViews, aircraft.registerAircraftViews);
  assert.equal(fleet.TRANSIT_VIEWS, transit.TRANSIT_VIEWS);
  assert.equal(fleet.transitViewRef, transit.transitViewRef);
  assert.equal(fleet.SATELLITE_VIEWS, satellites.SATELLITE_VIEWS);
  assert.equal(fleet.satelliteViewRef, satellites.satelliteViewRef);
  const vessels = await import('../data/vesselViews.js');
  assert.equal(fleet.VESSEL_VIEWS, vessels.VESSEL_VIEWS);
  assert.equal(fleet.vesselViewRef, vessels.vesselViewRef);
  assert.equal(fleet.registerVesselViews, vessels.registerVesselViews);
  const tanker = fleet.vesselViewRef(
    fleet.vesselShape('80'),
    fleet.vesselKind('80'),
  );
  assert.equal(tanker.views, fleet.VESSEL_VIEWS.id);
  assert.ok(Number.isInteger(tanker.first));
  // A port without `viewSheets` takes no sheet; one with it takes each once.
  const sheets = [];
  const port = { views: (id, sheet) => sheets.push([id, sheet.image]) };
  assert.equal(fleet.registerTransitViews(port, new Set()), false);
  const caps = new Set(['viewSheets']);
  assert.equal(fleet.registerTransitViews(port, caps), true);
  assert.equal(fleet.registerTransitViews(port, caps), true);
  assert.deepEqual(sheets, [
    [fleet.TRANSIT_VIEWS.id, fleet.TRANSIT_VIEWS.sheet.image],
  ]);
  const bus = fleet.transitViewRef('city_bus', 'data:image/svg+xml;base64,');
  assert.equal(bus.views, fleet.TRANSIT_VIEWS.id);
  assert.equal(bus.first, fleet.TRANSIT_VIEWS.subjects.city_bus);
});

test('declarations accept altitudeM, sarAircraft and nonVesselSprite vessel hints', () => {
  const dir = path.dirname(fileURLToPath(import.meta.url));
  const tmpDir = fs.mkdtempSync(path.join(os.tmpdir(), 'gev-fleet-dts-'));
  const probe = path.join(tmpDir, 'probe.ts');
  const fleetImport = path
    .relative(tmpDir, path.join(dir, 'index.js'))
    .replaceAll('\\', '/');
  fs.writeFileSync(
    probe,
    `import {
  nonVesselAircraftGlyph,
  nonVesselKind,
  nonVesselSprite,
  vesselModelSpec,
  type FleetModelSet,
} from '${fleetImport.startsWith('.') ? fleetImport : `./${fleetImport}`}';
declare const set: Pick<FleetModelSet, 'catalog' | 'types'>;
vesselModelSpec(set, { mmsi: '31937', altitudeM: 0 });
vesselModelSpec(set, { mmsi: '31937', sarAircraft: true });
nonVesselKind({ mmsi: '31937', altitudeM: 0, sarAircraft: true });
nonVesselAircraftGlyph({ type: 'Unknown', typeBroad: 'Helicopter' });
nonVesselSprite('aircraft', { type: 'Unknown', typeBroad: 'Helicopter' });
`,
  );
  try {
    const program = ts.createProgram([probe], {
      strict: true,
      noEmit: true,
      target: ts.ScriptTarget.ES2022,
      module: ts.ModuleKind.ESNext,
      moduleResolution: ts.ModuleResolutionKind.Bundler,
      lib: ['lib.es2022.d.ts', 'lib.dom.d.ts'],
      skipLibCheck: true,
      types: [],
    });
    const diagnostics = ts
      .getPreEmitDiagnostics(program)
      .map((d) => ts.flattenDiagnosticMessageText(d.messageText, '\n'));
    assert.deepEqual(diagnostics, []);
  } finally {
    fs.rmSync(tmpDir, { recursive: true, force: true });
  }
});
