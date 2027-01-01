/**
 * @module data/detectionSource
 * @description A layer's detectable contacts as typed columns, the port a
 * layer may give detection instead of objects (`getDetectionSource()`).
 *
 * A layer keeps one `DetectionSource`: a slot per contact, by its id, and
 * what detection reads of it in columns, written when it changes. Detection
 * reads the columns where it would have read objects, and works out each
 * contact's place at its paint's time from its motion: the contract's
 * `MotionSegment` (`render/contract/draw.d.ts`), evaluated with
 * `render/motion/iconMotion.js`, the evaluator the renderers draw with, so
 * the place is the drawn one bit for bit. A contact the layer moves on the
 * CPU (one that rides something else) is given a place and bracket for the
 * frame instead (`override`).
 *
 * What changed since the last message is sent as one (`DetectionSource`
 * `writeMessage`), every slot the first time; a `DetectionSourceMirror`
 * applies it to columns of its own. In the page the columns are read where
 * they are; a reader elsewhere (a worker) keeps a mirror.
 *
 * The columns, by slot (`DetectionColumns`):
 * - `ids`: the contact's id, a string; `slots` the slot of each id, `free`
 *   the slots let go, to be used again;
 * - `kind` and `motion`: how it moves (`MOTION_POINT` at a point, a
 *   `MOTION_LERP` or `MOTION_ARC` segment's numbers, `MOTION_STRIDE` a slot);
 * - `course` and `glide`: its own course (degrees, NaN for none) and course
 *   glide (from, t0, rate; NaN from for none), for a bracket turned with it;
 * - `type` and `tier`: codes into the source's `types` and `tiers`
 *   dictionaries (tier 0 is none);
 * - `flags`: `FLAG_*` bits;
 * - `num`: numbers (`NUM_*`, `NUM_STRIDE` a slot), NaN for none;
 * - `sizeKind` and `size`: how its bracket is sized (`SIZE_*`, `SIZE_STRIDE`
 *   numbers a slot);
 * - `label`, `metric`, `cardSource`, `cardEntry`: indexes into the
 *   append-only `strings` (-1 for none);
 * - `rev`: bumped on each change to the slot.
 * Then `order` (the slots, in the order the layer would list them) and
 * `count`; `params` (how its icons are sized this frame, `PARAM_*`); the
 * motion clock `clock` (epoch ms) its segments are read at; and the frame's
 * overrides (`overrideFrame` equal to `frame`, with `override` numbers).
 */
import {
  LERP_STEP_MS,
  MotionClock,
  MotionPath,
  STRAIGHT_BELOW_RAD_PER_S,
  motionPositionAt,
} from '../render/motion/iconMotion.js';
import { IconSizer } from './iconTrueSize.js';
import { WGS84 } from '../geo/ellipsoid.js';
import { EPSILON14, RADIANS_PER_DEGREE, Vec3 } from '../geo/vector.js';
import { grownCapacity, grownColumn } from './grownColumn.js';

const DEG = Math.PI / 180;

/** A contact at a point (`motion` holds x, y, z). */
export const MOTION_POINT = 0;
/** A lerp: from x, y, z, to x, y, z, t0, t1, course0Deg, courseSlopeDeg. */
export const MOTION_LERP = 1;
/**
 * An arc: fix x, y, z, t0, minDtS, maxDtS, speedMps, trackDeg, turnRateDps,
 * climbMps.
 */
export const MOTION_ARC = 2;
/** Numbers a slot in `motion`. */
export const MOTION_STRIDE = 10;

/** The tracked contact: protected, never labelled. */
export const FLAG_TRACKED = 1;
/** No label (`skipLabel`). */
export const FLAG_SKIP_LABEL = 2;
/** Drawn by a picture-in-picture level only (`pipLod`). */
export const FLAG_PIP_LOD = 4;
/** Tested against the scene's depth (`depthTested`). */
export const FLAG_DEPTH_TESTED = 8;
/** An alert (`alert`). */
export const FLAG_ALERT = 16;
/** Its metric is old (`metricDim`). */
export const FLAG_METRIC_DIM = 32;
/** Its bracket is cased (`bracketCasing`). */
export const FLAG_CASING = 64;
/** A half bracket (`bracketShape: 'half'`). */
export const FLAG_HALF_SHAPE = 128;
/** Not detectable now: listed in `order`, passed over. */
export const FLAG_HIDDEN = 256;
/** `tracked: false` said outright (a contact that is not followed). */
export const FLAG_NOT_TRACKED = 512;
/** Placed by an overlay card: set by detection from `cardEntry`. */
export const FLAG_HAS_CARD = 1024;
/**
 * Handed whatever the horizon: a source that leaves out contacts past the
 * horizon (`setHorizonCulls`) does not leave this one out, as a layer that
 * tests most of its contacts against the horizon but not this one (one a
 * model draws, say) does.
 */
export const FLAG_UNCULLED = 2048;
/**
 * An icon's bracket turned (`SIZE_ICON` with a beam) once its true size
 * on screen (true size m over metres per px) reaches its symbol's drawn px,
 * rather than from `PARAM_ORIENT_MIN_PX`; it needs a true size and a
 * camera.
 */
export const FLAG_TURN_AT_TRUE_SIZE = 4096;
/**
 * An icon's bracket always turned (with a beam and a camera), the beam,
 * length and height at their true size: units per px are metres per px (a
 * model drawn at its size), not its quad's metres over drawn px.
 */
export const FLAG_TURN_AS_MODEL = 8192;
/**
 * A turned bracket turned by the slot's own course (`setCourse`) as given,
 * degrees times pi over 180, rather than by the course its motion draws.
 */
export const FLAG_TURN_BY_HEADING = 16384;
/**
 * Not detectable now, by what the camera sees (a model shown in its place,
 * a class hidden, ...): `FLAG_HIDDEN`, written by the layer when it
 * changes. The same bit.
 */
export const FLAG_HIDDEN_BY_VIEW = FLAG_HIDDEN;

/** Salience, 0 to 3. */
export const NUM_SALIENCE = 0;
/** Interest, 0 to 15. */
export const NUM_INTEREST = 1;
/** Heading, degrees. */
export const NUM_HEADING = 2;
/** Radiative power, MW. */
export const NUM_FRP = 3;
/** Magnitude. */
export const NUM_MAGNITUDE = 4;
/** Bracket alpha, 0 to 1. */
export const NUM_BRACKET_ALPHA = 5;
/** Numbers a slot in `num`. */
export const NUM_STRIDE = 6;

/** No size: detection sizes the bracket by its type. */
export const SIZE_NONE = 0;
/** A bracket of half width and half height (`size` 0, 1), CSS px. */
export const SIZE_FIXED = 1;
/**
 * An icon sized as the renderer sizes it: symbolic px (`size` 0, its size
 * times its scale), true size m (1), its `scaleByDistance` near, near value,
 * far and far value (2 to 5, NaN near for none), and, for a bracket turned
 * with the contact above `PARAM_ORIENT_MIN_PX`, the beam, length and height
 * (m) of what it draws and the metres its quad spans (6 to 9, NaN beam for
 * none; NaN quad metres with `FLAG_TURN_AS_MODEL`). When it is turned is
 * `PARAM_ORIENT_MIN_PX`, `FLAG_TURN_AT_TRUE_SIZE` or `FLAG_TURN_AS_MODEL`;
 * by what, its motion's course or `FLAG_TURN_BY_HEADING`. Its bracket's
 * half extent is `ceil(drawnPx * PARAM_HALF_NUM /
 * PARAM_HALF_DEN) + PARAM_HALF_PAD`, kept within `PARAM_HALF_MIN` and
 * `PARAM_HALF_MAX`; it recedes toward the limb unless `FLAG_TRACKED`.
 */
export const SIZE_ICON = 2;
/** Numbers a slot in `size`. */
export const SIZE_STRIDE = 10;

/** Whether icons recede toward the limb (0 or 1), then its limb distance. */
export const PARAM_RECEDES = 0;
export const PARAM_LIMB_M = 1;
export const PARAM_STRENGTH = 2;
export const PARAM_SHRINK = 3;
export const PARAM_START_LIMB_RATIO = 4;
export const PARAM_SCALE_FLOOR = 5;
/** An icon's bracket half extent: `ceil(drawnPx * NUM / DEN) + PAD`. */
export const PARAM_HALF_NUM = 6;
export const PARAM_HALF_DEN = 7;
export const PARAM_HALF_PAD = 8;
/** Drawn px from which an icon with a beam is bracketed turned. */
export const PARAM_ORIENT_MIN_PX = 9;
/**
 * 1 when the layer leaves out a contact past the horizon, as a layer that
 * hands objects and tests each against the horizon does: such a contact is
 * not collected (the tracked one and those `FLAG_UNCULLED` always are).
 */
export const PARAM_HORIZON_CULLS = 10;
/** An icon's bracket half extent kept within these (px). */
export const PARAM_HALF_MIN = 11;
export const PARAM_HALF_MAX = 12;
/**
 * 1 when a paint's cap takes the first rows of the order (those not
 * hidden), as a layer that walks its whole list until the cap does; 0 (the
 * default) when it takes every `ceil(count / cap)`-th from the seed.
 */
export const PARAM_TAKE_FIRST = 13;
/**
 * How high above the ellipsoid (m) a contact is judged at least by the
 * collection's horizon test (`PARAM_HORIZON_CULLS`), as the layer's own test
 * lifts it: 0, none.
 */
export const PARAM_HORIZON_LIFT_M = 14;
/**
 * 1 when a contact the collection left out past the horizon still counts
 * when a paint asks whether it has any contact at all: the layer hands every
 * contact, wherever it is, and leaves those out only to save going through
 * them, so each paint is what it would be with them.
 */
