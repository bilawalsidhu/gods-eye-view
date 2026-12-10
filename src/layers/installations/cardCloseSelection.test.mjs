// src/layers/installations/cardCloseSelection.test.mjs — closing a mapped
// installation's Context card lets the site go on the map: the layer's
// `clearSelection`, which the card bridge calls (CARD_HELD_SELECTIONS in
// src/ui/entityContextBridge.js), clears the selected site and this layer's
// shared context, and nothing of another layer.
import assert from 'node:assert/strict';
import test from 'node:test';
import { createControls } from './controls.js';
import { createSelection } from './selection.js';

const RECORDS = ['w1', 'w2'].map((key) => ({
  id: `osm:military:${key}`,
  kind: 'installation',
  name: `Site ${key}`,
  class: 'base',
  latitude: 10,
  longitude: 20,
}));

function layer({ selectedId, contextSelection }) {
  // The shared context store's one selection, as `{layerId, id}`.
  const context = { selected: contextSelection, clearedFor: [] };
  const renders = [];
  const state = {
    enabled: true,
    sets: {},
    records: RECORDS,
    recordById: new Map(RECORDS.map((r) => [r.id, r])),
    selectedId,
  };
  const parts = {
    rendering: {
      installationSurfaceHeightM: () => 0,
      // What draws the badge, label and footprint from `selectedId`.
      renderRecords: () => renders.push(state.selectedId),
    },
  };
  const ctx = {
    state,
    services: {
      context: {
        getSelectedEntityContext: () => context.selected,
        // As contextStore.js: only a selection of that layer is cleared.
        clearSelectedEntityContextForLayer(layerId) {
          context.clearedFor.push(layerId);
          if (context.selected?.layerId === layerId) context.selected = null;
        },
      },
    },
    parts,
    source: {},
    overlayHost: {},
  };
  parts.selection = createSelection(ctx);
  return { state, context, renders, methods: createControls(ctx).methods };
}

test("closing the selected site's card clears the map selection and draws the site at rest", () => {
  const id = RECORDS[0].id;
  const h = layer({
    selectedId: id,
    contextSelection: { layerId: 'military-installations', id },
  });
  assert.equal(h.methods.isSelected(id), true);
  assert.equal(h.methods.clearSelection(id), true);
  assert.equal(h.state.selectedId, null);
  assert.equal(h.methods.isSelected(id), false);
  assert.equal(h.context.selected, null);
  // Drawn again with no selected site: resting badge, label and outline.
  assert.deepEqual(h.renders, [null]);
  // Nothing left to let go.
  assert.equal(h.methods.clearSelection(id), false);
  assert.deepEqual(h.renders, [null]);
});

test("a card of another site, or another layer's selection, is left alone", () => {
  const id = RECORDS[0].id;
  const aircraft = { layerId: 'flights', id: 'abc123' };
  const h = layer({ selectedId: id, contextSelection: aircraft });
  // The card that closed was not the selected site's.
  assert.equal(h.methods.isSelected(RECORDS[1].id), false);
  assert.equal(h.methods.clearSelection(RECORDS[1].id), false);
  assert.equal(h.state.selectedId, id);
  assert.deepEqual(h.renders, []);
  // Letting the site go asks only for this layer's context: the aircraft
  // another layer selected stays selected.
  assert.equal(h.methods.clearSelection(id), true);
  assert.deepEqual(h.context.clearedFor, ['military-installations']);
  assert.equal(h.context.selected, aircraft);
});
