/**
 * A cold fill of a detection source's and an icon set's columns: sized once
 * where the rows are known (`reserve`), one array a column; grown where they
 * are not, without leaving old copies behind (`grownColumn`). Counted by the
 * typed-array memory each fill makes (testSupport/typedArrayAllocations.mjs).
 */
import assert from 'node:assert/strict';
import { predictableTests } from '../testSupport/predictableV8.mjs';
import {
  buffersOf,
  countTypedArrays,
  deadBytes,
} from '../testSupport/typedArrayAllocations.mjs';
import { DetectionSource } from './detectionSource.js';
import { createIconSet } from './iconSet.js';
import { grownCapacity, grownColumn } from './grownColumn.js';

// Run in a predictable V8 of its own (testSupport/predictableV8.mjs).
const allocationTest = predictableTests(import.meta.url);

/** The rows of a cold fill: a phone's first answer of a busy layer. */
const ROWS = 15000;

/** A detection source's typed columns, its own bookkeeping among them. */
const SOURCE_COLUMNS = [
  'kind',
  'motion',
  'course',
  'glide',
  'type',
  'tier',
  'flags',
  'num',
  'sizeKind',
  'size',
  'label',
  'metric',
  'cardSource',
  'cardEntry',
  'rev',
  'gen',
  'overrideFrame',
  'override',
  'order',
  '_dirtyFlag',
  '_dirty',
];

/** Those made with the first value given. */
const GIVEN_COLUMNS = ['glide', 'override'];

const sourceColumns = (src) => SOURCE_COLUMNS.map((name) => src[name]);
const iconColumns = (set) => [
  set.segments,
  set.style,
  set.colors,
  set.extras,
  ...Object.values(set.dirty).map((rows) => rows._marked),
];

/** A source filled with `ROWS` contacts in order, `reserve`d first or not. */
function fillSource(reserve) {
  const src = new DetectionSource();
  if (reserve) src.reserve(ROWS);
  const order = new Array(ROWS);
  for (let i = 0; i < ROWS; i++) order[i] = src.slotFor(`id-${i}`);
  src.setOrder(order, ROWS);
  return src;
}

/** An icon set filled with `ROWS` rows, `reserve`d first or not. */
function fillIcons(reserve) {
  const set = createIconSet({ capacity: reserve ? 1 : 1024 });
  if (reserve) set.reserve(ROWS);
  for (let i = 0; i < ROWS; i++) set.add(`id-${i}`);
  return set;
}

/** The buffers made at a fill's size (a row's worth a slot or more). */
const fullSized = (made) => made.filter((entry) => entry.bytes >= ROWS);

/**
 * One array a column: every buffer made at a fill's size is a column the
 * store holds now, and each column was made once.
 */
function assertOneArrayAColumn(made, columns) {
  const held = buffersOf(columns);
  const large = fullSized(made);
  const lines = large.map((entry) => `${entry.kind} ${entry.bytes} B`);
  assert.equal(large.length, columns.length, lines.join('\n'));
  for (const entry of large)
    assert.ok(held.has(entry.buffer), `not a column: ${entry.kind}`);
}

/**
 * No copy made during the fill is left holding memory: all that still holds
 * bytes is `columns`, and `privateBytes` the store holds out of sight.
 */
function assertNoDeadCopies(made, columns, privateBytes = 0) {
  const dead = deadBytes(made, buffersOf(columns));
  assert.equal(dead.bytes, privateBytes, dead.lines.join('\n'));
}

/** Every typed array a source holds (its columns, params and scratch). */
const sourceArrays = (src) => Object.values(src).filter(ArrayBuffer.isView);

/** An icon set's expiry times, a float64 a row, held out of sight. */
const expiryBytes = (set) => set.capacity * Float64Array.BYTES_PER_ELEMENT;

allocationTest(
  'a detection source reserved for a cold fill makes one array a column',
  async () => {
    const { made, result: src } = await countTypedArrays(() =>
      fillSource(true),
    );
    assert.equal(src.capacity, ROWS);
    // Glides and overrides take no room until one is given.
    for (const name of GIVEN_COLUMNS) assert.equal(src[name].length, 0, name);
    assertOneArrayAColumn(
      made,
      sourceColumns(src).filter((column) => column.length > 0),
    );
    assertNoDeadCopies(made, sourceArrays(src));
  },
);

allocationTest(
  'a detection source grown a slot at a time leaves no old copy holding memory',
  async () => {
    const { made, result: src } = await countTypedArrays(() =>
      fillSource(false),
    );
    assertNoDeadCopies(made, sourceArrays(src));
    // Grown a sixteenth at a time (`grownCapacity`), every value kept.
    assert.ok(src.capacity >= ROWS && src.capacity <= ROWS * 1.0625);
    assert.equal(src.label[ROWS - 1], -1);
    assert.equal(src.label[ROWS], -1);
    assert.equal(src.gen[ROWS - 1], 1);
    assert.equal(src.order[ROWS - 1], ROWS - 1);
  },
);

allocationTest(
  'an icon set reserved for a cold fill makes one array a column',
  async () => {
    const { made, result: set } = await countTypedArrays(() => fillIcons(true));
    assert.equal(set.capacity, ROWS);
    // Its expiry times are the one array a column more.
    assert.equal(fullSized(made).length, iconColumns(set).length + 1);
    assertNoDeadCopies(made, iconColumns(set), expiryBytes(set));
  },
);