export const PARAM_HORIZON_COUNTS = 15;
export const PARAM_COUNT = 16;

/** A reader's outputs (`DetectionRowReader.out`). */
export const OUT_HALF_WIDTH = 0;
export const OUT_HALF_HEIGHT = 1;
export const OUT_DRAWN_PX = 2;
export const OUT_COURSE = 3;
/** Units per px a turned bracket is sized by, then its heading (radians). */
export const OUT_UNITS = 4;
export const OUT_HEADING = 5;

/** Numbers an override has: x, y, z, bracket half width and half height. */
export const OVERRIDE_STRIDE = 5;

/** A message's glides where its source has had none. */
const NO_NUMBERS = new Float64Array(0);

// Each grown without keeping its old copy (`grownColumn`).
function grownF64(a, size, per) {
  return grownColumn(a, size * per);
}
function grownU8(a, size) {
  return grownColumn(a, size);
}
function grownU16(a, size) {
  return grownColumn(a, size);
}
function grownI32(a, size, fill = 0) {
  return grownColumn(a, size, fill);
}
function grownU32(a, size) {
  return grownColumn(a, size);
}

/**
 * The columns: what a `DetectionSource` writes and a `DetectionSourceMirror`
 * keeps, read by detection alike.
 */
export class DetectionColumns {
  constructor() {
    this.capacity = 0;
    /** Slots ever used: `ids` and every column hold at least this many. */
    this.high = 0;
    /** @type {Array<string|undefined>} */
    this.ids = [];
    /** @type {Map<string, number>} */
    this.slots = new Map();
    /** @type {number[]} */
    this.free = [];
    this.kind = new Uint8Array(0);
    this.motion = new Float64Array(0);
    this.course = new Float64Array(0);
    /** A course glide a slot (`setCourse`), empty until one is given. */
    this.glide = new Float64Array(0);
    this.type = new Uint8Array(0);
    this.tier = new Uint8Array(0);
    this.flags = new Uint16Array(0);
    this.num = new Float64Array(0);
    this.sizeKind = new Uint8Array(0);
    this.size = new Float64Array(0);
    this.label = new Int32Array(0);
    this.metric = new Int32Array(0);
    this.cardSource = new Int32Array(0);
    this.cardEntry = new Int32Array(0);
    this.rev = new Int32Array(0);
    /**
     * Each slot's generation: bumped when the slot is let go or taken by
     * another id, so a reader that kept a slot can tell it is no longer the
     * contact it read.
     */
    this.gen = new Uint32Array(0);
    /** The slots in the layer's order, `count` of them. */
    this.order = new Int32Array(0);
    this.count = 0;
    /** Type names by code. */
    this.types = [];
    /** Tier names by code; 0 is none. */
    this.tiers = [''];
    /** Label, metric and card strings, appended to only. */
    this.strings = [];
    this.params = new Float64Array(PARAM_COUNT);
    this.params[PARAM_HALF_NUM] = 1;
    this.params[PARAM_HALF_DEN] = 1;
    this.params[PARAM_SHRINK] = 1;
    this.params[PARAM_LIMB_M] = 1;
    this.params[PARAM_SCALE_FLOOR] = 1;
    this.params[PARAM_ORIENT_MIN_PX] = Number.POSITIVE_INFINITY;
    this.params[PARAM_HALF_MIN] = Number.NEGATIVE_INFINITY;
    this.params[PARAM_HALF_MAX] = Number.POSITIVE_INFINITY;
    /** The motion clock: epoch ms the segments are read at. */
    this.clock = 0;
    /** The frame the overrides of `overrideFrame` hold for. */
    this.frame = 0;
    this.overrideFrame = new Uint32Array(0);
    /** A slot's override, empty until one is given (`setOverride`). */
    this.override = new Float64Array(0);
    /** Bumped whenever `order` changes. */
    this.orderRevision = 0;
    // Whether its layer is still listing what it lists next: detection asks
    // for paints until it has, then picks labels from the new list.
    this.listing = false;
    /** Bumped whenever the dictionaries change. */
    this.dictionaryRevision = 0;
    /** The slots with `FLAG_TRACKED`. */
    this.trackedSlots = new Set();
    /**
     * The layer's own record of a slot's contact, for the spotlight's live
     * tests (`isSpotlightReconciledMatch`): a function of the slot, or null.
     * Read in the page only, never sent.
     * @type {((slot: number) => object|null|undefined)|null}
     */
    this.describe = null;
    /** Not packed from objects (`PackedDetectionColumns`). */
    this.packed = false;
    /**
     * Detection's own: what it keeps by slot (never sent).
     * @type {Array<object|undefined>}
     */
    this.records = [];
    /** Records detection makes before it lets go of the unread ones. */
    this.recordRoom = 0;
    /** Whether detection has it listed as having records. */
    this.recordsListed = false;
    /**
     * Detection's own: its contacts noted far past the horizon, made by
     * its first collection that can note any (`detectionFar.js`; never sent).
     * @type {import('./detectionFar.js').FarContacts|null}
     */
    this.far = null;
  }

  /**
   * Grow every column to at least `n` slots: a sixteenth more than it has
   * room for (`grownCapacity`), not twice, so a column holds little it does
   * not use.
   */
  ensureSlots(n) {
    if (n <= this.capacity) return;
    this._growSlots(grownCapacity(this.capacity, n));
  }

  /**
   * Size every column for `n` slots at once, where how many it will hold is
   * known before they are written (an answer's rows): one array a column,
   * `n` long, not one a doubling; a few more than it has room for, an
   * eighth more (`grownCapacity`). Never shrinks.
   */
  reserve(n) {
    if (n > this.capacity) this._growSlots(grownCapacity(this.capacity, n));
  }

  /** Every column grown to `size` slots. */
  _growSlots(size) {
    this.kind = grownU8(this.kind, size);
    this.motion = grownF64(this.motion, size, MOTION_STRIDE);
    this.course = grownF64(this.course, size, 1);
    if (this.glide.length > 0) this.glide = grownF64(this.glide, size, 3);
    this.type = grownU8(this.type, size);
    this.tier = grownU8(this.tier, size);
    this.flags = grownU16(this.flags, size);
    this.num = grownF64(this.num, size, NUM_STRIDE);
    this.sizeKind = grownU8(this.sizeKind, size);
    this.size = grownF64(this.size, size, SIZE_STRIDE);
    this.label = grownI32(this.label, size, -1);
    this.metric = grownI32(this.metric, size, -1);
    this.cardSource = grownI32(this.cardSource, size, -1);
    this.cardEntry = grownI32(this.cardEntry, size, -1);
    this.rev = grownI32(this.rev, size);
    this.gen = grownU32(this.gen, size);
    this.overrideFrame = grownU32(this.overrideFrame, size);
    if (this.override.length > 0)
      this.override = grownF64(this.override, size, OVERRIDE_STRIDE);
    this.order = grownI32(this.order, size);
    this.capacity = size;
  }

  /** Room for every slot's glide, none given yet: made with the first. */
  _makeGlides() {
    this.glide = new Float64Array(this.capacity * 3).fill(Number.NaN);
  }

  /** Room for every slot's override, made with the first. */
  _makeOverrides() {
    this.override = new Float64Array(this.capacity * OVERRIDE_STRIDE);
  }

  /** Put a slot's columns back to a new contact's. */
  clearSlot(slot) {
    this.kind[slot] = MOTION_POINT;
    this.motion.fill(0, slot * MOTION_STRIDE, (slot + 1) * MOTION_STRIDE);
    this.course[slot] = Number.NaN;
    if (this.glide.length > 0)
      this.glide.fill(Number.NaN, slot * 3, slot * 3 + 3);
    this.type[slot] = 0;
    this.tier[slot] = 0;
    this.flags[slot] = 0;
    this.num.fill(Number.NaN, slot * NUM_STRIDE, (slot + 1) * NUM_STRIDE);
    this.sizeKind[slot] = SIZE_NONE;
    this.size.fill(Number.NaN, slot * SIZE_STRIDE, (slot + 1) * SIZE_STRIDE);
    this.label[slot] = -1;
    this.metric[slot] = -1;
    this.cardSource[slot] = -1;
    this.cardEntry[slot] = -1;
    this.overrideFrame[slot] = 0;
    this.rev[slot]++;
    this.gen[slot]++;
  }

  /** The slot of `id`, or -1. */
  slotOf(id) {
    const slot = this.slots.get(id);
    return slot === undefined ? -1 : slot;
  }

  /** A slot's string (label, metric, card) by its index, or undefined. */
  stringAt(index) {
    return index >= 0 ? this.strings[index] : undefined;
  }

  /** Whether the slot has an override for this frame. */
  overridden(slot) {
    return this.overrideFrame[slot] === this.frame && this.frame !== 0;
  }
}

/** A message's columns for its changed slots, grown as needed and kept. */
class MessageColumns {
  constructor() {
    this.slots = new Int32Array(0);
    this.kind = new Uint8Array(0);
    this.motion = new Float64Array(0);
    this.course = new Float64Array(0);
    this.glide = new Float64Array(0);
    this.type = new Uint8Array(0);
    this.tier = new Uint8Array(0);
    this.flags = new Uint16Array(0);
    this.num = new Float64Array(0);
    this.sizeKind = new Uint8Array(0);
    this.size = new Float64Array(0);
    this.label = new Int32Array(0);
    this.metric = new Int32Array(0);
    this.cardSource = new Int32Array(0);
    this.cardEntry = new Int32Array(0);
  }
}

