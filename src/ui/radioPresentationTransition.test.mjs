import assert from 'node:assert/strict';
import { test } from 'node:test';
import { renderRadioState } from './radioPresentation.js';

function el() {
  const attrs = new Map();
  return {
    textContent: '',
    hidden: false,
    disabled: false,
    style: {},
    dataset: {},
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    setAttribute: (k, v) => attrs.set(k, String(v)),
    getAttribute: (k) => attrs.get(k),
    attrs,
  };
}

for (const lifecycleState of ['enabling', 'disabling']) {
  test(`Radio render survives the ${lifecycleState} transition`, () => {
    const prior = globalThis.document;
    globalThis.document = { getElementById: () => null };
    try {
      let shown = null;
      const ctx = {
        destroyed: false,
        _radioPanel: el(),
        store: { publish: (view) => (shown = view), publishTuner() {} },
        actions: {
          getLifecycle: () => ({
            lifecycleState,
            enabled: lifecycleState === 'disabling',
            uncertain: false,
          }),
          scheduleLayout() {},
        },
      };
      const state = {
        enabled: false,
        categories: [],
        filteredCount: 0,
        stationCount: 0,
        audioState: 'idle',
      };
      renderRadioState.call(ctx, state);
      assert.equal(shown.cockpit.enable.busy, true);
      // The word goes on the chip beside the toggle, in the chip's case.
      assert.equal(
        shown.cockpit.enable.status,
        lifecycleState[0].toUpperCase() + lifecycleState.slice(1),
      );
    } finally {
      globalThis.document = prior;
    }
  });
}
