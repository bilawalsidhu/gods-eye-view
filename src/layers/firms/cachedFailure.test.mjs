import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../../i18n/index.js';
import { createModel } from './model.js';
import { createQueries } from './queries.js';
import { updatedAgoText } from '../../ui/dataAge.js';
import { staleAgeMs } from '../../ui/layerRowState.js';

function stats(layerState) {
  const model = createModel({ services: { anchors: {} } });
  const { methods } = createQueries({
    layerState,
    components: { model },
    config: {},
  });
  return methods.getStats();
}

test('cached fires alone are no error; a refresh that fails after them is one', (context) => {
  const now = Date.UTC(2026, 10, 14, 12);
  context.mock.method(Date, 'now', () => now);
  setLocale('en');
  // A snapshot the proxy served from its cache, two hours old.
  const layerState = {
    _loading: false,
    _stale: true,
    _keyRequired: false,
    _error: null,
    _lastUpdate: now - 2 * 3_600_000,
    _at: null,
    _count: 3,
    _cellCount: 0,
    _fires: [{}, {}, {}],
  };
  let shown = stats(layerState);
  assert.equal(shown.error, null);
  assert.equal(shown.stale, true);
  // The row says the age (by the shared rule), so the label does not.
  assert.equal(shown.loadingLabel, '');
  assert.equal(updatedAgoText(staleAgeMs(shown, now)), 'Updated 2 h ago');
  // The next request fails: the cached fires stay, and the failure shows.
  layerState._error = 'live feed unavailable';
  shown = stats(layerState);
  assert.equal(shown.error, 'live feed unavailable');
  assert.equal(shown.loadingLabel, 'live feed unavailable');
  assert.equal(shown.count, 3);
});