/**
 * One message of a source: what changed since the last one it sent (every
 * slot in the first, `full`). Its typed arrays are its own, sent (and
 * transferred) with it; a receiver hands it back once applied
 * (`DetectionSource.recycle`) to be written again.
 */
export class DetectionSourceMessage {
  constructor() {
    this.full = false;
    this.high = 0;
    /** New and let go ids: `idSlots` with `ids`, then `freed` slots. */
    this.idCount = 0;
    this.idSlots = new Int32Array(0);
    this.ids = [];
    this.freedCount = 0;
    this.freed = new Int32Array(0);
    /** Strings from `stringStart` on. */
    this.stringStart = 0;
    this.strings = [];
    this.stringCount = 0;
    /** The dictionaries, when they changed (null when not). */
    this.types = null;
    this.tiers = null;
    /** Changed slots and their columns. */
    this.dirtyCount = 0;
    this.columns = new MessageColumns();
    /** The order, when it changed (`orderCount` slots, -1 when not). */
    this.orderCount = -1;
    this.order = new Int32Array(0);
    this.count = 0;
    this.params = new Float64Array(PARAM_COUNT);
    this.clock = 0;
    this.frame = 0;
    /** This frame's overrides: slots and their numbers. */
    this.overrideCount = 0;
    this.overrideSlots = new Int32Array(0);
    this.override = new Float64Array(0);
  }

  /** The buffers to transfer with it (`detectionMessageTransfer`). */
  transferList(out = []) {
    return detectionMessageTransfer(this, out);
  }
}

/**
 * The buffers of a message (a `DetectionSourceMessage`, or a copy of one
 * that crossed to another thread) to transfer with it, into `out`.
 * @param {DetectionSourceMessage} message
 * @param {ArrayBuffer[]} [out]
 * @returns {ArrayBuffer[]}
 */
export function detectionMessageTransfer(message, out = []) {
  out.length = 0;
  const c = message.columns;
  const add = (a) => {
    if (a.buffer.byteLength > 0 && !out.includes(a.buffer)) out.push(a.buffer);
  };
  add(message.idSlots);
  add(message.freed);
  add(message.order);
  add(message.params);
  add(message.overrideSlots);
  add(message.override);
  add(c.slots);
  add(c.kind);
  add(c.motion);
  add(c.course);
  add(c.glide);
  add(c.type);
  add(c.tier);
  add(c.flags);
  add(c.num);
  add(c.sizeKind);
  add(c.size);
  add(c.label);
  add(c.metric);
  add(c.cardSource);
  add(c.cardEntry);
  return out;
}

function fit(array, n, per = 1) {
  if (array.length >= n * per) return array;
  const size = Math.max(n, 16, (array.length / per) * 2) * per;
  return new array.constructor(size);
}

/** A source's string table is compacted past this many at least. */
const STRINGS_COMPACT_MIN = 1024;

/**
 * A layer's source: the columns, written through its methods, each of which
 * marks the slot changed only when a value changes.
 */

export class DetectionSource extends DetectionColumns {
  constructor() {
    super();
    // Changed since the last message: slots (a flag a slot, and the list).
    this._dirtyFlag = new Uint8Array(0);
    this._dirty = new Int32Array(0);
    this._dirtyCount = 0;
    this._newIds = [];
    this._newIdSlots = [];
    this._freed = [];
    this._orderChanged = false;
    this._dictionariesChanged = false;
    this._stringsSent = 0;
    this._sentFirst = false;
    this._stringIndex = new Map();
    /** The table's length past which it is compacted (`_compactStrings`). */
    this._compactAt = STRINGS_COMPACT_MIN;
    this._typeIndex = new Map();
    this._tierIndex = new Map([['', 0]]);
    /** @type {DetectionSourceMessage[]} */
    this._pool = [];
    /** Numbers a setter stages before committing them (`_commit`). */
    this._stage = new Float64Array(MOTION_STRIDE);
  }

  _growSlots(size) {
    super._growSlots(size);
    this._dirtyFlag = grownU8(this._dirtyFlag, size);
    this._dirty = grownI32(this._dirty, size);
  }

  /** Mark a slot changed. */
  touch(slot) {
    this.rev[slot]++;
    if (this._dirtyFlag[slot] === 0) {
      this._dirtyFlag[slot] = 1;
      this._dirty[this._dirtyCount++] = slot;
    }
  }

  /** The slot of `id`, made (cleared, at a point at the origin) if new. */
  slotFor(id) {
    const held = this.slots.get(id);
    if (held !== undefined) return held;
    let slot = this.free.pop();
    if (slot === undefined) {
      slot = this.high++;
      this.ensureSlots(this.high);
    }
    this.slots.set(id, slot);
    this.ids[slot] = id;
    this.clearSlot(slot);
    this.records[slot] = undefined;
    // Kept for the next message only once one was sent: the first lists
    // every live id, and a source read in process sends none.
    if (this._sentFirst) {
      this._newIds.push(id);
      this._newIdSlots.push(slot);
    }
    this.touch(slot);
    return slot;
  }

  /** Let `id` go; its slot is used again. Take it out of `order` first. */
  release(id) {
    const slot = this.slots.get(id);
    if (slot === undefined) return;
    this.slots.delete(id);
    this.ids[slot] = undefined;
    this.records[slot] = undefined;
    this.trackedSlots.delete(slot);
    this.clearSlot(slot);
    this.free.push(slot);
    if (!this._sentFirst) return;
    // An id made since the last message is not sent at all (were it sent
    // with its slot freed, the receiver would free first, then add it);
    // one sent before is sent freed.
    const ids = this._newIds;
    let k = ids.length - 1;
    while (k >= 0 && ids[k] !== id) k--;
    if (k >= 0) {
      const last = ids.length - 1;
      ids[k] = ids[last];
      this._newIdSlots[k] = this._newIdSlots[last];
      ids.length = last;
      this._newIdSlots.length = last;
    } else this._freed.push(slot);
  }

  _string(text) {
    if (text === undefined || text === null || text === '') return -1;
    const value = typeof text === 'string' ? text : String(text);
    let index = this._stringIndex.get(value);
    if (index === undefined) {
      if (this.strings.length >= this._compactAt) this._compactStrings();
      index = this.strings.length;
      this.strings.push(value);
      this._stringIndex.set(value, index);
    }
    return index;
  }

  /**
   * Room for `n` more strings before the table is next compacted
   * (`_compactStrings`): for a fill about to write that many new ones, all
   * of them used, which compacting in its middle (as often as the table
   * doubles) would renumber for nothing.
   */
  reserveStrings(n) {
    if (this.strings.length + n <= this._compactAt) return;
    // Mostly strings no slot has any more (each has four at most): let go
    // now, or room made again and again would keep them all.
    if (
      this.strings.length > Math.max(STRINGS_COMPACT_MIN, this.slots.size * 4)
    )
      this._compactStrings();
    const at = this.strings.length + n;
    if (at > this._compactAt) this._compactAt = at;
  }

  /**
   * Keep only the strings live slots use, renumbered in their order: a
   * table appended to only grows with every label, metric and card a long
   * session writes. The next message is a full one (its receiver's table is
   * made anew from it). Allowed to grow to twice what is kept before the
   * next.
   */
  _compactStrings() {
    const old = this.strings;
    const kept = [];
    const index = this._stringIndex;
    index.clear();
    const remap = (column, slot) => {
      const i = column[slot];
      if (i < 0) return;
      const value = old[i];
      let j = index.get(value);
      if (j === undefined) {
        j = kept.length;
        kept.push(value);
        index.set(value, j);
      }
      column[slot] = j;
    };
    for (let s = 0; s < this.high; s++) {
      if (this.ids[s] === undefined) continue;
      remap(this.label, s);
      remap(this.metric, s);
      remap(this.cardSource, s);
      remap(this.cardEntry, s);
    }
    this.strings = kept;
    this._stringsSent = 0;
    this._sentFirst = false;
    this._newIds.length = 0;
    this._newIdSlots.length = 0;
    this._freed.length = 0;
    this._compactAt = Math.max(STRINGS_COMPACT_MIN, kept.length * 2);
  }

  _code(map, names, name) {
    let code = map.get(name);
    if (code === undefined) {
      code = names.length;
      if (code > 255) throw new Error('detection source: over 255 codes');
      names.push(name);
      map.set(name, code);
      this.dictionaryRevision++;
      this._dictionariesChanged = true;
    }
    return code;
  }

  /** Its type ('AIR', 'SAT', ...). */
  setType(slot, type) {
    // The type it has already, told by its name: no lookup.
    if (typeof type === 'string' && this.types[this.type[slot]] === type)
      return;
    const code = this._code(this._typeIndex, this.types, String(type || 'UNK'));
    if (this.type[slot] !== code) {
      this.type[slot] = code;
      this.touch(slot);
    }
  }

  /** Its tier (a theme's colour key), or none. */
  setTier(slot, tier) {
    const code = tier ? this._code(this._tierIndex, this.tiers, tier) : 0;
    if (this.tier[slot] !== code) {
      this.tier[slot] = code;
      this.touch(slot);
    }
  }

  /** Its `FLAG_*` bits. */
  setFlags(slot, flags) {
    if (this.flags[slot] !== flags) {
      if ((flags & FLAG_TRACKED) !== 0) this.trackedSlots.add(slot);
      else this.trackedSlots.delete(slot);
      this.flags[slot] = flags;
      this.touch(slot);
    }
  }

  /** One of its numbers (`NUM_*`): a number, or NaN for none. */
  setNumber(slot, field, value) {
    this._stage[0] = typeof value === 'number' ? value : Number.NaN;
    this._commit(slot, this.num, slot * NUM_STRIDE + field, 1);
  }

