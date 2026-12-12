import assert from 'node:assert/strict';
import test from 'node:test';
import {
  createParkingLayer,
  createParkingSource,
  parkingCardDetails,
  PARKING_POLL_MS,
} from './index.js';
import { layerFeedState } from '../../data/feedState.js';
import { fromDegrees, toLonLatH } from '../../geo/index.js';
import * as picking from '../../data/pickRegistry.js';
import { fakeInput } from '../../input/testDoubles.mjs';
import { bindFakeDraw } from '../../testSupport/fakeDrawPort.mjs';

const READ_AT = Date.UTC(2026, 9, 24, 2, 12);
/** A live garage unless `extra` says otherwise. */
const site = (id, extra = {}) => ({
  id: `parking:${id}`,
  siteId: Number(String(id).replace(/\D/g, '')) || 1,
  sourceId: 64,
  name: id,
  operator: null,
  address: null,
  type: 'UNDERGROUND',
  latitude: 48.776,
  longitude: 9.18,
  capacity: 200,
  free: 120,
  liveCapacity: 200,
  updatedAt: READ_AT,
  disabled: null,
  charging: null,
  url: null,
  contributor: null,
  ...extra,
});
const snapshot = (records, extra = {}) => ({
  records,
  zoomIn: false,
  partial: false,
  saturated: false,
  observedAt: READ_AT,
  ...extra,
});

/**
 * Two Stuttgart sites exactly as ParkAPI v3 answered on 2026-12-12 (fields no
 * reader looks at left out): one with a live free count, one that is flagged
 * live but publishes no free count.
 */
const LIVE_SITES = [
  {
    source_id: 64,
    name: 'Hofdiener',
    operator_name: 'PBW Parkraumgesellschaft Baden-Württenberg mbH',
    public_url: 'https://www.pbw.de/parken/detail/233',
    address: 'Schellingstraße 25 B',
    type: 'CAR_PARK',
    purpose: 'CAR',
    has_realtime_data: true,
    realtime_data_updated_at: '2026-12-12T17:58:00Z',
    lat: 48.77991,
    lon: 9.17281,
    capacity: 366,
    realtime_capacity: 366,
    realtime_free_capacity: 60,
    id: 41786,
    restrictions: [
      {
        type: 'WOMEN',
        capacity: 33,
      },
      {
        type: 'DISABLED',
        capacity: 7,
      },
      {
        type: 'CHARGING',
        capacity: 10,
      },
    ],
  },
  {
    source_id: 7,
    name: 'Parkgarage Landesbibliothek',
    operator_name: 'Parkraumgesellschaft Baden-Württemberg mbH',
    public_url: 'https://www.pbw.de/?menu=parkplatz-finder&search=*244',
    address: 'Konrad-Adenauer-Straße 10, 70173 Stuttgart',
    type: 'UNDERGROUND',
    purpose: 'CAR',
    has_realtime_data: true,
    realtime_data_updated_at: '2026-12-12T17:57:49Z',
    lat: 48.7772151,
    lon: 9.1843155,
    capacity: 266,
    id: 402,
    restrictions: [
      {
        type: 'DISABLED',
        capacity: 4,
      },
      {
        type: 'WOMEN',
        capacity: 33,
      },
      {
        type: 'CHARGING',
        capacity: 32,
      },
    ],
  },
];

const SET_ID = 'parking:points';
const CARD_SOURCE = 'parking';
/** The ground at the middle of the view: central Stuttgart. */
const FOCUS = fromDegrees(9.18, 48.776, 0);
// Another layer's picks, as the pick registry names their owner.
picking.registerPickOwner('flights', (id) => id.startsWith('flight:'));

/** A camera port: a pose, its events, its flights and what it follows. */
function cameraDouble(height = 2000) {
  const listeners = new Map();
  const flights = [];
  const camera = {
    followed: null,
    rectangle: null,
    pose: () => ({
      position: fromDegrees(9.18, 48.776, height),
      heading: 0,
      height,
    }),
    viewRectangle: () => camera.rectangle,
    on(event, callback) {
      if (!listeners.has(event)) listeners.set(event, new Set());
      listeners.get(event).add(callback);
      return () => listeners.get(event).delete(callback);
    },
    flyToBounds(sphere, options) {
      flights.push({ sphere, options });
    },
  };
  return {
    camera,
    flights,
    listenerCount: (event) => listeners.get(event)?.size ?? 0,
    emit: (event) => {
      for (const callback of [...(listeners.get(event) ?? [])]) callback();
    },
  };
}

