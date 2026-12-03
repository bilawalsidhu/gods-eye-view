// An in_view result of 12 visible entities plus a near-cap Context panel
// overflows the 12,000-byte text-tool budget, and boundedToolResult replaces a
// whole field (the larger of `visible` and `panel`). Without the panel (main),
// the same scene and visible list fit.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { fitEntityContextResult } from './gevActions.js';
import { fitPanel } from '../ui/panelContext.js';
import { responseInstructionForToolResult } from './realtimeProtocol.js';
import { boundedToolResult } from './textProtocol.js';

const pad = (n) => 'x'.repeat(n);
const entity = (i) => ({
  id: `e${i}`,
  name: `Entity ${i}`,
  layerId: 'local-power-plants',
  layerName: 'Power Plants',
  source: 'osm',
  latitude: 30.1,
  longitude: -97.7,
  properties: {
    name: `Plant ${i}`,
    operator: pad(60),
    owner: pad(40),
    'addr:city': 'Austin',
    'addr:state': 'TX',
    capacity: '500 MW',
    output: '400',
    osm_id: '123456789',
    source: 'survey',
    a: pad(30),
    b: pad(30),
    c: pad(30),
  },
  active: true,
});

test('an in_view result keeps both its visible list and its panel', () => {
  const result = {
    ok: true,
    action: 'get_entity_context',
    scope: 'in_view',
    scene: { label: pad(900) },
    selected: null,
    visible: Array.from({ length: 12 }, (_, i) => entity(i)),
    count: 12,
    visibleScanSkipped: false,
    panel: { shows: 'view', view: { pad: pad(5700) } }, // under the 6,000-byte panel cap
  };
  const { panel, ...withoutPanel } = result;
  assert.notEqual(
    boundedToolResult(withoutPanel).visible,
    '[omitted oversized field]',
    'fits without the panel',
  );
  const out = boundedToolResult({
    ...fitEntityContextResult(result),
    responseGuidance: 'Answer briefly.',
  });
  assert.notEqual(out.visible, '[omitted oversized field]');
  assert.notEqual(out.panel, '[omitted oversized field]');
});

test('a tighter tool budget can shrink an already compacted Context panel', () => {
  const center = { lat: 30, lon: -97 };
  const layer = {
    layerId: 'local-power-plants',
    count: 1,
    items: [{ title: pad(6100) }],
    beyond: [],
  };
  const panel = fitPanel({ shows: 'view', view: { center, layers: [layer] } });
  assert.equal(panel.truncated, true);
  assert.equal(panel.view.layers[0].items, undefined);
  const out = fitEntityContextResult({
    ok: true,
    action: 'get_entity_context',
    scope: 'in_view',
    scene: { label: pad(11700) },
    visible: [entity(1)],
    count: 1,
    panel,
  });
  assert.equal(out.panel.shows, 'view');
  assert.deepEqual(out.panel.view.center, center);
  assert.ok(Buffer.byteLength(JSON.stringify(out)) <= 12000);
});

test('a selected tool response keeps the open card when the scene and panel together exceed the chat budget', () => {
  const selected = entity(1);
  const result = {
    ok: true,
    action: 'get_entity_context',
    scope: 'selected',
    selected: {
      ...selected,
      properties: { ...selected.properties, owner: pad(700) },
    },
    scene: { label: pad(5150) },
    panel: {
      shows: 'item',
      item: {
        id: selected.id,
        title: selected.name,
        facts: Array.from({ length: 12 }, () => ({
          label: pad(145),
          value: '界'.repeat(104),
        })),
      },
    },
  };
  const packed = boundedToolResult({
    ...fitEntityContextResult(result),
    responseGuidance: responseInstructionForToolResult(result),
  });
  assert.equal(packed.panel.item.id, selected.id);
  assert.equal(packed.selected.id, selected.id);
  assert.ok(!('count' in packed));
});