  /**
   * Commit the `count` numbers staged in `_stage` to `column` from `at`
   * (and `kind` to `kinds[slot]` when given): the slot changed only when one
   * differs as `Object.is` has it. Numbers are staged, not passed: each
   * number passed to a call is boxed.
   */
  _commit(slot, column, at, count, kinds = null, kind = 0) {
    const st = this._stage;
    let changed = kinds !== null && kinds[slot] !== kind;
    for (let i = 0; i < count && !changed; i++) {
      const a = column[at + i];
      const b = st[i];
      if (a === b ? a === 0 && 1 / a !== 1 / b : a === a || b === b)
        changed = true;
    }
    if (!changed) return;
    if (kinds !== null) kinds[slot] = kind;
    for (let i = 0; i < count; i++) column[at + i] = st[i];
    this.touch(slot);
  }

  /** At a point (ECEF m, `{x, y, z}`). */
  setPoint(slot, point) {
    const st = this._stage;
    st[0] = point.x;
    st[1] = point.y;
    st[2] = point.z;
    st.fill(0, 3, MOTION_STRIDE);
    this._commit(
      slot,
      this.motion,
      slot * MOTION_STRIDE,
      MOTION_STRIDE,
      this.kind,
      MOTION_POINT,
    );
  }

  /**
   * At a point given as numbers (`xyz[0..2]`, ECEF m): for a layer that
   * keeps its points so, read with nothing boxed where points of many
   * classes would be.
   */
  setPointAt(slot, xyz) {
    // `_commit` of the point and nine zeros, worked on the column itself
    // (a layer writing thousands of moved points a frame): changed as
    // `Object.is` has it, written whole.
    const column = this.motion;
    const at = slot * MOTION_STRIDE;
    // As a typed array stores them.
    const x = +xyz[0];
    const y = +xyz[1];
    const z = +xyz[2];
    let a = column[at];
    let changed =
      this.kind[slot] !== MOTION_POINT ||
      (a === x ? a === 0 && 1 / a !== 1 / x : a === a || x === x);
    if (!changed) {
      a = column[at + 1];
      changed = a === y ? a === 0 && 1 / a !== 1 / y : a === a || y === y;
    }
    if (!changed) {
      a = column[at + 2];
      changed = a === z ? a === 0 && 1 / a !== 1 / z : a === a || z === z;
    }
    for (let i = 3; i < MOTION_STRIDE && !changed; i++) {
      a = column[at + i];
      // Not +0: -0, NaN or another number.
      changed = a !== 0 || 1 / a < 0;
    }
    if (!changed) return;
    this.kind[slot] = MOTION_POINT;
    column[at] = x;
    column[at + 1] = y;
    column[at + 2] = z;
    column.fill(0, at + 3, at + MOTION_STRIDE);
    this.touch(slot);
  }

  /**
   * Moving as `segment` says (a contract `MotionSegment`), from `pos` (its
   * own position, `{x, y, z}`) for a hold or none. Absent numbers are NaN.
   * A hold's `courseDeg` goes to `setCourse`.
   */
  setMotion(slot, segment, pos) {
    const st = this._stage;
    const kind = segment?.kind;
    if (kind === 'lerp') {
      const from = segment.from;
      const to = segment.to;
      st[0] = from.x;
      st[1] = from.y;
      st[2] = from.z;
      st[3] = to.x;
      st[4] = to.y;
      st[5] = to.z;
      st[6] = typeof segment.t0 === 'number' ? segment.t0 : Number.NaN;
      st[7] = typeof segment.t1 === 'number' ? segment.t1 : Number.NaN;
      st[8] =
        typeof segment.course0Deg === 'number'
          ? segment.course0Deg
          : Number.NaN;
      st[9] =
        typeof segment.courseSlopeDeg === 'number'
          ? segment.courseSlopeDeg
          : Number.NaN;
    } else if (kind === 'arc') {
      const fix = segment.fix;
      st[0] = fix.x;
      st[1] = fix.y;
      st[2] = fix.z;
      st[3] = typeof segment.t0 === 'number' ? segment.t0 : Number.NaN;
      st[4] = typeof segment.minDtS === 'number' ? segment.minDtS : Number.NaN;
      st[5] = typeof segment.maxDtS === 'number' ? segment.maxDtS : Number.NaN;
      st[6] =
        typeof segment.speedMps === 'number' ? segment.speedMps : Number.NaN;
      st[7] =
        typeof segment.trackDeg === 'number' ? segment.trackDeg : Number.NaN;
      st[8] =
        typeof segment.turnRateDps === 'number'
          ? segment.turnRateDps
          : Number.NaN;
      st[9] =
        typeof segment.climbMps === 'number' ? segment.climbMps : Number.NaN;
    } else {
      this.setPoint(slot, pos);
      return;
    }
    this._commit(
      slot,
      this.motion,
      slot * MOTION_STRIDE,
      MOTION_STRIDE,
      this.kind,
      kind === 'lerp' ? MOTION_LERP : MOTION_ARC,
    );
  }

  /**
   * Motion given as numbers, `values[0..9]` in the order `setMotion` takes
   * a segment's fields: what `setMotion` writes for the same segment. A lerp
   * (`kind` MOTION_LERP): from x y z, to x y z, t0, t1, course0Deg,
   * courseSlopeDeg. An arc (MOTION_ARC): fix x y z, t0, minDtS, maxDtS,
   * speedMps, trackDeg, turnRateDps, climbMps. NaN for one absent. Any other
   * kind is at the point `values[0..2]`, as `setMotion` puts a segment that
   * is neither at its position. For a layer that keeps its motion as
   * numbers: in a page, `setMotion` reads segments of many layers' shapes,
   * and each number it reads from one is then boxed.
   * @param {number} slot
   * @param {number} kind MOTION_LERP, MOTION_ARC, or anything else for a point.
   * @param {Float64Array} values
   */
  setMotionAt(slot, kind, values) {
    if (kind !== MOTION_LERP && kind !== MOTION_ARC) {
      this.setPointAt(slot, values);
      return;
    }
    const st = this._stage;
    for (let i = 0; i < MOTION_STRIDE; i++) st[i] = values[i];
    this._commit(
      slot,
      this.motion,
      slot * MOTION_STRIDE,
      MOTION_STRIDE,
      this.kind,
      kind,
    );
  }

  /**
   * Its own course (degrees, a number or none) and course glide (or none),
   * for a turned bracket.
   */
  setCourse(slot, courseDeg, glide = null) {
    const st = this._stage;
    st[0] = typeof courseDeg === 'number' ? courseDeg : Number.NaN;
    this._commit(slot, this.course, slot, 1);
    if (this.glide.length === 0) {
      if (!glide) return;
      this._makeGlides();
    }
    st[0] = glide ? glide.fromCourseDeg : Number.NaN;
    st[1] = glide ? glide.t0 : Number.NaN;
    st[2] = glide ? glide.rateDps : Number.NaN;
    this._commit(slot, this.glide, slot * 3, 3);
  }

  /** No size: bracketed by its type. */
  setNoSize(slot) {
    if (this.sizeKind[slot] !== SIZE_NONE) {
      this.sizeKind[slot] = SIZE_NONE;
      this.touch(slot);
    }
  }

  /** A bracket of a given half width and height, CSS px. */
  setFixedSize(slot, halfW, halfH) {
    const st = this._stage;
    st[0] = halfW;
    st[1] = halfH;
    st.fill(Number.NaN, 2, SIZE_STRIDE);
    this._commit(
      slot,
      this.size,
      slot * SIZE_STRIDE,
      SIZE_STRIDE,
      this.sizeKind,
      SIZE_FIXED,
    );
  }

  /**
   * An icon (`SIZE_ICON`): its symbolic px (size times scale), true size
   * (m, 0 for none), `scaleByDistance` (or none) and, for a turned bracket,
   * `oriented` `{beam, length, height, quadM}` (or none).
   */
  setIconSize(slot, symPx, trueSizeM, curve = null, oriented = null) {
    const st = this._stage;
    st[0] = symPx;
    st[1] = trueSizeM;
    st[2] = curve ? curve.near : Number.NaN;
    st[3] = curve ? curve.nearValue : Number.NaN;
    st[4] = curve ? curve.far : Number.NaN;
    st[5] = curve ? curve.farValue : Number.NaN;
    st[6] = oriented ? oriented.beam : Number.NaN;
    st[7] = oriented ? oriented.length : Number.NaN;
    st[8] = oriented ? oriented.height : Number.NaN;
    st[9] = oriented ? oriented.quadM : Number.NaN;
    this._commit(
      slot,
      this.size,
      slot * SIZE_STRIDE,
      SIZE_STRIDE,
      this.sizeKind,
      SIZE_ICON,
    );
  }

  _setString(slot, column, text) {
    // The string it has already (each is in the table once): no lookup.
    const at = column[slot];
    if (at >= 0 && typeof text === 'string' && this.strings[at] === text)
      return;
    const index = this._string(text);
    if (column[slot] !== index) {
      column[slot] = index;
      this.touch(slot);
    }
  }

  /** Its label text (`id`), or none. */
  setLabel(slot, text) {
    this._setString(slot, this.label, text);
  }

  /** Its metric (the dim text after the label), or none. */
  setMetric(slot, text) {
    this._setString(slot, this.metric, text);
  }

  /** The overlay card it is placed by, or none. */
  setCard(slot, sourceId, entryId) {
    this._setString(slot, this.cardSource, sourceId);
    this._setString(slot, this.cardEntry, entryId);
  }