/**
 * The real layer over a fake draw port, camera, card host and the
 * application's input dispatcher on a fake pointer.
 */
function harness(
  getSites,
  {
    query = { pickEllipsoid: () => FOCUS },
    panel = undefined,
    height = 2000,
  } = {},
) {
  const cards = new Map();
  const credits = [];
  const opened = [];
  const renders = [];
  const boxes = [];
  const cardHits = { top: null };
  // The shared selection store, as the application's context store behaves:
  // records by id, one selection, and a cleared event with its reason.
  const store = { entities: new Map(), selectedId: null };
  const cleared = [];
  const context = {
    registerEntityContext: (carrier, metadata) => {
      carrier.contextId = metadata.id;
      store.entities.set(metadata.id, metadata);
    },
    selectEntityContext: (carrier) => {
      store.selectedId = carrier.contextId;
    },
    clearSelectedEntityContextForLayer: (layerId, options) => {
      if (store.selectedId === null) return;
      store.selectedId = null;
      cleared.push({ layerId, ...options });
    },
    removeEntityContextsForLayer: (layerId, { retainIds } = {}) => {
      for (const [id, record] of store.entities)
        if (record.layerId === layerId && !retainIds?.has(id))
          store.entities.delete(id);
      if (store.selectedId && !store.entities.has(store.selectedId)) {
        store.selectedId = null;
        cleared.push({ layerId, evicted: true });
      }
    },
  };
  let picked;
  let destroyed = 0;
  const viewer = { scene: { pick: () => picked } };
  const rig = cameraDouble(height);
  const { draw } = bindFakeDraw(viewer, {
    canvas: { clientWidth: 800, clientHeight: 600 },
    camera: rig.camera,
    query,
    frame: { requestRender: (reason) => renders.push(reason) },
  });
  const input = fakeInput(viewer);
  picking.setClickCardHitTest(() => cardHits.top);
  const layer = createParkingLayer({
    source: {
      getSites: (box, options) => (boxes.push(box), getSites(box, options)),
      destroy: () => destroyed++,
      label: 'MobiData BW · ParkAPI',
      attribution: { description: 'MobiData BW · ParkAPI, dl-de/by-2-0' },
    },
    overlayHost: {
      setEntries: (id, entries) => cards.set(id, entries),
      setVisible() {},
      clearSource: (id) => cards.delete(id),
    },
    picking,
    openExternal: (url) => opened.push(url),
    credits: {
      PARKING_CREDIT: { key: 'mobidata-bw-parkapi', html: 'credit' },
      registerDynamicCredit: (_viewer, credit) => credits.push(credit.key),
    },
    groundFloor: { cachedGroundFloor: () => 245 },
    context,
  });
  layer.init(viewer, { panel });
  layer.enable();
  const set = () => draw.set(SET_ID);
  return {
    layer,
    viewer,
    draw,
    credits,
    opened,
    renders,
    boxes,
    flights: rig.flights,
    camera: rig,
    cardHits,
    input,
    store,
    cleared,
    get destroyed() {
      return destroyed;
    },
    set,
    items: () => [...(set()?.items.values() ?? [])],
    item: (id) => set()?.items.get(id),
    card: () => cards.get(CARD_SOURCE)?.[0] ?? null,
    /** A click on the point of site `id` (or on empty map without one). */
    click(id) {
      picked = id ? { id: { set: SET_ID, id } } : undefined;
      input.tap();
    },
    /** A click on a point another layer owns. */
    clickOther(id) {
      picked = { id: { set: 'flights:icons', id } };
      input.tap();
    },
    destroy() {
      layer.destroy();
      input.destroy();
      picking.setClickCardHitTest(null);
    },
  };
}

const settle = () => new Promise((resolve) => setImmediate(resolve));

test('the layer requires a parking-site source', () => {
  assert.throws(() => createParkingLayer(), /parking-site source/);
});

