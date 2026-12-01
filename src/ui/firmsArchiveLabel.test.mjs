import assert from 'node:assert/strict';
import test from 'node:test';
import { hazardReadNear } from './spotConditions.js';
import { setHazardSources } from './hazardSources.js';
import { formatUtcDayMonth, t as tr } from '../i18n/index.js';

function install(t, at) {
  t.mock.method(
    globalThis,
    'fetch',
    async () => new Response('down', { status: 503 }),
  );
  return setHazardSources({
    earthquakes: { getSnapshot: async () => [] },
    cyclones: { getSnapshot: async () => ({ storms: [] }) },
    'fire-perimeters': { getSnapshot: async () => ({ fires: [], pieces: [] }) },
    firms: {
      getSnapshot: async () => ({ at, fires: [{ lat: 35, lon: -108 }] }),
    },
  });
}

test('FIRMS detail distinguishes archive and rolling windows', async (t) => {
  const at = Date.UTC(2026, 9, 21, 15, 0);
  const restoreArchive = install(t, at);
  const archive = await hazardReadNear(35, -108, 50, {
    fires: true,
    force: true,
  });
  restoreArchive();
  const archived = archive.rows.find(({ kind }) => kind === 'hotspots');
  assert.equal(archived.title, '1 satellite fire hit');
  assert.equal(
    archived.detail,
    tr('24 h to {day} {time} UTC', {
      day: formatUtcDayMonth(at),
      time: '15:00',
    }),
  );

  const restoreLive = install(t, null);
  const live = await hazardReadNear(35, -108, 50, { fires: true, force: true });
  restoreLive();
  assert.equal(
    live.rows.find(({ kind }) => kind === 'hotspots').detail,
    tr('last day'),
  );
});