  /**
   * The order it lists its contacts in: `count` slots of `slots`. Unchanged
   * slots in an unchanged order are not sent again.
   */
  setOrder(slots, count) {
    this.ensureSlots(count);
    let changed = count !== this.count;
    for (let i = 0; i < count; i++) {
      const slot = slots[i];
      if (!changed && this.order[i] !== slot) changed = true;
      this.order[i] = slot;
    }
    if (changed) {
      this.count = count;
      this.orderRevision++;
      this._orderChanged = true;
    }
  }

  /**
   * How its icons recede this frame: the recession frame and its tuning,
   * as `IconSizer.recedeBy` takes them (none: they do not recede). Objects,
   * not numbers: a number passed to a call is boxed.
   */
  setRecede(recede, recedeParams) {
    const p = this.params;
    p[PARAM_RECEDES] = recede?.active ? 1 : 0;
    p[PARAM_LIMB_M] = recede ? recede.limbM : 1;
    p[PARAM_STRENGTH] = recede ? recede.strength : 0;
    p[PARAM_SHRINK] = recede?.shrink ?? 1;
    p[PARAM_START_LIMB_RATIO] = recedeParams ? recedeParams.startLimbRatio : 0;
    p[PARAM_SCALE_FLOOR] = recedeParams ? recedeParams.scaleFloor : 1;
  }

  /**
   * How its icons' brackets are sized: `{num, den, pad}` for a half extent
   * of `ceil(drawnPx * num / den) + pad`, kept within `halfMin` and
   * `halfMax` (none: no bound), turned from `orientMinPx` drawn px (none:
   * never).
   */
  setBracket(spec) {
    const p = this.params;
    p[PARAM_HALF_NUM] = spec.num;
    p[PARAM_HALF_DEN] = spec.den;
    p[PARAM_HALF_PAD] = spec.pad;
    p[PARAM_ORIENT_MIN_PX] = spec.orientMinPx ?? Number.POSITIVE_INFINITY;
    p[PARAM_HALF_MIN] = spec.halfMin ?? Number.NEGATIVE_INFINITY;
    p[PARAM_HALF_MAX] = spec.halfMax ?? Number.POSITIVE_INFINITY;
  }

  /**
   * Whether a paint's cap takes the first rows in order (`PARAM_TAKE_FIRST`)
   * rather than a stride through them.
   */
  setTakeFirst(first) {
    this.params[PARAM_TAKE_FIRST] = first ? 1 : 0;
  }

  /**
   * Whether the layer leaves out contacts past the horizon, judging each
   * lifted to at least `liftM` above the ellipsoid as its own test does.
   * `counts`: those left out still count as contacts of a paint
   * (`PARAM_HORIZON_COUNTS`).
   */
  setHorizonCulls(culls, liftM = 0, counts = false) {
    this.params[PARAM_HORIZON_COUNTS] = culls && counts ? 1 : 0;
    this.params[PARAM_HORIZON_CULLS] = culls ? 1 : 0;
    this.params[PARAM_HORIZON_LIFT_M] = liftM > 0 ? liftM : 0;
  }

  /**
   * Start a frame: its motion clock (epoch ms; or none, to keep the one
   * written to `clock`); overrides of the last frame no longer hold.
   */
  beginFrame(clockMs) {
    // None given: the clock written to `clock` before (a number passed to a
    // call is boxed).
    if (clockMs !== undefined) this.clock = +clockMs;
    this.frame++;
    if (this.frame > 0xfffffff0) {
      this.frame = 1;
      this.overrideFrame.fill(0);
    }
  }

  /**
   * Where a contact moved on the CPU is this frame (`{x, y, z}`), and its
   * bracket's half width and height (CSS px; 0 for one sized by its type).
   */
  setOverride(slot, point, halfW, halfH) {
    if (this.override.length === 0) this._makeOverrides();
    this.overrideFrame[slot] = this.frame;
    const o = slot * OVERRIDE_STRIDE;
    this.override[o] = point.x;
    this.override[o + 1] = point.y;
    this.override[o + 2] = point.z;
    this.override[o + 3] = halfW;
    this.override[o + 4] = halfH;
  }

  /**
   * What changed since the last message, written into one (from the pool,
   * else new); every slot in the first. Send it with its `transferList()`
   * and have it handed back (`recycle`).
   * @returns {DetectionSourceMessage}
   */
  writeMessage() {
    const msg = this._pool.pop() ?? new DetectionSourceMessage();
    const full = !this._sentFirst;
    this._sentFirst = true;
    msg.full = full;
    msg.high = this.high;
    // Ids: every live one in a full message, else those new since.
    if (full) {
      this._newIds.length = 0;
      this._newIdSlots.length = 0;
      this._freed.length = 0;
      for (let s = 0; s < this.high; s++) {
        if (this.ids[s] === undefined) continue;
        this._newIds.push(this.ids[s]);
        this._newIdSlots.push(s);
      }
      for (let s = 0; s < this.high; s++)
        if (this.ids[s] === undefined) this._freed.push(s);
    }
    const idCount = this._newIds.length;
    msg.idSlots = fit(msg.idSlots, idCount);
    msg.ids.length = idCount;
    for (let i = 0; i < idCount; i++) {
      msg.idSlots[i] = this._newIdSlots[i];
      msg.ids[i] = this._newIds[i];
    }
    msg.idCount = idCount;
    this._newIds.length = 0;
    this._newIdSlots.length = 0;
    const freedCount = this._freed.length;
    msg.freed = fit(msg.freed, freedCount);
    for (let i = 0; i < freedCount; i++) msg.freed[i] = this._freed[i];
    msg.freedCount = freedCount;
    this._freed.length = 0;
    // Strings since the last.
    const from = full ? 0 : this._stringsSent;
    const stringCount = this.strings.length - from;
    msg.stringStart = from;
    msg.strings.length = stringCount;
    for (let i = 0; i < stringCount; i++)
      msg.strings[i] = this.strings[from + i];
    msg.stringCount = stringCount;
    this._stringsSent = this.strings.length;
    // Dictionaries when they changed.
    if (full || this._dictionariesChanged) {
      msg.types = this.types.slice();
      msg.tiers = this.tiers.slice();
    } else {
      msg.types = null;
      msg.tiers = null;
    }
    this._dictionariesChanged = false;
    // Changed slots.
    if (full) {
      for (let s = 0; s < this.high; s++)
        if (this.ids[s] !== undefined && this._dirtyFlag[s] === 0) {
          this._dirtyFlag[s] = 1;
          this._dirty[this._dirtyCount++] = s;
        }
    }
    const n = this._dirtyCount;
    const c = msg.columns;
    c.slots = fit(c.slots, n);
    c.kind = fit(c.kind, n);
    c.motion = fit(c.motion, n, MOTION_STRIDE);
    c.course = fit(c.course, n);
    // Empty where the source has had none.
    const glides = this.glide.length > 0;
    c.glide = glides ? fit(c.glide, n, 3) : NO_NUMBERS;
    c.type = fit(c.type, n);
    c.tier = fit(c.tier, n);
    c.flags = fit(c.flags, n);
    c.num = fit(c.num, n, NUM_STRIDE);
    c.sizeKind = fit(c.sizeKind, n);
    c.size = fit(c.size, n, SIZE_STRIDE);
    c.label = fit(c.label, n);
    c.metric = fit(c.metric, n);
    c.cardSource = fit(c.cardSource, n);
    c.cardEntry = fit(c.cardEntry, n);
    for (let i = 0; i < n; i++) {
      const s = this._dirty[i];
      this._dirtyFlag[s] = 0;
      c.slots[i] = s;
      c.kind[i] = this.kind[s];
      c.motion.set(
        this.motion.subarray(s * MOTION_STRIDE, (s + 1) * MOTION_STRIDE),
        i * MOTION_STRIDE,
      );
      c.course[i] = this.course[s];
      if (glides) {
        c.glide[i * 3] = this.glide[s * 3];
        c.glide[i * 3 + 1] = this.glide[s * 3 + 1];
        c.glide[i * 3 + 2] = this.glide[s * 3 + 2];
      }
      c.type[i] = this.type[s];
      c.tier[i] = this.tier[s];
      c.flags[i] = this.flags[s];
      c.num.set(
        this.num.subarray(s * NUM_STRIDE, (s + 1) * NUM_STRIDE),
        i * NUM_STRIDE,
      );
      c.sizeKind[i] = this.sizeKind[s];
      c.size.set(
        this.size.subarray(s * SIZE_STRIDE, (s + 1) * SIZE_STRIDE),
        i * SIZE_STRIDE,
      );
      c.label[i] = this.label[s];
      c.metric[i] = this.metric[s];
      c.cardSource[i] = this.cardSource[s];
      c.cardEntry[i] = this.cardEntry[s];
    }
    msg.dirtyCount = n;
    this._dirtyCount = 0;
    // The order when it changed.
    if (full || this._orderChanged) {
      msg.order = fit(msg.order, this.count);
      msg.order.set(this.order.subarray(0, this.count));
      msg.orderCount = this.count;
    } else msg.orderCount = -1;
    this._orderChanged = false;
    msg.count = this.count;
    msg.params.set(this.params);
    msg.clock = this.clock;
    msg.frame = this.frame;
    // This frame's overrides.
    let overrides = 0;
    for (let i = 0; i < this.count; i++)
      if (this.overridden(this.order[i])) overrides++;
    msg.overrideSlots = fit(msg.overrideSlots, overrides);
    msg.override = fit(msg.override, overrides, OVERRIDE_STRIDE);
    let k = 0;
    for (let i = 0; i < this.count; i++) {
      const s = this.order[i];
      if (!this.overridden(s)) continue;
      msg.overrideSlots[k] = s;
      for (let f = 0; f < OVERRIDE_STRIDE; f++)
        msg.override[k * OVERRIDE_STRIDE + f] =
          this.override[s * OVERRIDE_STRIDE + f];
      k++;
    }
    msg.overrideCount = overrides;
    return msg;
  }