test('a read draws one point per site, coloured by its free share', async () => {
  const h = harness(async () =>
    snapshot([
      site('plenty', { free: 150 }),
      site('filling', { free: 30 }),
      site('full', { free: 3 }),
      site('static', { free: null, liveCapacity: null, updatedAt: null }),
    ]),
  );
  try {
    assert.equal(await h.layer.update(), true);
    assert.equal(h.items().length, 4);
    assert.equal(h.item('parking:plenty').color, '#3ddc84');
    assert.equal(h.item('parking:filling').color, '#ffb02e');
    assert.equal(h.item('parking:full').color, '#ff4d4f');
    assert.equal(h.item('parking:static').color, '#9aa4ad');
    assert.deepEqual(h.item('parking:plenty').pos, fromDegrees(9.18, 48.776));
    const stats = h.layer.getStats();
    assert.equal(stats.count, 4);
    assert.equal(stats.countLabel, '4 sites · 3 live');
    assert.equal(stats.status, 'ready');
    assert.equal(stats.observedAt, READ_AT);
    assert.equal(layerFeedState(stats), 'nominal');
    assert.deepEqual(h.credits, ['mobidata-bw-parkapi']);
    assert.equal(picking.findPickOwner('parking:plenty'), 'parking');
    assert.deepEqual(
      h.layer.getRowControls().legend.map((entry) => entry.count),
      [1, 1, 1, 1],
    );
  } finally {
    h.destroy();
  }
});

test('bigger garages draw bigger points', async () => {
  const h = harness(async () =>
    snapshot([
      site('small', { capacity: 10 }),
      site('big', { capacity: 2000 }),
      site('huge', { capacity: 50_000 }),
    ]),
  );
  try {
    await h.layer.update();
    assert.equal(h.item('parking:small').pixelSize, 7);
    assert.equal(h.item('parking:big').pixelSize, 11);
    assert.equal(h.item('parking:huge').pixelSize, 13, 'capped at 13 px');
  } finally {
    h.destroy();
  }
});

test('the renderer hides the far side of the globe: the set culls at the horizon, ignores depth and stands on the ground', async () => {
  const h = harness(async () =>
    snapshot([
      site('near'),
      // Sydney, on the far side of the globe from Stuttgart.
      site('farr', { latitude: -33.87, longitude: 151.2 }),
    ]),
  );
  try {
    assert.equal(h.set().spec.horizonCull, true);
    assert.equal(h.set().show, true, 'drawn while the layer is on');
    await h.layer.update();
    for (const item of h.items()) {
      assert.equal(item.disableDepthTest, Number.POSITIVE_INFINITY);
      assert.equal(item.height, 'clampGround');
    }
    h.layer.disable();
    assert.equal(h.set().show, false, 'hidden while the layer is off');
    assert.equal(h.items().length, 0);
  } finally {
    h.destroy();
  }
});

test('an empty read outside coverage says so honestly', async () => {
  const h = harness(async () => snapshot([], { observedAt: null }));
  try {
    assert.equal(await h.layer.update(), true);
    const stats = h.layer.getStats();
    assert.equal(stats.status, 'empty');
    assert.equal(stats.countLabel, '0 sites');
    assert.equal(stats.loadingLabel, 'No ParkAPI coverage in this view');
    assert.equal(layerFeedState(stats), 'nominal');
    assert.deepEqual(h.credits, []);
  } finally {
    h.destroy();
  }
});

test('a response landing after disable cannot redraw the scene', async () => {
  let release;
  let seen;
  const gate = new Promise((resolve) => {
    release = resolve;
  });
  const h = harness(async (_box, { signal }) => {
    seen = signal;
    await gate;
    return snapshot([site('a')]);
  });
  try {
    const pending = h.layer.update();
    h.layer.disable();
    assert.equal(seen.aborted, true, 'disable aborts the request in flight');
    release();
    assert.equal(await pending, false);
    assert.equal(h.items().length, 0);
    assert.equal(h.layer.getStats().count, 0);
  } finally {
    h.destroy();
  }
});

test('a superseded read never replaces the newer one', async () => {
  const releases = [];
  const h = harness(
    (_box, { signal }) =>
      new Promise((resolve, reject) => {
        signal.addEventListener('abort', () => reject(signal.reason));
        releases.push(resolve);
      }),
  );
  try {
    const older = h.layer.update();
    const newer = h.layer.update();
    releases[1](snapshot([site('new')]));
    releases[0](snapshot([site('old')]));
    assert.equal(await older, false);
    assert.equal(await newer, true);
    assert.deepEqual(
      h.items().map((item) => item.id),
      ['parking:new'],
    );
  } finally {
    h.destroy();
  }
});

