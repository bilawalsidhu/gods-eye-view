/**
 * Detection reads a source's contact on the screen as an object
 * (`SourceRecord`), kept by slot for the next paint. A view moved over the
 * globe reads another set of contacts every few seconds: only those read
 * lately are kept, not one for every contact it ever showed. A contact back
 * in view is read again, the same.
 */
import assert from 'node:assert/strict';
import test from 'node:test';
import { fromDegreesInto } from '../geo/ellipsoid.js';
import { Vec3 } from '../geo/vector.js';
import { runScene } from '../testSupport/detectionGolden.mjs';
import { DetectionSource } from './detectionSource.js';

/** Contacts in view at once, how many sets of them pass, and for how many
 *  frames each is in view: longer than an unread record is kept. */
const IN_VIEW = 200;
const SETS = 12;
const FRAMES_A_SET = 130;

test('a source keeps records for the contacts read lately, not for every one it ever showed', async () => {
  const source = new DetectionSource();
  const point = new Vec3();
  const order = [];
  /** Put set `set` in view (or on the far side of the globe). */
  const place = (set, inView) => {
    for (let i = 0; i < IN_VIEW; i++) {
      const slot = source.slotFor(`s${set}-${i}`);
      const lon = (inView ? 6 : -174) + (i % 20) * 0.1;
      source.setPoint(
        slot,
        fromDegreesInto(lon, 48 + Math.floor(i / 20) * 0.1, 9_000, point),
      );
    }
  };
  for (let set = 0; set < SETS; set++) {
    for (let i = 0; i < IN_VIEW; i++) {
      const slot = source.slotFor(`s${set}-${i}`);
      source.setType(slot, 'AIR');
      source.setLabel(slot, `S${set}N${i}`);
      order.push(slot);
    }
    place(set, set === 0);
  }
  source.setOrder(order, order.length);
  const layer = {
    module: {
      id: 'moving',
      getDetectableObjects: () => [],
      getDetectionSource() {
        source.beginFrame();
        return source;
      },
    },
    enabled: true,
  };
  const held = () => source.records.filter((rec) => rec !== undefined).length;
  const peaks = [];
  let ever = 0;
  let first = null;
  let again = null;
  await runScene('detectionRecordsReleased', {
    scene: {
      camera: { lon: 7, lat: 48.5, height: 900_000 },
      posed: true,
      density: 100,
      mode: 'DENSE',
      // The first set comes back after the last.
      frames: FRAMES_A_SET * (SETS + 1),
      dtMs: 50,
      build: () => [],
    },
    variant: {
      afterInit({ core }) {
        core.detection.registerDetectionLayers(new Map([['moving', layer]]));
      },
      afterFrame({ frame }) {
        if ((frame + 1) % FRAMES_A_SET !== 0) return;
        const set = (frame + 1) / FRAMES_A_SET - 1;
        const shown = set % SETS;
        peaks.push(held());
        const slot = source.slotFor(`s${shown}-0`);
        const rec = source.records[slot];
        assert.ok(rec, `set ${shown} is read into records`);
        assert.equal(rec.sourceId, `s${shown}-0`);
        assert.equal(rec.id, `S${shown}N0`);
        if (set < SETS) ever += IN_VIEW;
        if (set === 0) first = rec;
        if (set === SETS) again = rec;
        place(shown, false);
        place((shown + 1) % SETS, true);
      },
    },
  });
  assert.equal(peaks.length, SETS + 1);
  const most = Math.max(...peaks);
  // Those in view, those left lately, and the room before a look: a few
  // sets, not all of them.
  assert.ok(most <= 4 * IN_VIEW, `${most} held of ${ever} shown (${peaks})`);
  assert.notEqual(again, first, 'its record was let go and made again');
  assert.deepEqual(
    [again.sourceId, again.id, again.type],
    [first.sourceId, first.id, first.type],
  );
});

for (const [view, height] of [
  ['near', 900_000],
  ['of the whole globe', 14_000_000],
])
  test(`a view ${view} that went from many contacts to a few, and stays, keeps those few`, async () => {
    const MANY = 800;
    const FEW = 20;
    const source = new DetectionSource();
    const point = new Vec3();
    const order = [];
    const place = (i, lon) =>
      source.setPoint(
        source.slotFor(`c${i}`),
        fromDegreesInto(lon, 48 + Math.floor(i / 40) * 0.05, 9_000, point),
      );
    for (let i = 0; i < MANY; i++) {
      const slot = source.slotFor(`c${i}`);
      source.setType(slot, 'AIR');
      source.setLabel(slot, `C${i}`);
      order.push(slot);
      place(i, 6 + (i % 40) * 0.05);
    }
    source.setOrder(order, order.length);
    const layer = {
      module: {
        id: 'still',
        getDetectableObjects: () => [],
        getDetectionSource() {
          source.beginFrame();
          return source;
        },
      },
      enabled: true,
    };
    const held = () => source.records.filter((rec) => rec !== undefined).length;
    let many = 0;
    let few = 0;
    let kept = null;
    await runScene(`detectionRecordsStill ${view}`, {
      scene: {
        camera: { lon: 7, lat: 48.5, height },
        posed: true,
        density: 100,
        mode: 'DENSE',
        frames: 400,
        dtMs: 50,
        build: () => [],
      },
      variant: {
        afterInit({ core }) {
          core.detection.registerDetectionLayers(new Map([['still', layer]]));
        },
        afterFrame({ frame }) {
          if (frame === 20) {
            many = held();
            for (let i = FEW; i < MANY; i++) place(i, -174 + (i % 40) * 0.05);
            kept = source.records[source.slotFor('c0')];
          }
          if (frame === 399) few = held();
        },
      },
    });
    assert.ok(many > 4 * FEW, `${many} records at first`);
    assert.ok(few > 0 && few <= FEW, `${few} records left of ${many}`);
    assert.equal(
      source.records[source.slotFor('c0')],
      kept,
      'one still read is never made again',
    );
  });