  /**
   * A message handed back by its receiver, to be written again: the one
   * sent, or a copy of it that crossed back from another thread.
   */
  recycle(message) {
    if (this._pool.length >= 4) return;
    if (!(message instanceof DetectionSourceMessage)) {
      Object.setPrototypeOf(message, DetectionSourceMessage.prototype);
      Object.setPrototypeOf(message.columns, MessageColumns.prototype);
    }
    this._pool.push(message);
  }
}

/** A receiver's copy of a source's columns, kept by its messages. */
export class DetectionSourceMirror extends DetectionColumns {
  /** Apply a message (`DetectionSource.writeMessage`). */
  apply(msg) {
    if (msg.full) {
      this.slots.clear();
      this.free.length = 0;
      for (let s = 0; s < this.high; s++) {
        if (this.ids[s] !== undefined) this.gen[s]++;
        this.ids[s] = undefined;
        this.records[s] = undefined;
      }
      this.strings.length = 0;
      // A full message may come from another source whose frames count
      // from where this one's did: none of the old overrides holds.
      this.overrideFrame.fill(0);
    }
    this.ensureSlots(msg.high);
    for (let i = 0; i < msg.freedCount; i++) {
      const slot = msg.freed[i];
      const id = this.ids[slot];
      if (id !== undefined && this.slots.get(id) === slot)
        this.slots.delete(id);
      this.ids[slot] = undefined;
      this.records[slot] = undefined;
      this.clearSlot(slot);
    }
    for (let i = 0; i < msg.idCount; i++) {
      const slot = msg.idSlots[i];
      const id = msg.ids[i];
      const was = this.ids[slot];
      if (was !== undefined && this.slots.get(was) === slot)
        this.slots.delete(was);
      if (was !== id) this.gen[slot]++;
      this.ids[slot] = id;
      this.slots.set(id, slot);
      this.records[slot] = undefined;
    }
    // The free slots again only when ids came or went (written in place:
    // an array emptied drops its storage, and grows it again).
    if (
      msg.full ||
      msg.idCount > 0 ||
      msg.freedCount > 0 ||
      msg.high !== this.high
    ) {
      this.high = msg.high;
      let k = 0;
      for (let s = 0; s < this.high; s++)
        if (this.ids[s] === undefined) this.free[k++] = s;
      this.free.length = k;
    }
    for (let i = 0; i < msg.stringCount; i++)
      this.strings[msg.stringStart + i] = msg.strings[i];
    if (msg.types) {
      this.types = msg.types.slice();
      this.tiers = msg.tiers.slice();
      this.dictionaryRevision++;
    }
    const c = msg.columns;
    const glides = c.glide.length > 0;
    if (glides && this.glide.length === 0) this._makeGlides();
    for (let i = 0; i < msg.dirtyCount; i++) {
      const s = c.slots[i];
      this.kind[s] = c.kind[i];
      this.motion.set(
        c.motion.subarray(i * MOTION_STRIDE, (i + 1) * MOTION_STRIDE),
        s * MOTION_STRIDE,
      );
      this.course[s] = c.course[i];
      if (glides) {
        this.glide[s * 3] = c.glide[i * 3];
        this.glide[s * 3 + 1] = c.glide[i * 3 + 1];
        this.glide[s * 3 + 2] = c.glide[i * 3 + 2];
      } else if (this.glide.length > 0)
        this.glide.fill(Number.NaN, s * 3, s * 3 + 3);
      this.type[s] = c.type[i];
      this.tier[s] = c.tier[i];
      this.flags[s] = c.flags[i];
      this.num.set(
        c.num.subarray(i * NUM_STRIDE, (i + 1) * NUM_STRIDE),
        s * NUM_STRIDE,
      );
      this.sizeKind[s] = c.sizeKind[i];
      this.size.set(
        c.size.subarray(i * SIZE_STRIDE, (i + 1) * SIZE_STRIDE),
        s * SIZE_STRIDE,
      );
      this.label[s] = c.label[i];
      this.metric[s] = c.metric[i];
      this.cardSource[s] = c.cardSource[i];
      this.cardEntry[s] = c.cardEntry[i];
      this.rev[s]++;
    }
    // The tracked slots: every one again on a full message, else those
    // let go and those changed.
    const tracked = this.trackedSlots;
    if (msg.full) {
      tracked.clear();
      for (let s = 0; s < this.high; s++)
        if (this.ids[s] !== undefined && (this.flags[s] & FLAG_TRACKED) !== 0)
          tracked.add(s);
    } else {
      if (tracked.size > 0)
        for (let i = 0; i < msg.freedCount; i++) tracked.delete(msg.freed[i]);
      for (let i = 0; i < msg.dirtyCount; i++) {
        const s = c.slots[i];
        if (this.ids[s] !== undefined && (this.flags[s] & FLAG_TRACKED) !== 0)
          tracked.add(s);
        else if (tracked.size > 0) tracked.delete(s);
      }
    }
    if (msg.orderCount >= 0) {
      this.order.set(msg.order.subarray(0, msg.orderCount));
      this.orderRevision++;
    }
    this.count = msg.count;
    this.params.set(msg.params);
    this.clock = msg.clock;
    this.frame = msg.frame;
    if (msg.overrideCount > 0 && this.override.length === 0)
      this._makeOverrides();
    for (let i = 0; i < msg.overrideCount; i++) {
      const s = msg.overrideSlots[i];
      this.overrideFrame[s] = msg.frame;
      for (let f = 0; f < OVERRIDE_STRIDE; f++)
        this.override[s * OVERRIDE_STRIDE + f] =
          msg.override[i * OVERRIDE_STRIDE + f];
    }
  }
}

// ---------------------------------------------------------------------------
// Reading a slot
// ---------------------------------------------------------------------------

/**
 * A segment of each kind, filled from a slot's numbers to be placed by
 * (`motionPositionAt` reads no course).
 */
class LerpSegment {
  constructor() {
    this.kind = 'lerp';
    this.from = new Vec3();
    this.to = new Vec3();
    this.t0 = 0;
    this.t1 = 0;
  }
}
class ArcSegment {
  constructor() {
    this.kind = 'arc';
    this.fix = new Vec3();
    this.t0 = 0;
    this.minDtS = 0;
    this.maxDtS = 0;
    this.speedMps = 0;
    this.trackDeg = 0;
    this.turnRateDps = 0;
    this.climbMps = 0;
  }
}

/**
 * Reads slots as detection reads them, allocating nothing: where a contact
 * is at its source's clock (`position`) and its bracket's half width and
 * height before detection's own padding (`bracket`).
 */
export class DetectionRowReader {
  constructor() {
    this._lerp = new LerpSegment();
    this._arc = new ArcSegment();
    this._clock = new MotionClock();
    this._path = new MotionPath();
    this._point = new Vec3();
    /**
     * Out of `bracket` (`OUT_HALF_WIDTH`, `OUT_HALF_HEIGHT`, `OUT_DRAWN_PX`)
     * and `course` (`OUT_COURSE`): numbers written here, not to fields,
     * each of whose writes would box the number once a field holds more
     * than one kind of value.
     */
    this.out = new Float64Array(6);
    /** The camera, for icons (`view`). */
    this.sizer = new IconSizer();
    this._pose = null;
  }

  /**
   * The camera icons are sized against this pass (as `IconSizer.view`),
   * with the pose's `right` and `up` for turned brackets.
   */
  /**
   * The point `xyz` (a slot's, as `position` read it) as the collection's
   * horizon test judges it, into `out`: raised along its geocentric
   * direction to at least the source's `PARAM_HORIZON_LIFT_M` above the
   * ellipsoid (`liftedForHorizonInto`, step for step); as it is with none.
   */
  horizonPoint(cols, xyz, out) {
    const px = xyz[0];
    const py = xyz[1];
    const pz = xyz[2];
    const lift = cols.params[PARAM_HORIZON_LIFT_M];
    if (!(lift > 0)) {
      out[0] = px;
      out[1] = py;
      out[2] = pz;
      return;
    }
    const o = WGS84.oneOverRadii;
    const radius = Math.sqrt(px * px + py * py + pz * pz);
    const sx = px * o.x;
    const sy = py * o.y;
    const sz = pz * o.z;
    const scaled = Math.sqrt(sx * sx + sy * sy + sz * sz);
    const height = radius * (1 - 1 / scaled);
    const k = Math.max(0, lift - height) / radius;
    out[0] = px + px * k;
    out[1] = py + py * k;
    out[2] = pz + pz * k;
  }

  view(pose, eye, viewportHeightCssPx) {
    this.sizer.view(pose, eye, viewportHeightCssPx);
    this._pose = pose ?? null;
  }

  _fill(cols, slot) {
    const m = cols.motion;
    const o = slot * MOTION_STRIDE;
    switch (cols.kind[slot]) {
      case MOTION_LERP: {
        const seg = this._lerp;
        seg.from.x = m[o];
        seg.from.y = m[o + 1];
        seg.from.z = m[o + 2];
        seg.to.x = m[o + 3];
        seg.to.y = m[o + 4];
        seg.to.z = m[o + 5];
        seg.t0 = m[o + 6];
        seg.t1 = m[o + 7];
        return seg;
      }
      case MOTION_ARC: {
        const seg = this._arc;
        seg.fix.x = m[o];
        seg.fix.y = m[o + 1];
        seg.fix.z = m[o + 2];
        seg.t0 = m[o + 3];
        seg.minDtS = m[o + 4];
        seg.maxDtS = m[o + 5];
        seg.speedMps = m[o + 6];
        seg.trackDeg = m[o + 7];
        seg.turnRateDps = m[o + 8];
        seg.climbMps = m[o + 9];
        return seg;
      }
      default:
        return null;
    }
  }