test('a view too wide to read asks to zoom in and clears the points and the card', async () => {
  let reply = snapshot([site('a')]);
  const h = harness(async () => reply);
  try {
    await h.layer.update();
    h.click('parking:a');
    assert.ok(h.card(), 'the card is open');
    reply = snapshot([], { zoomIn: true, observedAt: null });
    await h.layer.update();
    assert.equal(h.card(), null, 'the card closes with its point');
    const stats = h.layer.getStats();
    assert.equal(stats.status, 'zoom-in');
    assert.equal(stats.count, 0);
    assert.equal(stats.countLabel, '');
    assert.equal(stats.observedAt, null);
    assert.equal(stats.loadingLabel, 'Zoom in to load parking sites');
    assert.equal(layerFeedState(stats), 'nominal');
    assert.equal(h.items().length, 0);
  } finally {
    h.destroy();
  }
});

test('a failed refresh keeps earlier sites as stale; with none it is unavailable', async () => {
  let fail = false;
  const h = harness(async () => {
    if (fail) throw new Error('ParkAPI HTTP 503');
    return snapshot([site('a')]);
  });
  try {
    await h.layer.update();
    fail = true;
    assert.equal(await h.layer.update(), false);
    let stats = h.layer.getStats();
    assert.equal(stats.stale, true);
    assert.equal(stats.status, 'stale');
    assert.equal(stats.error, 'ParkAPI HTTP 503');
    assert.equal(stats.count, 1, 'the points stay');
    assert.equal(h.items().length, 1);
    assert.equal(layerFeedState(stats), 'stale');
    assert.equal(stats.loadingLabel, 'Showing cached locations');
    fail = false;
    await h.layer.update();
    stats = h.layer.getStats();
    assert.equal(stats.stale, false);
    assert.equal(stats.error, null);
    assert.equal(layerFeedState(stats), 'nominal');
  } finally {
    h.destroy();
  }

  const empty = harness(async () => {
    throw new Error('ParkAPI network error');
  });
  try {
    await empty.layer.update();
    const stats = empty.layer.getStats();
    assert.equal(stats.stale, false);
    assert.equal(stats.status, 'unavailable');
    assert.equal(layerFeedState(stats), 'unavailable');
  } finally {
    empty.destroy();
  }
});

test('a capped read says so', async () => {
  const h = harness(async () => snapshot([site('a')], { saturated: true }));
  try {
    await h.layer.update();
    const stats = h.layer.getStats();
    assert.equal(stats.saturated, true);
    assert.equal(stats.loadingLabel, 'Coverage limited — zoom in');
  } finally {
    h.destroy();
  }
});

test('a click opens the card with the live count, type and restrictions', async () => {
  const h = harness(async () =>
    snapshot([
      site('a', {
        name: 'LBBW (Hbf.)',
        free: 992,
        capacity: 1290,
        liveCapacity: 1280,
        updatedAt: Date.now() - 4 * 60_000,
        disabled: 12,
        charging: 1,
        operator: 'Stuttgarter Parkraum GmbH',
        address: 'Heilbronner Straße 9, 70173 Stuttgart',
        contributor: 'Stadt Stuttgart',
      }),
      site('b', {
        name: null,
        type: 'OFF_STREET_PARKING_GROUND',
        free: null,
        liveCapacity: null,
        updatedAt: null,
        capacity: 40,
      }),
    ]),
  );
  try {
    await h.layer.update();
    assert.equal(h.card(), null, 'nothing selected yet');
    h.click('parking:a');
    let card = h.card();
    assert.equal(card.title, 'LBBW (Hbf.)');
    assert.deepEqual(card.details, [
      'PARKING · UNDERGROUND GARAGE',
      '992 FREE OF 1,280',
      'LIVE · UPDATED 4M AGO',
      '12 DISABLED SPACES · 1 CHARGING SPACE',
      'Stuttgarter Parkraum GmbH',
      'Heilbronner Straße 9, 70173 Stuttgart',
      'MobiData BW · ParkAPI, dl-de/by-2-0 · Stadt Stuttgart',
    ]);
    assert.equal(card.accent, '#3ddc84');
    // As every selected card: it comes and goes with the click, and hides
    // behind the planet.
    assert.equal(card.stateless, true);
    assert.equal(card.horizonCull, true);
    assert.equal(h.item('parking:a').color, '#ffffff');
    assert.equal(h.item('parking:a').pixelSize, 11 + 4, 'selected grows');
    // The card leads to the cached floor, not to sea level.
    const anchor = toLonLatH(card.position);
    assert.ok(Math.abs(anchor.height - 245) < 1e-6, String(anchor.height));
    assert.ok(Math.abs(anchor.lat - 48.776) < 1e-9);
    h.click('parking:b');
    card = h.card();
    assert.equal(card.title, 'Parking site');
    assert.deepEqual(card.details, [
      'PARKING · SURFACE CAR PARK',
      '40 SPACES · NO LIVE COUNT',
      'MobiData BW · ParkAPI, dl-de/by-2-0',
    ]);
    assert.equal(h.item('parking:a').color, '#3ddc84', 'the first is released');
    assert.equal(h.item('parking:b').color, '#ffffff');
    h.click('parking:b');
    assert.equal(
      h.card(),
      null,
      'clicking the selected site again releases it',
    );
    assert.equal(h.item('parking:b').color, '#9aa4ad');
    h.click('parking:a');
    h.click(null);
    assert.equal(h.card(), null, 'empty map releases it');
    assert.equal(h.item('parking:a').color, '#3ddc84');
  } finally {
    h.destroy();
  }
});

