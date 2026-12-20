import test from 'node:test';
import assert from 'node:assert/strict';
import { vec } from '../../geo/vector.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { createEnrichment } from './enrichment.js';

const pose = {
  position: vec(7e6),
  direction: vec(-1),
  up: vec(0, 0, 1),
  fovy: 1,
  aspectRatio: 1,
  near: 1,
  far: 1e7,
};

const layerState = (data, enqueue) => ({
  _viewer: {},
  records: { data },
  _enrich: { held: () => false, enqueue },
  _enrichAmbientBudget: 10,
  _icons: {
    show: true,
    ids: () => data.keys(),
    position: (_id, _t, out) => Object.assign(out, vec(6.4e6)),
  },
});

const ports = {
  services: { militaryRegistry: {}, aircraftPresentation: {} },
  parts: { icons: { _displayMs: () => 0 } },
};

const cases = [
  ['a bare type code', { typeCode: 'B738' }, true],
  ['a database type', { typeCode: 'B738', typeFromDatabase: true }, false],
  ['a type with its name', { typeCode: 'B738', typeName: 'BOEING' }, false],
  ['a dropped type', { typeFromDatabase: true, typeName: 'BOEING' }, true],
  ['no type', {}, true],
];

for (const [kind, fields, looked] of cases)
  test(`the on-screen sweep: ${kind}`, () => {
    const asked = [];
    const data = new Map([['a00001', fields]]);
    const flightState = layerState(data, (key) => asked.push(key));
    bindRenderer(flightState._viewer, { camera: { pose: () => pose } });
    createEnrichment({ flightState, ...ports })._sweepAmbientEnrichment();
    assert.deepEqual(asked, looked ? ['t:a00001'] : []);
  });