  /**
   * Where the slot's contact is at its source's clock (its override this
   * frame, else its motion), into `out[0..2]`.
   * @param {DetectionColumns} cols
   * @param {number} slot
   * @param {Float64Array} out
   */
  position(cols, slot, out) {
    if (cols.overrideFrame[slot] === cols.frame && cols.frame !== 0) {
      const o = slot * OVERRIDE_STRIDE;
      out[0] = cols.override[o];
      out[1] = cols.override[o + 1];
      out[2] = cols.override[o + 2];
      return;
    }
    const kind = cols.kind[slot];
    const o = slot * MOTION_STRIDE;
    if (kind === MOTION_POINT) {
      out[0] = cols.motion[o];
      out[1] = cols.motion[o + 1];
      out[2] = cols.motion[o + 2];
      return;
    }
    this._clock.t = cols.clock;
    // Lerps and arcs are read through a path of the reader's own, filled
    // from the columns' numbers and written into `out`: motionPositionAt is
    // shared with every layer's segment and result shapes, and a megamorphic
    // read or write of a number allocates one.
    const m = cols.motion;
    const path = this._path;
    if (kind === MOTION_LERP) {
      path.fillLerpFrom(m, o);
      path.atInto(this._clock, out, 0);
      return;
    }
    if (kind === MOTION_ARC) {
      path.fillArcFrom(m, o);
      path.atInto(this._clock, out, 0);
      return;
    }
    const p = motionPositionAt(
      this._fill(cols, slot),
      this._point,
      this._clock,
      this._point,
    );
    out[0] = p.x;
    out[1] = p.y;
    out[2] = p.z;
  }

  /**
   * The course the slot's contact is drawn with at its source's clock, into
   * `courseDeg`: `motionCourse` (`iconMotion.js`) of its segment, own
   * course and glide, step for step, with no number passed to or returned
   * from a call (each would be boxed).
   *
   * Each `((x % 360) + 360) % 360` is wrapped without a remainder where
   * none is needed (a remainder of numbers that are not small integers is
   * a call into the engine), to the same number: an x within ±360 is its
   * own remainder r, and w = r + 360, in (0, 720], has w as its remainder
   * below 360 and w - 360 (exact) below 720; 720, NaN and the infinities
   * take the remainders as written.
   */
  course(cols, slot) {
    const m = cols.motion;
    const o = slot * MOTION_STRIDE;
    const kind = cols.kind[slot];
    const own = cols.course[slot];
    const t = cols.clock;
    // The segment's course at `t` (`segmentCourseAt`), then at the glide's
    // start.
    // Numbers from the start: a variable that starts undefined holds its
    // numbers boxed.
    let target = 0;
    let start = 0;
    const g = slot * 3;
    const glided = cols.glide.length > 0 && cols.glide[g] === cols.glide[g];
    for (let pass = 0; pass < (glided ? 2 : 1); pass++) {
      const at = pass === 0 ? t : cols.glide[g + 1];
      let deg;
      if (kind === MOTION_LERP) {
        const c0 = m[o + 8] === m[o + 8] ? m[o + 8] : own === own ? own : 0;
        const t0 = m[o + 6];
        const span = Math.max(m[o + 7] - t0, LERP_STEP_MS);
        const f = Math.min(1, Math.max(0, (at - t0) / span));
        const slope = m[o + 9] || 0;
        // ((c0 % 360) + 360) % 360, wrapped (see `course`).
        const r = c0 > -360 && c0 < 360 ? c0 : c0 % 360;
        const w = r + 360;
        deg = (w < 360 ? w : w < 720 ? w - 360 : w % 360) + slope * f;
      } else if (kind === MOTION_ARC) {
        let omega = (m[o + 8] || 0) * DEG;
        if (Math.abs(omega) < STRAIGHT_BELOW_RAD_PER_S) omega = 0;
        const dt = Math.min(
          m[o + 5],
          Math.max(m[o + 4], (at - m[o + 3]) / 1000),
        );
        const track = m[o + 7] || 0;
        // ((track % 360) + 360) % 360, wrapped (see `course`).
        const r = track > -360 && track < 360 ? track : track % 360;
        const w = r + 360;
        deg = (w < 360 ? w : w < 720 ? w - 360 : w % 360) + (omega / DEG) * dt;
      } else {
        const c = own === own ? own : 0;
        // ((c % 360) + 360) % 360, wrapped (see `course`).
        const r = c > -360 && c < 360 ? c : c % 360;
        const w = r + 360;
        deg = w < 360 ? w : w < 720 ? w - 360 : w % 360;
      }
      if (pass === 0) target = deg;
      else start = deg;
    }
    if (!glided) {
      // ((target % 360) + 360) % 360, wrapped (see `course`).
      const r = target > -360 && target < 360 ? target : target % 360;
      const w = r + 360;
      this.out[OUT_COURSE] = w < 360 ? w : w < 720 ? w - 360 : w % 360;
      return;
    }
    const from = cols.glide[g];
    const glideT0 = cols.glide[g + 1];
    const rate = cols.glide[g + 2];
    // `glideOffset`: norm180 of the glide's start against the segment's.
    // (((from - start) % 360) + 360) % 360, wrapped (see `course`).
    const d = from - start;
    const dr = d > -360 && d < 360 ? d : d % 360;
    const dw = dr + 360;
    let offset = dw < 360 ? dw : dw < 720 ? dw - 360 : dw % 360;
    if (offset > 180) offset -= 360;
    let deg;
    if (!(rate > 0)) deg = start + offset;
    else if (offset === 0) deg = target;
    else {
      const toward = -Math.sign(offset);
      const turned = rate * (Math.max(0, t - glideT0) / 1000);
      const gap = toward * (target - start - offset);
      deg = turned < gap ? start + offset + toward * turned : target;
    }
    // ((deg % 360) + 360) % 360, wrapped (see `course`).
    const r = deg > -360 && deg < 360 ? deg : deg % 360;
    const w = r + 360;
    this.out[OUT_COURSE] = w < 360 ? w : w < 720 ? w - 360 : w % 360;
  }

  /**
   * The bracket's half width and height (`bracketHalfWidth`,
   * `bracketHalfHeight`, 0 for one sized by its type) of the slot's contact
   * at `xyz` (where `position` put it).
   * @param {DetectionColumns} cols
   * @param {number} slot
   * @param {Float64Array} xyz
   */
  bracket(cols, slot, xyz) {
    if (cols.overrideFrame[slot] === cols.frame && cols.frame !== 0) {
      const o = slot * OVERRIDE_STRIDE;
      this.out[OUT_HALF_WIDTH] = cols.override[o + 3];
      this.out[OUT_HALF_HEIGHT] = cols.override[o + 4];
      return;
    }
    const o = slot * SIZE_STRIDE;
    const s = cols.size;
    switch (cols.sizeKind[slot]) {
      case SIZE_FIXED:
        this.out[OUT_HALF_WIDTH] = s[o];
        this.out[OUT_HALF_HEIGHT] = s[o + 1];
        return;
      case SIZE_ICON: {
        const sizer = this.sizer;
        const p = cols.params;
        sizer.recedes = p[PARAM_RECEDES] === 1;
        sizer.limbM = p[PARAM_LIMB_M];
        sizer.strength = p[PARAM_STRENGTH];
        sizer.shrink = p[PARAM_SHRINK];
        sizer.startLimbRatio = p[PARAM_START_LIMB_RATIO];
        sizer.scaleFloor = p[PARAM_SCALE_FLOOR];
        sizer.posX = xyz[0];
        sizer.posY = xyz[1];
        sizer.posZ = xyz[2];
        this._measure(s, o);
        let limbScale = 1;
        if ((cols.flags[slot] & FLAG_TRACKED) === 0) {
          sizer.measureRecede();
          limbScale = sizer.recedeScale;
        }
        sizer.symPx = s[o] * sizer.nearFarScale * limbScale;
        sizer.trueSizeM = s[o + 1] > 0 ? s[o + 1] : 0;
        sizer.drawn();
        const drawnPx = sizer.drawnPx;
        this.out[OUT_DRAWN_PX] = drawnPx;
        const half = Math.max(
          p[PARAM_HALF_MIN],
          Math.min(
            p[PARAM_HALF_MAX],
            Math.ceil((drawnPx * p[PARAM_HALF_NUM]) / p[PARAM_HALF_DEN]) +
              p[PARAM_HALF_PAD],
          ),
        );
        this.out[OUT_HALF_WIDTH] = half;
        this.out[OUT_HALF_HEIGHT] = half;
        const pose = this._pose;
        if (s[o + 6] !== s[o + 6] || !pose?.right || !pose.up) return;
        const flags = cols.flags[slot];
        const mpp = sizer.metersPerPixel;
        if ((flags & FLAG_TURN_AS_MODEL) !== 0) {
          if (!(mpp > 0)) return;
          this.out[OUT_UNITS] = mpp;
        } else if ((flags & FLAG_TURN_AT_TRUE_SIZE) !== 0) {
          const trueSizeM = sizer.trueSizeM;
          if (!(mpp > 0) || !(trueSizeM > 0)) return;
          if (trueSizeM / mpp < sizer.symPx) return;
          this.out[OUT_UNITS] = s[o + 9] / drawnPx;
        } else {
          if (!(drawnPx >= p[PARAM_ORIENT_MIN_PX])) return;
          this.out[OUT_UNITS] = s[o + 9] / drawnPx;
        }
        // A heading of its own that is not a number turns it as 0 (north),
        // as a course that is not does.
        if ((flags & FLAG_TURN_BY_HEADING) !== 0)
          this.out[OUT_HEADING] = (cols.course[slot] || 0) * RADIANS_PER_DEGREE;
        else {
          this.course(cols, slot);
          this.out[OUT_HEADING] = ((this.out[OUT_COURSE] || 0) * Math.PI) / 180;
        }
        this._turned(xyz, pose, s, o);
        return;
      }
      default:
        this.out[OUT_HALF_WIDTH] = 0;
        this.out[OUT_HALF_HEIGHT] = 0;
    }
  }