test('a live ParkAPI answer decodes into the card the click opens', async (t) => {
  // The card reads the records the source decodes, so this goes from the
  // provider's own JSON through the real source to the card.
  t.mock.timers.enable({
    apis: ['Date'],
    now: Date.parse('2026-12-12T18:00:00Z'),
  });
  const source = createParkingSource({
    now: () => Date.now(),
    fetchImpl: async (url) =>
      Response.json(
        String(url).includes('/sources')
          ? { items: [{ id: 64, attribution_contributor: '' }, { id: 7 }] }
          : { items: LIVE_SITES, total_count: LIVE_SITES.length },
      ),
  });
  const h = harness((box, options) => source.getSites(box, options));
  try {
    assert.equal(await h.layer.update(), true);
    assert.equal(h.items().length, 2);
    assert.equal(h.layer.getStats().countLabel, '2 sites · 1 live');
    h.click('parking:41786');
    assert.equal(h.card().title, 'Hofdiener');
    assert.deepEqual(h.card().details, [
      'PARKING · MULTI-STOREY CAR PARK',
      '60 FREE OF 366',
      'LIVE · UPDATED 2M AGO',
      '7 DISABLED SPACES · 10 CHARGING SPACES',
      'PBW Parkraumgesellschaft Baden-Württenberg mbH',
      'Schellingstraße 25 B',
      'MobiData BW · ParkAPI, dl-de/by-2-0',
    ]);
    assert.equal(h.item('parking:41786').color, '#ffffff', 'selected');
    // Flagged live, no free count: the card shows the capacity alone.
    h.click('parking:402');
    assert.deepEqual(h.card().details.slice(0, 2), [
      'PARKING · UNDERGROUND GARAGE',
      '266 SPACES · NO LIVE COUNT',
    ]);
    assert.equal(h.item('parking:402').color, '#ffffff', 'selected');
    // 60 free of 366 is 16%: amber once it is released.
    assert.equal(h.item('parking:41786').color, '#ffb02e');
    h.click(null);
    assert.equal(
      h.item('parking:402').color,
      '#9aa4ad',
      'grey without a count',
    );
  } finally {
    h.destroy();
  }
});

test('a site without a known capacity says only that it has no live count', () => {
  assert.deepEqual(
    parkingCardDetails(
      site('x', {
        type: 'OTHER',
        capacity: null,
        free: null,
        liveCapacity: null,
        updatedAt: null,
      }),
    ),
    ['PARKING', 'NO LIVE COUNT', 'MobiData BW · ParkAPI, dl-de/by-2-0'],
  );
});

test('a poll that keeps the selected site refreshes its card in place', async () => {
  let free = 120;
  const h = harness(async () => snapshot([site('a', { free })]));
  try {
    await h.layer.update();
    h.click('parking:a');
    free = 4;
    await h.layer.update();
    assert.equal(h.card().id, 'parking-card:parking:a');
    assert.equal(h.card().details[1], '4 FREE OF 200');
    assert.equal(
      h.item('parking:a').color,
      '#ffffff',
      'still drawn as selected',
    );
  } finally {
    h.destroy();
  }
});