allocationTest(
  'an icon set grown a row at a time leaves no old copy holding memory',
  async () => {
    const { made, result: set } = await countTypedArrays(() =>
      fillIcons(false),
    );
    assertNoDeadCopies(made, iconColumns(set), expiryBytes(set));
    assert.ok(set.capacity >= ROWS && set.capacity <= ROWS * 1.0625);
    assert.equal(set.idAt(ROWS - 1), `id-${ROWS - 1}`);
  },
);

allocationTest(
  'control: a column grown by copying fails both checks',
  async () => {
    // Doubling by copy, as the columns grew before: log2(n) arrays, each
    // old one left holding its bytes.
    const { made, result: column } = await countTypedArrays(() => {
      let array = new Float64Array(64);
      while (array.length < ROWS) {
        const bigger = new Float64Array(array.length * 2);
        bigger.set(array);
        array = bigger;
      }
      return array;
    });
    assert.throws(() => assertNoDeadCopies(made, [column]));
    assert.throws(() => assertOneArrayAColumn(made, [column]));
  },
);

allocationTest(
  'a grown column keeps its values, fills the rest, and empties the old one',
  async () => {
    const old = new Int32Array([1, 2, 3]);
    const grown = grownColumn(old, 6, -1);
    assert.deepEqual([...grown], [1, 2, 3, -1, -1, -1]);
    assert.equal(old.length, 0);
    // A view over part of a buffer is copied: the buffer is not its own.
    const whole = new Float32Array([1, 2, 3, 4]);
    const part = whole.subarray(1, 3);
    assert.deepEqual([...grownColumn(part, 4)], [2, 3, 0, 0]);
    assert.equal(whole.length, 4);
  },
);

// ---- Held against used: columns sized to what they hold ----

/** The rows of a busy layer's cold start, and of a quiet one's. */
const SIZES = [15000, 1500];

/**
 * The bytes `columns` hold, and those their first `rows` rows use (each
 * column's bytes a row, `capacity` rows of them).
 */
function heldAndUsed(columns, capacity, rows) {
  let held = 0;
  for (const column of columns) held += column.byteLength;
  return { held, used: (held / capacity) * rows };
}

/**
 * Held at most a sixteenth more than used (`grownCapacity`): doubling left up
 * to half of each column empty.
 */
function assertSized(what, columns, capacity, rows) {
  const { held, used } = heldAndUsed(columns, capacity, rows);
  console.log(`${what}: ${held} B held, ${Math.round(used)} B used`);
  assert.ok(
    held <= used * 1.0625,
    `${what}: ${held} B held for ${Math.round(used)} B used`,
  );
}

for (const rows of SIZES) {
  const few = Math.ceil(rows / 100);

  allocationTest(
    `a detection source holds at most a sixteenth more than its ${rows} slots use`,
    async () => {
      // Reserved for an answer's rows, then a few more come.
      const { made, result: src } = await countTypedArrays(() => {
        const reserved = new DetectionSource();
        reserved.reserve(rows);
        for (let i = 0; i < rows + few; i++) reserved.slotFor(`id-${i}`);
        return reserved;
      });
      assertSized(
        `reserved ${rows}, ${few} more`,
        sourceColumns(src),
        src.capacity,
        rows + few,
      );
      assertNoDeadCopies(made, sourceArrays(src));
      // Grown a slot at a time, none reserved.
      const grown = new DetectionSource();
      for (let i = 0; i < rows; i++) grown.slotFor(`id-${i}`);
      assertSized(
        `grown to ${rows}`,
        sourceColumns(grown),
        grown.capacity,
        rows,
      );
    },
  );

  allocationTest(
    `an icon set holds at most a sixteenth more than its ${rows} rows use`,
    async () => {
      const { made, result: set } = await countTypedArrays(() => {
        const reserved = createIconSet({ capacity: 1 });
        reserved.reserve(rows);
        for (let i = 0; i < rows + few; i++) reserved.add(`id-${i}`);
        return reserved;
      });
      assertSized(
        `reserved ${rows}, ${few} more`,
        iconColumns(set),
        set.capacity,
        rows + few,
      );
      assertNoDeadCopies(made, iconColumns(set), expiryBytes(set));
      const grown = createIconSet({ capacity: 1 });
      for (let i = 0; i < rows; i++) grown.add(`id-${i}`);
      assertSized(`grown to ${rows}`, iconColumns(grown), grown.capacity, rows);
    },
  );
}

allocationTest(
  'a column takes the count it is given, then grows a sixteenth at a time',
  async () => {
    // A fill whose count is known: that count.
    assert.equal(grownCapacity(0, 15000), 15000);
    assert.equal(grownCapacity(64, 15000), 15000);
    // A few past it: a sixteenth more, not twice.
    assert.equal(grownCapacity(15000, 15001), 15938);
    assert.equal(grownCapacity(15000, 15150), 15938);
    // Small columns double, then grow by 64 rows at least.
    assert.equal(grownCapacity(2, 3), 4);
    assert.equal(grownCapacity(64, 65), 128);
    assert.equal(grownCapacity(256, 257), 320);
  },
);
