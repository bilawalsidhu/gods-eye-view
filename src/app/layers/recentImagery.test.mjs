import test from 'node:test';
import assert from 'node:assert/strict';
import { createApplicationRecentImagery } from './recentImagery.js';

test('the application offers 10 m only for a source with a COG client', () => {
  const source = {
    search: async () => ({ candidates: [], errors: [] }),
    getThumbnail: async () => new Response(null),
    getTileTemplate: () => '',
  };
  const without = createApplicationRecentImagery({ source });
  const withCog = createApplicationRecentImagery({
    source: {
      ...source,
      cog: { tile: async () => ({ bytes: null, drawn: false }) },
    },
  });
  const ids = (layer) =>
    layer.getRowControls().segmented.options.map((o) => o.id);
  assert.deepEqual(ids(without), ['detail-30m', 'detail-250m']);
  assert.deepEqual(ids(withCog), ['detail-10m', 'detail-30m', 'detail-250m']);
  without.destroy();
  withCog.destroy();
});