test('every drawn site is described to the shared context, and the selected one is its selection', async () => {
  let sites = [site('a', { name: 'Stuttgart', free: 120 }), site('b')];
  const h = harness(async () => snapshot(sites));
  try {
    await h.layer.update();
    // A pick names the site: its point carries the carrier of its record.
    assert.deepEqual([...h.store.entities.keys()], ['parking:a', 'parking:b']);
    assert.equal(h.item('parking:a').meta.contextId, 'parking:a');
    assert.equal(h.store.selectedId, null, 'described, not selected');
    const record = h.store.entities.get('parking:a');
    assert.equal(record.layerId, 'parking');
    assert.equal(record.label, 'Stuttgart');
    assert.equal(record.source, 'MobiData BW · ParkAPI, dl-de/by-2-0');
    assert.deepEqual(record.properties, {
      name: 'Stuttgart',
      type: 'UNDERGROUND',
      capacity: 200,
      free: 120,
      updatedAt: READ_AT,
    });
    assert.equal(record.dataSource.id, SET_ID, 'hidden with the point set');
    h.click('parking:a');
    assert.equal(h.store.selectedId, 'parking:a');
    // A poll that keeps the site refreshes its readings and keeps its carrier.
    const carrier = h.item('parking:a').meta;
    sites = [site('a', { name: 'Stuttgart', free: 4 }), site('b')];
    await h.layer.update();
    assert.equal(h.store.entities.get('parking:a').properties.free, 4);
    assert.equal(h.item('parking:a').meta, carrier);
    assert.equal(h.store.selectedId, 'parking:a', 'still the selection');
    // Letting go clears the selection and leaves the sites described.
    h.click(null);
    assert.deepEqual(h.cleared.at(-1), { layerId: 'parking', evicted: false });
    assert.equal(h.store.entities.size, 2);
    // A read without a site drops its record; without the selected site the
    // selection goes with it, evicted and not let go.
    h.click('parking:a');
    sites = [site('c', { latitude: 49.01, longitude: 8.4 })];
    await h.layer.update();
    assert.deepEqual([...h.store.entities.keys()], ['parking:c']);
    assert.deepEqual(h.cleared.at(-1), { layerId: 'parking', evicted: true });
    // Switching the layer off withdraws every record.
    h.click('parking:c');
    h.layer.disable();
    assert.equal(h.store.selectedId, null);
    assert.equal(h.store.entities.size, 0);
  } finally {
    h.destroy();
  }
});

test('a read without the selected site closes its card', async () => {
  // Flying from one city to another replaces every record; a card left open
  // would point at a site no longer drawn.
  let reads = 0;
  const h = harness(async () =>
    snapshot(
      (reads += 1) === 1
        ? [site('a', { name: 'Stuttgart' })]
        : [site('b', { latitude: 49.01, longitude: 8.4, name: 'Karlsruhe' })],
    ),
  );
  try {
    await h.layer.update();
    h.click('parking:a');
    assert.equal(h.card().title, 'Stuttgart');
    await h.layer.update();
    assert.equal(h.card(), null);
    assert.equal(h.item('parking:b').color, '#3ddc84');
  } finally {
    h.destroy();
  }
});

test('another layer’s object or card on top leaves this selection alone; empty map releases it', async () => {
  const h = harness(async () => snapshot([site('a')]));
  try {
    await h.layer.update();
    h.click('parking:a');
    h.clickOther('flight:abc');
    assert.equal(h.card()?.title, 'a', 'another layer’s marker is its click');
    h.cardHits.top = { sourceId: 'flights', entryId: 'flight-card:abc' };
    h.click(null);
    assert.equal(h.card()?.title, 'a', 'another layer’s card takes the click');
    h.cardHits.top = null;
    h.click(null);
    assert.equal(h.card(), null);
  } finally {
    h.destroy();
  }
});

test('clicks reach the layer through the input dispatcher only while it is on', async () => {
  const h = harness(async () => snapshot([site('a')]));
  try {
    await h.layer.update();
    // The dispatcher holds the layer's click handler while it is on.
    assert.equal(h.input.input.subscriberCount(), 1);
    h.layer.disable();
    assert.equal(h.input.input.subscriberCount(), 0);
    h.click('parking:a');
    assert.equal(h.card(), null, 'a disabled layer takes no click');
    h.layer.enable();
    assert.equal(h.input.input.subscriberCount(), 1);
    h.layer.enable();
    assert.equal(
      h.input.input.subscriberCount(),
      1,
      'enable twice listens once',
    );
  } finally {
    h.destroy();
  }
});