  /**
   * The bracket of a contact turned by `OUT_HEADING` (radians), at `xyz`:
   * `sizeOrientedBracket` (`iconTrueSize.js`) of `headingFrame`
   * (`modelRecord.js`) at its point, by the beam, length and height in
   * `s` from `o + 6` and `OUT_UNITS` units per pixel,
   * step for step, allocating nothing.
   */
  _turned(xyz, pose, s, o) {
    const ox = xyz[0];
    const oy = xyz[1];
    const oz = xyz[2];
    // `eastNorthUpInto` on WGS84, then the turn (`headingFrame`).
    let ex, ey, nx, ny, nz, ux, uy, uz;
    const ez = 0;
    if (Math.abs(ox - 0) <= EPSILON14 && Math.abs(oy - 0) <= EPSILON14) {
      const sign = Math.sign(oz) || 1;
      ex = ny = nz = ux = uy = 0;
      ey = 1;
      nx = -sign;
      uz = sign;
    } else {
      const r = WGS84.oneOverRadiiSquared;
      const x = ox * r.x;
      const y = oy * r.y;
      const z = oz * r.z;
      const length = Math.sqrt(x * x + y * y + z * z);
      ux = x / length;
      uy = y / length;
      uz = z / length;
      const horizontal = Math.sqrt(oy * oy + ox * ox);
      ex = -oy / horizontal;
      ey = ox / horizontal;
      nx = -uz * ey;
      ny = uz * ex;
      nz = ux * ey - uy * ex;
    }
    const heading = this.out[OUT_HEADING];
    const c = Math.cos(heading);
    const sn = Math.sin(heading);
    const f0 = ex * c - nx * sn;
    const f1 = ey * c - ny * sn;
    const f2 = ez * c - nz * sn;
    const f4 = ex * sn + nx * c;
    const f5 = ey * sn + ny * c;
    const f6 = ez * sn + nz * c;
    const beam = s[o + 6];
    const length = s[o + 7];
    const vertical = s[o + 8];
    const mpp = this.out[OUT_UNITS];
    // `modelBracketHalfExtent` along the camera's right, then its up.
    for (let axis = 0; axis < 2; axis++) {
      const a = axis === 0 ? pose.right : pose.up;
      const halfSpan =
        (Math.abs(a.x * f0 + a.y * f1 + a.z * f2) * beam) / 2 +
        (Math.abs(a.x * f4 + a.y * f5 + a.z * f6) * length) / 2 +
        Math.abs(a.x * ux + a.y * uy + a.z * uz) * vertical;
      const half = Math.ceil(halfSpan / mpp) + 2;
      if (axis === 0) this.out[OUT_HALF_WIDTH] = half;
      else this.out[OUT_HALF_HEIGHT] = half;
    }
  }

  /** `IconSizer.measure` with the slot's curve, kept in `size` (no object). */
  _measure(s, o) {
    const sizer = this.sizer;
    const px = sizer.posX;
    const py = sizer.posY;
    const pz = sizer.posZ;
    if (sizer.hasEye) {
      const x = sizer.eyeX - px;
      const y = sizer.eyeY - py;
      const z = sizer.eyeZ - pz;
      sizer.rangeM = Math.sqrt(x * x + y * y + z * z);
    } else sizer.rangeM = Number.NaN;
    sizer.metersPerPixel = Number.NaN;
    if (sizer.posed) {
      const dx = px - sizer.poseX;
      const dy = py - sizer.poseY;
      const dz = pz - sizer.poseZ;
      const depth = dx * sizer.dirX + dy * sizer.dirY + dz * sizer.dirZ;
      if (depth > 0)
        sizer.metersPerPixel =
          (2 * depth * sizer.tanHalfFovy) / sizer.viewportHeight;
    }
    const distanceM = sizer.rangeM;
    sizer.nearFarScale = 1;
    // No curve (NaN near): a scale of 1, as `measure(null)`.
    if (!(s[o + 2] === s[o + 2]) || !Number.isFinite(distanceM)) return;
    const near = s[o + 2];
    const far = s[o + 4];
    const nearSq = near * near;
    const farSq = far * far;
    if (!Number.isFinite(nearSq) || !Number.isFinite(farSq) || farSq <= nearSq)
      return;
    const rawT = (distanceM * distanceM - nearSq) / (farSq - nearSq);
    // Clamped to 1 or 0, its power is that number (`Math.pow` of either is
    // it, exactly): the call only between them.
    const t = rawT >= 1 ? 1 : rawT > 0 ? Math.pow(rawT, 0.2) : 0;
    sizer.nearFarScale = s[o + 3] + (s[o + 5] - s[o + 3]) * t;
  }
}

// ---------------------------------------------------------------------------
// Packing objects
// ---------------------------------------------------------------------------

/**
 * The columns of a layer that hands detection objects
 * (`getDetectableObjects`), packed by detection from them: a slot a call's
 * object, in the order given (`add`), each packed (`pack`) from its object
 * as detection reads it, where it reads it. The object stays the slot's
 * record.
 */
export class PackedDetectionColumns extends DetectionColumns {
  constructor() {
    super();
    this.packed = true;
    /** Each slot's source id, as detection names it. */
    this.sourceIds = [];
    this._lastType = undefined;
    this._lastTypeCode = 0;
    this._typeIndex = new Map();
  }

  /** Start a call's objects again. */
  begin() {
    this.count = 0;
  }

  /** Add an object; its slot. */
  add(obj) {
    const slot = this.count++;
    if (slot >= this.capacity) this.ensureSlots(slot + 1);
    if (slot >= this.high) this.high = slot + 1;
    this.records[slot] = obj;
    this.order[slot] = slot;
    return slot;
  }

  /** Let go of the objects past the first `count`. */
  trim() {
    for (let s = this.count; s < this.high; s++) {
      this.records[s] = undefined;
      this.sourceIds[s] = undefined;
    }
    this.high = this.count;
  }

  _typeCode(type) {
    if (type === this._lastType && this.types.length > 0)
      return this._lastTypeCode;
    let code = this._typeIndex.get(type);
    if (code === undefined) {
      code = this.types.length;
      this.types.push(type);
      this._typeIndex.set(type, code);
      this.dictionaryRevision++;
    }
    this._lastType = type;
    this._lastTypeCode = code;
    return code;
  }

  /**
   * Pack a slot from its object as it is now (`rowIndex`, the row it was
   * collected as, names one with no id): false for one with no position.
   * Its position is read as detection reads it (`positionXYZ` when it is a
   * point, else `position`).
   * @param {number} slot
   * @param {number} rowIndex
   * @returns {boolean}
   */
  pack(slot, rowIndex) {
    const obj = this.records[slot];
    const position = obj.position;
    if (!position) return false;
    const o = slot * MOTION_STRIDE;
    const xyz = obj.positionXYZ;
    // An array shorter than a point is not one: `position` it is.
    if (xyz !== undefined && xyz !== null && xyz.length >= 3) {
      this.motion[o] = xyz[0];
      this.motion[o + 1] = xyz[1];
      this.motion[o + 2] = xyz[2];
    } else {
      this.motion[o] = position.x;
      this.motion[o + 1] = position.y;
      this.motion[o + 2] = position.z;
    }
    this.kind[slot] = MOTION_POINT;
    this.type[slot] = this._typeCode(obj.type);
    let flags = 0;
    const skipLabel = obj.skipLabel;
    if (skipLabel) flags |= FLAG_SKIP_LABEL;
    if (skipLabel === true && obj.tracked !== false) flags |= FLAG_TRACKED;
    if (obj.pipLod === true) flags |= FLAG_PIP_LOD;
    if (obj.depthTested === true) flags |= FLAG_DEPTH_TESTED;
    if (obj.cardEntryId) flags |= FLAG_HAS_CARD;
    this.flags[slot] = flags;
    const so = slot * SIZE_STRIDE;
    if (obj.bracketHalfWidth > 0 && obj.bracketHalfHeight > 0) {
      this.sizeKind[slot] = SIZE_FIXED;
      this.size[so] = obj.bracketHalfWidth;
      this.size[so + 1] = obj.bracketHalfHeight;
    } else this.sizeKind[slot] = SIZE_NONE;
    const id = obj.sourceId ?? obj.id ?? rowIndex;
    // Its FRP and magnitude, read each pack (a layer may revise either on
    // the same object), and only for the kinds sized by them: a layer's
    // objects take detection's own fields as it reads them, so a load of
    // theirs sees many shapes, and a number read that way is made anew.
    const no = slot * NUM_STRIDE;
    const type = obj.type;
    const num = this.num;
    if (type === 'FIRE') num[no + NUM_FRP] = Number(obj.frp);
    else num[no + NUM_FRP] = Number.NaN;
    if (type === 'QUAKE') num[no + NUM_MAGNITUDE] = Number(obj.magnitude);
    else num[no + NUM_MAGNITUDE] = Number.NaN;
    this.sourceIds[slot] = id;
    return true;
  }
}