test('SHOW NEAREST selects the closest loaded site and flies to it', async () => {
  const h = harness(async () =>
    snapshot([
      site('far', { latitude: 48.79, longitude: 9.2 }),
      site('near', { latitude: 48.7761, longitude: 9.1801 }),
    ]),
  );
  try {
    await h.layer.update();
    const [chip] = h.layer.getRowControls().chips;
    assert.equal(chip.label, 'SHOW NEAREST');
    assert.equal(chip.disabled, false);
    assert.equal(chip.onClick(), true);
    assert.equal(h.card().id, 'parking-card:parking:near');
    assert.equal(h.flights.length, 1);
    const { sphere, options } = h.flights[0];
    assert.equal(sphere.radius, 30);
    assert.ok(Math.abs(toLonLatH(sphere.center).height - 245) < 1e-6);
    assert.deepEqual(options.offset, {
      heading: 0,
      pitch: -Math.PI / 4,
      range: 800,
    });
    // A followed object keeps the camera: the chip is off and does nothing.
    h.camera.camera.followed = { key: 'flights:abc' };
    const followed = h.layer.getRowControls().chips[0];
    assert.equal(followed.disabled, true);
    assert.equal(followed.onClick(), false);
    assert.equal(h.flights.length, 1);
  } finally {
    h.destroy();
  }
});

test('OPERATOR PAGE opens only the selected site’s published link', async () => {
  const h = harness(async () =>
    snapshot([
      site('a', { url: 'https://example.org/garage' }),
      site('b', { url: null }),
    ]),
  );
  try {
    await h.layer.update();
    const page = () => h.layer.getRowControls().chips[1];
    assert.equal(page().disabled, true, 'nothing selected');
    h.click('parking:b');
    assert.equal(page().disabled, true, 'no published page');
    h.click('parking:a');
    assert.equal(page().disabled, false);
    assert.equal(page().onClick(), true);
    assert.deepEqual(h.opened, ['https://example.org/garage']);
  } finally {
    h.destroy();
  }
});

test('the panel is told when a load settles and when the selection changes', async () => {
  let invalidations = 0;
  const h = harness(async () => snapshot([site('a')]), {
    panel: { invalidate: () => invalidations++ },
  });
  try {
    await h.layer.update();
    const afterLoad = invalidations;
    assert.ok(afterLoad >= 1, 'a settled load repaints the row');
    h.click('parking:a');
    assert.ok(invalidations > afterLoad, 'a selection repaints the chips');
    const afterSelect = invalidations;
    h.click(null);
    assert.ok(invalidations > afterSelect, 'a release repaints them too');
  } finally {
    h.destroy();
  }
});

test('the layer re-reads free counts on its own poll until disabled', async (t) => {
  t.mock.timers.enable({ apis: ['setInterval'] });
  let reads = 0;
  const h = harness(async () => {
    reads += 1;
    return snapshot([site('a', { free: 100 - reads })]);
  });
  try {
    await h.layer.update();
    assert.equal(reads, 1);
    t.mock.timers.tick(PARKING_POLL_MS);
    await settle();
    assert.equal(reads, 2);
    assert.equal(h.layer.getStats().count, 1);
    h.layer.disable();
    t.mock.timers.tick(PARKING_POLL_MS * 2);
    await settle();
    assert.equal(reads, 2, 'no poll after disable');
    // Re-enabling runs one poll, not the old one beside a new one.
    h.layer.enable();
    t.mock.timers.tick(PARKING_POLL_MS);
    await settle();
    assert.equal(reads, 3);
    // The manager ticks the row itself only for a layer without an interval.
    assert.equal(h.layer.updateInterval, 0);
  } finally {
    h.destroy();
  }
});

test('the request box follows the ground at the view centre and the camera range', async () => {
  const h = harness(async () => snapshot([]));
  try {
    await h.layer.update();
    // 2,000 m above the ground: a box 2,000 m / 111,320 m per degree each way.
    const span = 2000 / 111_320;
    const [box] = h.boxes;
    assert.ok(Math.abs(box.south - (48.776 - span)) < 1e-6, box.south);
    assert.ok(Math.abs(box.north - (48.776 + span)) < 1e-6, box.north);
    const lonSpan = span / Math.cos((48.776 * Math.PI) / 180);
    assert.ok(Math.abs(box.west - (9.18 - lonSpan)) < 1e-6, box.west);
    assert.ok(Math.abs(box.east - (9.18 + lonSpan)) < 1e-6, box.east);
  } finally {
    h.destroy();
  }
});

test('a renderer that cannot pick the ellipsoid reads the view rectangle; sky reads nothing', async () => {
  const rectangle = { south: 48.76, west: 9.15, north: 48.79, east: 9.2 };
  const rectangular = harness(async () => snapshot([site('a')]), {
    query: {},
  });
  try {
    rectangular.camera.camera.rectangle = rectangle;
    await rectangular.layer.update();
    assert.deepEqual(rectangular.boxes, [rectangle]);
    // A rectangle across the antimeridian is never city-scale.
    rectangular.camera.camera.rectangle = {
      ...rectangle,
      west: 179,
      east: -179,
    };
    await rectangular.layer.update();
    assert.equal(rectangular.boxes.length, 1, 'no read for that view');
    assert.equal(rectangular.layer.getStats().status, 'zoom-in');
  } finally {
    rectangular.destroy();
  }
  const sky = harness(async () => snapshot([site('a')]), {
    query: { pickEllipsoid: () => null },
  });
  try {
    sky.camera.camera.rectangle = rectangle;
    assert.equal(await sky.layer.update(), true, 'zoom in is not a failure');
    assert.equal(sky.boxes.length, 0, 'over sky there is nothing to ask for');
    assert.equal(sky.layer.getStats().status, 'zoom-in');
  } finally {
    sky.destroy();
  }
});

test('switching the layer on from a whole-Earth view is not a failed update', async () => {
  // The manager turns a layer off again when its first update answers false.
  // A view no city fits in is a state the row names, not a failure.
  const h = harness(async () => snapshot([site('a')]), { height: 2e7 });
  try {
    assert.equal(await h.layer.update(), true);
    assert.equal(h.boxes.length, 0, 'no request for a view that wide');
    const stats = h.layer.getStats();
    assert.equal(stats.status, 'zoom-in');
    assert.equal(stats.loadingLabel, 'Zoom in to load parking sites');
    assert.equal(layerFeedState(stats), 'nominal');
  } finally {
    h.destroy();
  }
});

test('a camera that settles reads the view once, after the debounce', async (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const h = harness(async () => snapshot([site('a')]));
  try {
    h.camera.emit('moveEnd');
    h.camera.emit('moveEnd');
    assert.equal(h.boxes.length, 0, 'nothing is asked while it settles');
    t.mock.timers.tick(299);
    assert.equal(h.boxes.length, 0);
    t.mock.timers.tick(1);
    await settle();
    assert.equal(h.boxes.length, 1, 'two moves, one read');
    assert.equal(h.items().length, 1);
    // A disabled layer reads nothing when the camera settles.
    h.layer.disable();
    h.camera.emit('moveEnd');
    t.mock.timers.tick(1000);
    await settle();
    assert.equal(h.boxes.length, 1);
  } finally {
    h.destroy();
  }
});

test('disable draws nothing and destroy releases the set, listeners, pick owner, click handler and source cache', async () => {
  const h = harness(async () => snapshot([site('a')]));
  try {
    await h.layer.update();
    h.click('parking:a');
    assert.equal(h.camera.listenerCount('moveEnd'), 1);
    h.layer.disable();
    assert.equal(h.card(), null, 'disable closes the card');
    assert.equal(h.items().length, 0);
    assert.equal(picking.findPickOwner('parking:a'), null);
    h.layer.destroy();
    assert.equal(h.set(), undefined, 'the set is disposed');
    assert.equal(h.camera.listenerCount('moveEnd'), 0);
    assert.equal(h.input.input.subscriberCount(), 0);
    assert.equal(h.destroyed, 1);
    // A fresh init on the same layer is allowed after destroy.
    h.layer.init(h.viewer);
    assert.equal(h.set()?.show, false);
    assert.equal(h.camera.listenerCount('moveEnd'), 1);
  } finally {
    h.destroy();
  }
});
