/**
 * The detection overlay's solve as arithmetic over columns: which contacts
 * hold a box, which boxes let their labels go and why, and which of the
 * boxed contacts are the label cohort the label arbiter places. It reads a
 * `DetectionSolveInput` the main thread packs from the contacts its sweep
 * collected (one row a contact that may hold a box), a parameter block and
 * the rows' box states, and writes a `DetectionSolveOutput`; both are kept
 * and reused, so a solve allocates nothing once their columns have grown.
 *
 * It imports nothing that touches the page, a renderer, the render governor
 * or the motion preference, so a worker can run it: `detection.js` calls it
 * in place for now, owns the box states and applies what it writes.
 *
 * A row's key id is its index: the main thread keeps the key (layer and
 * source) of each row it packs, and every row index written here names one.
 */
import {
  ALLOCATION_ELASTIC,
  ALLOCATION_WEIGHTED,
  BRACKET_ALPHA_STEPS,
  outsideKeyholeBoxCap,
} from './detectionPolicy.js';
import { allocateLayerQuotasInto } from './labelArbiter.js';
import { VIEW_BAND_IDS } from './viewBands.js';
import {
  WorldCellTable,
  worldCellKeyAt,
  worldLevelForResolutionAt,
} from './worldHierarchy.js';

// ---------------------------------------------------------------------------
// Layout
// ---------------------------------------------------------------------------

/** The parameter block's slots (`DetectionSolveInput.params`). */
export const P_WIDTH = 0;
export const P_HEIGHT = 1;
export const P_KEYHOLE_X = 2;
export const P_KEYHOLE_Y = 3;
export const P_KEYHOLE_RADIUS = 4;
/** The keyhole's tuned outside opacity. */
export const P_OUTSIDE_OPACITY = 5;
/** The floor a label's keyhole alpha is lifted to outside the keyhole. */
export const P_LABEL_OUTSIDE_FLOOR = 6;
export const P_ALTITUDE = 7;
export const P_METERS_PER_PX = 8;
export const P_BOX_BUDGET = 9;
export const P_LABEL_BUDGET = 10;
/** Protected brackets painted this frame, which the label budget leaves room for. */
export const P_PROTECTED = 11;
export const P_NOW = 12;
/** When the last solve ran, or 0 for none. */
export const P_LAST_SOLVE_AT = 13;
/** The altitude of the last solve. */
export const P_LAST_SOLVE_ALTITUDE = 14;
/** `MOTION_REST`, `MOTION_MOVING` or `MOTION_FAST`. */
export const P_MOTION = 15;
/** 1 while the camera zooms. */
export const P_ZOOMING = 16;
/** The camera's smoothed screen flow, px/s. */
export const P_FLOW = 17;
export const P_DENSITY = 18;
/** `allocationCode` of the allocation strategy. */
export const P_ALLOCATION = 19;
/** 1 while the Cockpit rides a satellite. */
export const P_ORBITAL = 20;
/** 1 behind an NVG / FLIR tube. */
export const P_SENSOR_TUBE = 21;
/** The view regime's index in `VIEW_BAND_IDS`, or -1. */
export const P_VIEW_REGIME = 22;
/** 1 in the ramp after the camera settles. */
export const P_SETTLE_RAMP = 23;
/** 1 on a camera cut. */
export const P_TELEPORTED = 24;
/** How many labels the arbiter holds selected before this solve. */
export const P_LABELS_HELD = 25;
/** The last solve's effective box budget (0 for none): this one shrinks from it. */
export const P_LAST_BOX_BUDGET = 26;
/** The last solve's effective label budget (0 for none). */
export const P_LAST_LABEL_BUDGET = 27;
/** The last solve's world cell level (-1 for none). */
export const P_WORLD_LEVEL = 28;
/** 1 when the paint draws every glyph. */
export const P_ALL_GLYPHS = 29;
export const PARAM_COUNT = 30;

export const MOTION_REST = 0;
export const MOTION_MOVING = 1;
export const MOTION_FAST = 2;

/** The parameter block's code for an allocation strategy. */
export function allocationCode(strategy) {
  return strategy === ALLOCATION_ELASTIC ? 1 : 0;
}

/** The contact holds a label it keeps (its own, not withdrawn by its layer). */
export const ROW_HOLDS_LABEL = 1;
/** The arbiter holds the contact's label selected. */
export const ROW_SELECTED_LABEL = 2;
/** The contact has a live or fading label. */
export const ROW_RENDER_LABEL = 4;
/** The contact can take a label: its layer gives one, with text. */
export const ROW_LABEL_ELIGIBLE = 8;
/** The contact had a label cell in the last solve (`labelCellX`, `labelCellY`). */
export const ROW_CELL_HELD = 16;
/**
 * The contact is out of admission: it holds a box but may not be offered
 * one (a paint of callouts only, and it has no text). It is counted in the
 * box capacity, as the sweep counts it, and is in no layer.
 */
export const ROW_OUT_OF_ADMISSION = 32;

/** A row's box state: it has one. */
export const STATE_PRESENT = 1;
/** A row's box state: selected. */
export const STATE_SELECTED = 2;

/** Release reasons, by code (`DetectionSolveOutput.releaseReason`). */
export const RELEASE_REASONS = Object.freeze([
  'budget',
  'layerQuota',
  'collision',
  'outranked',
]);
const R_BUDGET = 0;
const R_LAYER_QUOTA = 1;
const R_COLLISION = 2;
const R_OUTRANKED = 3;
/** A release op that lets a row's label go for a reason. */
export const OP_RELEASE = 0;
/** A release op that clears a row's release: its box is kept. */
export const OP_KEEP = 1;

/** A selected box newly admitted by this solve. */
export const BOX_NEW = 1;

const MOTION_SHRINK_FACTOR = 0.88;
const STOP_ADMISSION_MULT = Object.freeze({
  0: 0.5,
  25: 0.5,
  50: 0.75,
  75: 1,
  100: 1.5,
});
const MOTION_TWIRL_FREEZE_PX_S = 180;
const BOX_MIN_LIFETIME_MS = 2000;
const ALERT_BOX_PRIORITY = 125;
const BOX_CLR_CELL_PX = 48;
const BITREV4 = Object.freeze([
  0, 8, 4, 12, 2, 10, 6, 14, 1, 9, 5, 13, 3, 11, 7, 15,
]);

const growF64 = (old, cap) => {
  const next = new Float64Array(cap);
  next.set(old);
  return next;
};
const growF32 = (old, cap) => {
  const next = new Float32Array(cap);
  next.set(old);
  return next;
};
const growU8 = (old, cap) => {
  const next = new Uint8Array(cap);
  next.set(old);
  return next;
};
const growI16 = (old, cap) => {
  const next = new Int16Array(cap);
  next.set(old);
  return next;
};
const growI32 = (old, cap) => {
  const next = new Int32Array(cap);
  next.set(old);
  return next;
};
const growU32 = (old, cap) => {
  const next = new Uint32Array(cap);
  next.set(old);
  return next;
};

function capacityFor(current, needed, floor) {
  let cap = Math.max(floor, current);
  while (cap < needed) cap *= 2;
  return cap;
}

/**
 * What a solve reads: `rowCount` rows of columns, one a contact that may
 * hold a box, the layers they belong to and the parameter block. Every
 * column is a typed array; the layer ids are the layers' string table.
 */
export class DetectionSolveInput {
  constructor(capacity = 256) {
    this.rowCount = 0;
    this.layerCount = 0;
    this.params = new Float64Array(PARAM_COUNT);
    // Rows: screen point and base half extents, CSS px.
    this.x = new Float64Array(capacity);
    this.y = new Float64Array(capacity);
    this.halfW = new Float64Array(capacity);
    this.halfH = new Float64Array(capacity);
    // Rows: world position, metres (its world cell).
    this.wx = new Float64Array(capacity);
    this.wy = new Float64Array(capacity);
    this.wz = new Float64Array(capacity);
    /** The keyhole's alpha at the contact. */
    this.keyholeAlpha = new Float32Array(capacity);
    /** The admission alpha's band (1 to `BRACKET_ALPHA_STEPS`). */
    this.band = new Uint8Array(capacity);
    this.priority = new Int16Array(capacity);
    /** The contact's stable identity hash, the last tie-break. */
    this.hash = new Uint32Array(capacity);
    /** The row's layer, an index into `layerIds`. */
    this.layer = new Int16Array(capacity);
    /** `ROW_*` bits. */
    this.flags = new Uint8Array(capacity);
    /** The label cell it had in the last solve (`ROW_CELL_HELD`). */
    this.labelCellX = new Int32Array(capacity);
    this.labelCellY = new Int32Array(capacity);
    // Rows: the box state as the main thread holds it (`STATE_*` bits).
    this.state = new Uint8Array(capacity);
    this.stateCooldownUntil = new Float64Array(capacity);
    this.stateSelectedAt = new Float64Array(capacity);
    /** The side of the keyhole (1 outside) the box was acquired on. */
    this.stateOutside = new Uint8Array(capacity);
    // Layers.
    this.layerIds = [];
    this.layerWeight = new Float64Array(16);
    /** The quota the layer kept from earlier solves, or NaN for none. */
    this.layerPrevQuota = new Float64Array(16);
  }

  /** Grow the row columns to hold `count` rows, keeping what they hold. */
  ensureRows(count) {
    if (this.x.length >= count) return;
    const cap = capacityFor(this.x.length, count, 256);
    this.x = growF64(this.x, cap);
    this.y = growF64(this.y, cap);
    this.halfW = growF64(this.halfW, cap);
    this.halfH = growF64(this.halfH, cap);
    this.wx = growF64(this.wx, cap);
    this.wy = growF64(this.wy, cap);
    this.wz = growF64(this.wz, cap);
    this.keyholeAlpha = growF32(this.keyholeAlpha, cap);
    this.band = growU8(this.band, cap);
    this.priority = growI16(this.priority, cap);
    this.hash = growU32(this.hash, cap);
    this.layer = growI16(this.layer, cap);
    this.flags = growU8(this.flags, cap);
    this.labelCellX = growI32(this.labelCellX, cap);
    this.labelCellY = growI32(this.labelCellY, cap);
    this.state = growU8(this.state, cap);
    this.stateCooldownUntil = growF64(this.stateCooldownUntil, cap);
    this.stateSelectedAt = growF64(this.stateSelectedAt, cap);
    this.stateOutside = growU8(this.stateOutside, cap);
  }

  /** Grow the layer columns to hold `count` layers. */
  ensureLayers(count) {
    if (this.layerWeight.length >= count) return;
    const cap = capacityFor(this.layerWeight.length, count, 16);
    this.layerWeight = growF64(this.layerWeight, cap);
    this.layerPrevQuota = growF64(this.layerPrevQuota, cap);
  }
}

/**
 * What a solve writes: the selected rows in the order it took them, the
 * release ops in the order it made them, the label cohort in the order the
 * labels are to be built, the per-layer demand and quota writes, and the
 * numbers the main thread keeps to the next solve.
 */
export class DetectionSolveOutput {
  constructor(capacity = 256) {
    this.selectedCount = 0;
    /** Selected rows, in the order they were taken. */
    this.selected = new Int32Array(capacity);
    /** `BOX_*` bits of each selected row. */
    this.selectedBits = new Uint8Array(capacity);
    /** Per row: the side of the keyhole (1 outside) its box is charged to. */
    this.outside = new Uint8Array(capacity);
    this.releaseCount = 0;
    /** `OP_RELEASE` or `OP_KEEP`. */
    this.releaseOp = new Uint8Array(capacity);
    this.releaseRow = new Int32Array(capacity);
    /** Index into `RELEASE_REASONS` (an `OP_RELEASE`'s). */
    this.releaseReason = new Uint8Array(capacity);
    /** The cohort: incumbents first, then each label cell's winner. */
    this.cohortCount = 0;
    this.cohortIncumbentCount = 0;
    this.cohortRow = new Int32Array(capacity);
    this.cohortSpreadRank = new Int32Array(capacity);
    /** Per row: 1 where the solve wrote its label cell. */
    this.cellWritten = new Uint8Array(capacity);
    this.cellX = new Int32Array(capacity);
    this.cellY = new Int32Array(capacity);
    /** Per layer: candidates competing for a box, and the quota kept. */
    this.layerDemand = new Int32Array(16);
    /** Per layer: 1 where `layerQuota` is to be kept for the next solve. */
    this.layerQuotaSet = new Uint8Array(16);
    this.layerQuota = new Float64Array(16);
    this.effectiveBoxBudget = 0;
    this.effectiveLabelBudget = 0;
    this.ambientLabelBudget = 0;
    this.worldLevel = -1;
    this.nextCooldownRetryAt = Number.POSITIVE_INFINITY;
    this.newBoxesAdmitted = 0;
    /** New labels the arbiter may admit (may be infinite). */
    this.maxNewLabels = Number.POSITIVE_INFINITY;
    this.totalLabelEligibleDemand = 0;
    this.labelCellSize = 24;
    /** 1 when the cohort ranks spread radially from the keyhole's centre. */
    this.radialSpread = 0;
  }

  ensureRows(count) {
    if (this.outside.length >= count) return;
    const cap = capacityFor(this.outside.length, count, 256);
    this.outside = growU8(this.outside, cap);
    this.cellWritten = growU8(this.cellWritten, cap);
    this.cellX = growI32(this.cellX, cap);
    this.cellY = growI32(this.cellY, cap);
    this.selected = growI32(this.selected, cap);
    this.selectedBits = growU8(this.selectedBits, cap);
    this.cohortRow = growI32(this.cohortRow, cap);
    this.cohortSpreadRank = growI32(this.cohortSpreadRank, cap);
  }

  ensureReleases(count) {
    if (this.releaseRow.length >= count) return;
    const cap = capacityFor(this.releaseRow.length, count, 256);
    this.releaseOp = growU8(this.releaseOp, cap);
    this.releaseRow = growI32(this.releaseRow, cap);
    this.releaseReason = growU8(this.releaseReason, cap);
  }

  ensureLayers(count) {
    if (this.layerDemand.length >= count) return;
    const cap = capacityFor(this.layerDemand.length, count, 16);
    this.layerDemand = growI32(this.layerDemand, cap);
    this.layerQuotaSet = growU8(this.layerQuotaSet, cap);
    this.layerQuota = growF64(this.layerQuota, cap);
  }
}

/**
 * Pack a box state into row `idx`: present and selected bits, cooldown,
 * when it was selected and the side it was acquired on. `state` is the main
 * thread's box state (`selected`, `cooldownUntil`, `selectedAt`, `outside`)
 * or null for a contact with no box.
 * @param {DetectionSolveInput} input
 * @param {number} idx
 * @param {object|null} state
 */
export function packBoxState(input, idx, state) {
  if (!state) {
    input.state[idx] = 0;
    return;
  }
  input.state[idx] = state.selected
    ? STATE_PRESENT | STATE_SELECTED
    : STATE_PRESENT;
  input.stateCooldownUntil[idx] = state.cooldownUntil;
  input.stateSelectedAt[idx] = state.selectedAt;
  input.stateOutside[idx] = state.outside;
}

// ---------------------------------------------------------------------------
// The solve's own scratch, kept between solves
// ---------------------------------------------------------------------------

/** The solve in progress: its input and output, read by the helpers. */
let _in = null;
let _out = null;
/** Per row: ring of distance from the keyhole on approach (0 otherwise). */
let _ring = new Int32Array(256);
let _rankStamp = new Int32Array(256);
let _nextInLayer = new Int32Array(256);
let _incumbentFlags = new Uint8Array(256);
let _rankListStamp = 0;
let _incumbents = new Int32Array(256);
let _overQuota = new Int32Array(256);
let _layerHead = new Int32Array(16);
let _layerTargets = new Int32Array(16);
let _layerAccepted = new Int32Array(16);
let _layerCursors = new Int32Array(16);
let _layerWeights = new Float64Array(16);
let _layerExhausted = new Uint8Array(16);
const _worldTables = [];
const _rankLists = [];
const _demandByLayer = new Map();
const _weightsByLayer = new Map();
const _quotas = new Map();
const _quotaWeighted = [];
const _quotaPriority = [];
const _quotaRemainders = [];
const _layerIdScratch = [];
let _layerIdCount = 0;

/** `Map.forEach` callback: delete a layer this solve's input does not have. */
function _dropInactiveLayer(_value, layerId, map) {
  const ids = _in.layerIds;
  for (let l = 0, n = _in.layerCount; l < n; l++)
    if (ids[l] === layerId) return;
  map.delete(layerId);
}
let _clrCellGen = new Int32Array(1024);
let _clrCellHead = new Int32Array(1024);
let _clrStamp = 0;
let _clrMinX = new Float64Array(512);
let _clrMaxX = new Float64Array(512);
let _clrMinY = new Float64Array(512);
let _clrMaxY = new Float64Array(512);
let _clrCount = 0;
let _clrNodeBox = new Int32Array(2048);
let _clrNodeNext = new Int32Array(2048);
let _clrNodeCount = 0;
let _clrCols = 1;
let _clrRows = 1;
let _labelCellGen = new Int32Array(2048);
let _labelCellWinner = new Int32Array(2048);
let _labelCellUsed = new Int32Array(2048);
let _labelCellStamp = 0;
const _sortStackL = new Int32Array(64);
const _sortStackR = new Int32Array(64);
const _xyz = new Float64Array(3);
/** `outsideKeyholeBoxCap`'s argument, kept. */
const _capArgs = {
  outsideOpacity: 0,
  viewRegime: '',
  boxBudget: 0,
  sensorTube: false,
};
// The box passes' running counts.
let _selectedCount = 0;
let _acceptedOutside = 0;
let _newAdmitted = 0;
let _activeLayerCount = 0;
let _boxCapacity = 0;
let _outsideCap = 0;
/**
 * The solve's doubles kept between its helpers: a double written to a
 * module variable or returned from a call that is not inlined is boxed.
 * The bracket clearance pad (`NUM_ENTER_PAD`).
 */
const _nums = new Float64Array(1);
const NUM_ENTER_PAD = 0;
/** `worldLevelForResolutionAt`'s metres per pixel, spacing and last level. */
const _levelArgs = new Float64Array(3);

function _ensureScratch(rows, layers) {
  if (_ring.length < rows) {
    const cap = capacityFor(_ring.length, rows, 256);
    _ring = new Int32Array(cap);
    _rankStamp = new Int32Array(cap);
    _nextInLayer = new Int32Array(cap);
    _incumbentFlags = new Uint8Array(cap);
    _incumbents = new Int32Array(cap);
    _overQuota = new Int32Array(cap);
    _rankListStamp = 0;
  }
  if (_layerHead.length < layers) {
    const cap = capacityFor(_layerHead.length, layers, 16);
    _layerHead = new Int32Array(cap);
    _layerTargets = new Int32Array(cap);
    _layerAccepted = new Int32Array(cap);
    _layerCursors = new Int32Array(cap);
    _layerWeights = new Float64Array(cap);
    _layerExhausted = new Uint8Array(cap);
  }
}

/**
 * A label's rank in the radial spread: its ring of `cellSize` from the
 * keyhole's centre, then its sixteenth of a turn in bit-reversed order.
 */
export function spreadRankAt(x, y, cellSize, centerX, centerY) {
  const dx = x - centerX;
  const dy = y - centerY;
  const dist = Math.sqrt(dx * dx + dy * dy);
  const ring = Math.floor(dist / Math.max(1, cellSize));
  let angle = Math.atan2(dy, dx);
  if (angle < 0) angle += Math.PI * 2;
  const sector16 = Math.floor((angle / (Math.PI * 2)) * 16) & 15;
  return (ring << 4) | BITREV4[sector16];
}

/** Challenger order: priority, band, ring on approach, hash, row. */
function _compareChallengers(a, b) {
  const priority = _in.priority;
  const prioDelta = priority[b] - priority[a];
  if (prioDelta !== 0) return prioDelta;
  const band = _in.band;
  const bandDelta = band[b] - band[a];
  if (bandDelta !== 0) return bandDelta;
  const ringDelta = _ring[a] - _ring[b];
  if (ringDelta) return ringDelta;
  const hashA = _in.hash[a];
  const hashB = _in.hash[b];
  if (hashA !== hashB) return hashA < hashB ? -1 : 1;
  return a - b;
}

/** Incumbent order: live label, then pinned, priority, band, hash, row. */
function _compareIncumbents(a, b) {
  const fDelta = _incumbentFlags[b] - _incumbentFlags[a];
  if (fDelta !== 0) return fDelta;
  const priority = _in.priority;
  const pDelta = priority[b] - priority[a];
  if (pDelta !== 0) return pDelta;
  const band = _in.band;
  const bDelta = band[b] - band[a];
  if (bDelta !== 0) return bDelta;
  const ha = _in.hash[a];
  const hb = _in.hash[b];
  if (ha !== hb) return ha < hb ? -1 : 1;
  return a - b;
}

/** In-place quicksort of `count` rows of `arr` by `compare`, no allocation. */
function _sortRows(arr, count, compare) {
  if (count <= 1) return;
  let sp = 0;
  _sortStackL[sp] = 0;
  _sortStackR[sp] = count - 1;
  sp++;
  while (sp > 0) {
    sp--;
    const lo = _sortStackL[sp];
    const hi = _sortStackR[sp];
    if (hi - lo <= 16) {
      for (let i = lo + 1; i <= hi; i++) {
        const idx = arr[i];
        let j = i - 1;
        while (j >= lo && compare(arr[j], idx) > 0) {
          arr[j + 1] = arr[j];
          j--;
        }
        arr[j + 1] = idx;
      }
      continue;
    }
    const mid = (lo + hi) >> 1;
    const pivotIdx = arr[mid];
    let i = lo;
    let j = hi;
    while (i <= j) {
      while (compare(arr[i], pivotIdx) < 0) i++;
      while (compare(arr[j], pivotIdx) > 0) j--;
      if (i <= j) {
        const tmp = arr[i];
        arr[i] = arr[j];
        arr[j] = tmp;
        i++;
        j--;
      }
    }
    if (lo < j) {
      _sortStackL[sp] = lo;
      _sortStackR[sp] = j;
      sp++;
    }
    if (i < hi) {
      _sortStackL[sp] = i;
      _sortStackR[sp] = hi;
      sp++;
    }
  }
}

function _resetClearance(width, height) {
  _clrCols = Math.max(1, Math.ceil(width / BOX_CLR_CELL_PX));
  _clrRows = Math.max(1, Math.ceil(height / BOX_CLR_CELL_PX));
  const cells = _clrCols * _clrRows;
  if (_clrCellGen.length < cells) {
    const cap = capacityFor(_clrCellGen.length, cells, 1024);
    _clrCellGen = new Int32Array(cap);
    _clrCellHead = new Int32Array(cap);
    _clrStamp = 0;
  }
  _clrStamp++;
  if (_clrStamp >= 0x7ffffff0) {
    _clrCellGen.fill(0);
    _clrStamp = 1;
  }
  _clrCount = 0;
  _clrNodeCount = 0;
}

/** Whether row `idx`'s box, grown by `pad`, overlaps no box taken yet. */
function _isClear(idx, pad) {
  const sx = _in.x[idx];
  const sy = _in.y[idx];
  const hw = _in.halfW[idx];
  const hh = _in.halfH[idx];
  const minX = sx - hw - pad;
  const maxX = sx + hw + pad;
  const minY = sy - hh - pad;
  const maxY = sy + hh + pad;
  const cols = _clrCols;
  const rows = _clrRows;
  let c0 = Math.floor(minX / BOX_CLR_CELL_PX);
  let c1 = Math.floor(maxX / BOX_CLR_CELL_PX);
  let r0 = Math.floor(minY / BOX_CLR_CELL_PX);
  let r1 = Math.floor(maxY / BOX_CLR_CELL_PX);
  if (c0 < 0) c0 = 0;
  else if (c0 >= cols) c0 = cols - 1;
  if (c1 < 0) c1 = 0;
  else if (c1 >= cols) c1 = cols - 1;
  if (r0 < 0) r0 = 0;
  else if (r0 >= rows) r0 = rows - 1;
  if (r1 < 0) r1 = 0;
  else if (r1 >= rows) r1 = rows - 1;
  const stamp = _clrStamp;
  for (let r = r0; r <= r1; r++) {
    const rowBase = r * cols;
    for (let c = c0; c <= c1; c++) {
      const cell = rowBase + c;
      if (_clrCellGen[cell] !== stamp) continue;
      for (
        let node = _clrCellHead[cell];
        node >= 0;
        node = _clrNodeNext[node]
      ) {
        const b = _clrNodeBox[node];
        if (
          minX < _clrMaxX[b] &&
          maxX > _clrMinX[b] &&
          minY < _clrMaxY[b] &&
          maxY > _clrMinY[b]
        ) {
          return false;
        }
      }
    }
  }
  return true;
}

function _addClearance(idx) {
  const b = _clrCount++;
  if (_clrMinX.length < _clrCount) {
    const cap = _clrMinX.length * 2;
    _clrMinX = growF64(_clrMinX, cap);
    _clrMaxX = growF64(_clrMaxX, cap);
    _clrMinY = growF64(_clrMinY, cap);
    _clrMaxY = growF64(_clrMaxY, cap);
  }
  const sx = _in.x[idx];
  const sy = _in.y[idx];
  const hw = _in.halfW[idx];
  const hh = _in.halfH[idx];
  const minX = sx - hw;
  const maxX = sx + hw;
  const minY = sy - hh;
  const maxY = sy + hh;
  _clrMinX[b] = minX;
  _clrMaxX[b] = maxX;
  _clrMinY[b] = minY;
  _clrMaxY[b] = maxY;
  const cols = _clrCols;
  const rows = _clrRows;
  let c0 = Math.floor(minX / BOX_CLR_CELL_PX);
  let c1 = Math.floor(maxX / BOX_CLR_CELL_PX);
  let r0 = Math.floor(minY / BOX_CLR_CELL_PX);
  let r1 = Math.floor(maxY / BOX_CLR_CELL_PX);
  if (c0 < 0) c0 = 0;
  else if (c0 >= cols) c0 = cols - 1;
  if (c1 < 0) c1 = 0;
  else if (c1 >= cols) c1 = cols - 1;
  if (r0 < 0) r0 = 0;
  else if (r0 >= rows) r0 = rows - 1;
  if (r1 < 0) r1 = 0;
  else if (r1 >= rows) r1 = rows - 1;
  const stamp = _clrStamp;
  for (let r = r0; r <= r1; r++) {
    const rowBase = r * cols;
    for (let c = c0; c <= c1; c++) {
      const cell = rowBase + c;
      const node = _clrNodeCount++;
      if (_clrNodeBox.length < _clrNodeCount) {
        const cap = _clrNodeBox.length * 2;
        _clrNodeBox = growI32(_clrNodeBox, cap);
        _clrNodeNext = growI32(_clrNodeNext, cap);
      }
      _clrNodeBox[node] = b;
      if (_clrCellGen[cell] !== stamp) {
        _clrCellGen[cell] = stamp;
        _clrNodeNext[node] = -1;
      } else {
        _clrNodeNext[node] = _clrCellHead[cell];
      }
      _clrCellHead[cell] = node;
    }
  }
}

function _worldTable(l) {
  let table = _worldTables[l];
  if (!table) {
    table = new WorldCellTable(256);
    _worldTables[l] = table;
  } else {
    table.reset();
  }
  return table;
}

function _rankList(l) {
  let list = _rankLists[l];
  if (!list) {
    list = { indices: new Int32Array(256), count: 0 };
    _rankLists[l] = list;
  } else {
    list.count = 0;
  }
  return list;
}

function _pushRank(list, idx) {
  if (list.count >= list.indices.length)
    list.indices = growI32(list.indices, list.indices.length * 2);
  list.indices[list.count++] = idx;
}

function _release(idx, reason) {
  const out = _out;
  const n = out.releaseCount++;
  out.ensureReleases(out.releaseCount);
  out.releaseOp[n] = OP_RELEASE;
  out.releaseRow[n] = idx;
  out.releaseReason[n] = reason;
}

/** Let row `idx`'s label go for `reason`, if the arbiter holds it selected. */
function _releaseBox(idx, reason) {
  if (_in.flags[idx] & ROW_SELECTED_LABEL) _release(idx, reason);
}

function _accept(idx, isNew) {
  const out = _out;
  if (!isNew) {
    // A kept incumbent's release from earlier in this solve is cleared.
    const n = out.releaseCount++;
    out.ensureReleases(out.releaseCount);
    out.releaseOp[n] = OP_KEEP;
    out.releaseRow[n] = idx;
    out.releaseReason[n] = 0;
  }
  _addClearance(idx);
  out.selected[_selectedCount] = idx;
  out.selectedBits[_selectedCount] = isNew ? BOX_NEW : 0;
  _selectedCount++;
  _layerAccepted[_in.layer[idx]]++;
  if (out.outside[idx] === 1) _acceptedOutside++;
  if (isNew) _newAdmitted++;
}

function _pickNextLayer(spillover, alertsOnly) {
  let bestL = -1;
  let bestAlertPrio = -1;
  let bestFrac = Number.NEGATIVE_INFINITY;
  let bestWeight = Number.NEGATIVE_INFINITY;
  const layerIds = _in.layerIds;
  for (let l = 0; l < _activeLayerCount; l++) {
    if (_layerExhausted[l]) continue;
    const list = _rankLists[l];
    const cursor = _layerCursors[l];
    if (cursor >= list.count) {
      _layerExhausted[l] = 1;
      continue;
    }
    const headPrio = _in.priority[list.indices[cursor]];
    if (alertsOnly && headPrio < ALERT_BOX_PRIORITY) continue;
    const target = _layerTargets[l];
    const accepted = _layerAccepted[l];
    if (!spillover) {
      if (alertsOnly) {
        if (target > 0 ? accepted >= target : accepted >= 1) continue;
      } else if (target <= 0 || accepted >= target) {
        continue;
      }
    }
    const frac = (target - accepted) / (target > 0 ? target : 1);
    const weight = _layerWeights[l];
    if (alertsOnly) {
      if (
        bestL < 0 ||
        headPrio > bestAlertPrio ||
        (headPrio === bestAlertPrio &&
          (frac > bestFrac ||
            (frac === bestFrac &&
              (weight > bestWeight ||
                (weight === bestWeight && layerIds[l] < layerIds[bestL])))))
      ) {
        bestL = l;
        bestAlertPrio = headPrio;
        bestFrac = frac;
        bestWeight = weight;
      }
    } else if (
      bestL < 0 ||
      frac > bestFrac ||
      (frac === bestFrac &&
        (weight > bestWeight ||
          (weight === bestWeight && layerIds[l] < layerIds[bestL])))
    ) {
      bestL = l;
      bestFrac = frac;
      bestWeight = weight;
    }
  }
  return bestL;
}

function _runNewBoxPhase(spillover, alertsOnly) {
  if (!(_boxCapacity > 0 && _activeLayerCount > 0)) return;
  while (_selectedCount < _boxCapacity) {
    const l = _pickNextLayer(spillover, alertsOnly);
    if (l < 0) break;
    const list = _rankLists[l];
    let placed = false;
    while (_layerCursors[l] < list.count) {
      const idx = list.indices[_layerCursors[l]];
      if (alertsOnly && _in.priority[idx] < ALERT_BOX_PRIORITY) break;
      _layerCursors[l]++;
      const outside = _out.outside[idx] === 1;
      if (outside && _acceptedOutside >= _outsideCap) continue;
      if (!_isClear(idx, _nums[NUM_ENTER_PAD])) continue;
      _accept(idx, true);
      placed = true;
      break;
    }
    if (!placed && _layerCursors[l] >= list.count) {
      _layerExhausted[l] = 1;
    }
  }
}

/**
 * Solve one frame's boxes and label cohort: `input` read, `output` written.
 * @param {DetectionSolveInput} input
 * @param {DetectionSolveOutput} output
 * @returns {DetectionSolveOutput}
 */
export function solveDetection(input, output) {
  _in = input;
  _out = output;
  try {
    _solve(input, output);
  } finally {
    _in = null;
    _out = null;
  }
  return output;
}

function _solve(input, output) {
  const p = input.params;
  const n = input.rowCount;
  const layerCount = input.layerCount;
  const width = p[P_WIDTH];
  const height = p[P_HEIGHT];
  const now = p[P_NOW];
  const motion = p[P_MOTION];
  const rest = motion === MOTION_REST;
  const zooming = p[P_ZOOMING] === 1;
  const orbital = p[P_ORBITAL] === 1;
  const teleported = p[P_TELEPORTED] === 1;
  const allGlyphs = p[P_ALL_GLYPHS] === 1;
  const outsideOpacity = p[P_OUTSIDE_OPACITY];
  const keyholeX = p[P_KEYHOLE_X];
  const keyholeY = p[P_KEYHOLE_Y];
  const keyholeRadius = p[P_KEYHOLE_RADIUS];
  const labelOutsideFloor = p[P_LABEL_OUTSIDE_FLOOR];
  output.ensureRows(n);
  output.ensureLayers(layerCount);
  _ensureScratch(n, layerCount);
  output.selectedCount = 0;
  output.releaseCount = 0;
  output.cohortCount = 0;
  output.cohortIncumbentCount = 0;
  output.nextCooldownRetryAt = Number.POSITIVE_INFINITY;
  output.totalLabelEligibleDemand = 0;

  // Motion shrink clamp (<= 12% per solve while MOVING); REST applies target in full.
  const collectiveBoxBudget = p[P_BOX_BUDGET];
  const lastBoxBudget = p[P_LAST_BOX_BUDGET];
  const effectiveBoxBudget =
    motion === MOTION_MOVING && lastBoxBudget > 0
      ? collectiveBoxBudget < lastBoxBudget
        ? Math.max(
            collectiveBoxBudget,
            Math.floor(lastBoxBudget * MOTION_SHRINK_FACTOR),
          )
        : collectiveBoxBudget
      : collectiveBoxBudget;
  const budgetDropped = effectiveBoxBudget < lastBoxBudget;
  output.effectiveBoxBudget = effectiveBoxBudget;

  // The area labels may take: the keyhole disc inside the viewport when
  // nothing shows outside it, written out here as a returned double is boxed.
  let aEff = width * height;
  if (
    labelOutsideFloor < 0.2 &&
    outsideOpacity < 1 / (2 * BRACKET_ALPHA_STEPS)
  ) {
    if (!(keyholeRadius > 0)) {
      aEff = Math.max(1, width * height);
    } else {
      let area = Math.PI * keyholeRadius * keyholeRadius;
      const halfHeight = height * 0.5;
      const halfWidth = width * 0.5;
      if (keyholeRadius > halfHeight) {
        const theta = 2 * Math.acos(halfHeight / keyholeRadius);
        area -= keyholeRadius * keyholeRadius * (theta - Math.sin(theta));
      }
      if (keyholeRadius > halfWidth) {
        const theta = 2 * Math.acos(halfWidth / keyholeRadius);
        area -= keyholeRadius * keyholeRadius * (theta - Math.sin(theta));
      }
      aEff = Math.max(1, Math.min(width * height, area));
    }
  }
  const boxCellSize = Math.max(
    28,
    Math.min(220, Math.sqrt(aEff / Math.max(1, effectiveBoxBudget))),
  );
  // Break ties between new contacts from the center out on approach.
  // Ignore height jitter smaller than one viewport pixel between solves.
  const zoomingIn =
    (!orbital || zooming) &&
    p[P_LAST_SOLVE_ALTITUDE] > p[P_ALTITUDE] * (1 + 1 / height);
  _levelArgs[0] = p[P_METERS_PER_PX];
  _levelArgs[1] = boxCellSize;
  _levelArgs[2] = p[P_WORLD_LEVEL];
  const worldLevel = worldLevelForResolutionAt(_levelArgs);
  output.worldLevel = worldLevel;

  // 1. Each row: its side of the keyhole, its ring, and an incumbent, a
  // challenger offered to its layer's world cell, or one held in cooldown.
  for (let l = 0; l < layerCount; l++) {
    _worldTable(l);
    _rankList(l);
    _layerHead[l] = -1;
    output.layerDemand[l] = 0;
  }
  const radiusSq = keyholeRadius * keyholeRadius;
  const flags = input.flags;
  const state = input.state;
  const outsideCol = output.outside;
  let incumbentCount = 0;
  let earliestInsideCooldown = Number.POSITIVE_INFINITY;
  let earliestOutsideCooldown = Number.POSITIVE_INFINITY;
  for (let idx = 0; idx < n; idx++) {
    output.cellWritten[idx] = 0;
    if (flags[idx] & ROW_OUT_OF_ADMISSION) continue;
    const l = input.layer[idx];
    output.layerDemand[l]++;
    const dxK = input.x[idx] - keyholeX;
    const dyK = input.y[idx] - keyholeY;
    const isOutside =
      outsideOpacity < 0.99 && dxK * dxK + dyK * dyK > radiusSq ? 1 : 0;
    const st = state[idx];
    const selected = (st & STATE_SELECTED) !== 0;
    // Charge a retained label to the side where it acquired its box. A pan
    // across the rim cannot evict it by exhausting the outside allowance.
    outsideCol[idx] =
      flags[idx] & ROW_HOLDS_LABEL && selected && !budgetDropped
        ? input.stateOutside[idx]
        : isOutside;
    _ring[idx] = zoomingIn
      ? Math.floor(Math.sqrt(dxK * dxK + dyK * dyK) / boxCellSize)
      : 0;
    _nextInLayer[idx] = _layerHead[l];
    _layerHead[l] = idx;
    if (selected) {
      _incumbents[incumbentCount++] = idx;
    } else if (!(st & STATE_PRESENT) || input.stateCooldownUntil[idx] <= now) {
      _xyz[0] = input.wx[idx];
      _xyz[1] = input.wy[idx];
      _xyz[2] = input.wz[idx];
      _worldTables[l].offer(
        worldCellKeyAt(_xyz, worldLevel),
        idx,
        _compareChallengers,
      );
    } else {
      // Visible eligible contact temporarily held in box cooldown.
      const cooldownUntil = input.stateCooldownUntil[idx];
      if (isOutside === 0) {
        if (cooldownUntil < earliestInsideCooldown) {
          earliestInsideCooldown = cooldownUntil;
        }
      } else if (cooldownUntil < earliestOutsideCooldown) {
        earliestOutsideCooldown = cooldownUntil;
      }
    }
  }

  const collectiveLabelBudget = p[P_LABEL_BUDGET];
  const ambientLabelBudget = Math.max(
    0,
    collectiveLabelBudget - Math.min(collectiveLabelBudget, p[P_PROTECTED]),
  );
  const lastLabelBudget = p[P_LAST_LABEL_BUDGET];
  const effectiveLabelBudget =
    motion === MOTION_MOVING && lastLabelBudget > 0
      ? ambientLabelBudget < lastLabelBudget
        ? Math.max(
            ambientLabelBudget,
            Math.floor(lastLabelBudget * MOTION_SHRINK_FACTOR),
          )
        : ambientLabelBudget
      : ambientLabelBudget;
  output.ambientLabelBudget = ambientLabelBudget;
  output.effectiveLabelBudget = effectiveLabelBudget;

  // 2. World-space hierarchical selection + physical bracket-rect clearance
  // (zero screen-grid seams on pan/twirl, monotonic zoom reveal, quota dead-band).
  _activeLayerCount = layerCount;
  // The layer maps are kept between solves: a layer no longer active is
  // deleted and the rest updated in place, as clearing a map allocates its
  // table again.
  _demandByLayer.forEach(_dropInactiveLayer);
  _weightsByLayer.forEach(_dropInactiveLayer);
  for (let l = layerCount; l < _layerIdCount; l++)
    _layerIdScratch[l] = undefined;
  _layerIdCount = layerCount;
  for (let l = 0; l < layerCount; l++) {
    const layerId = input.layerIds[l];
    _layerIdScratch[l] = layerId;
    _weightsByLayer.set(layerId, input.layerWeight[l]);
  }
  for (let l = 0; l < layerCount; l++) {
    _demandByLayer.set(input.layerIds[l], output.layerDemand[l]);
  }
  const boxCapacity = Math.min(effectiveBoxBudget, n);
  _boxCapacity = boxCapacity;
  allocateLayerQuotasInto(
    _demandByLayer,
    boxCapacity,
    p[P_ALLOCATION] === 1 ? ALLOCATION_ELASTIC : ALLOCATION_WEIGHTED,
    _weightsByLayer,
    _layerIdScratch,
    layerCount,
    _quotas,
    _quotaWeighted,
    _quotaPriority,
    _quotaRemainders,
  );
  const rStamp = ++_rankListStamp;
  for (let l = 0; l < layerCount; l++) {
    const layerId = input.layerIds[l];
    const rawQuota = _quotas.get(layerId) || 0;
    const prev = input.layerPrevQuota[l];
    const hasPrev = !Number.isNaN(prev);
    // Quota dead band: small fluctuations (<= max(2, 12%)) never churn settled boxes.
    const deadBand = hasPrev ? Math.max(2, Math.round(prev * 0.12)) : 0;
    const retainedTarget =
      hasPrev && rawQuota < prev && prev - rawQuota <= deadBand
        ? prev
        : rawQuota;
    _layerTargets[l] = rawQuota;
    _layerAccepted[l] = 0;
    _layerCursors[l] = 0;
    _layerWeights[l] = input.layerWeight[l] || 1;
    output.layerQuotaSet[l] = 0;
    output.layerQuota[l] = prev;
    if (!hasPrev || Math.abs(rawQuota - prev) > deadBand || rest) {
      output.layerQuotaSet[l] = 1;
      output.layerQuota[l] = retainedTarget;
    }
    const table = _worldTables[l];
    const list = _rankLists[l];
    const usedSlots = table.usedSlots;
    for (let u = 0; u < table.usedCount; u++) {
      const slot = usedSlots[u];
      const b = table.bestAt(slot);
      if (_rankStamp[b] !== rStamp) {
        _rankStamp[b] = rStamp;
        _pushRank(list, b);
      }
      const sec = table.secondAt(slot);
      if (sec >= 0 && _rankStamp[sec] !== rStamp) {
        _rankStamp[sec] = rStamp;
        _pushRank(list, sec);
      }
    }
    // Sub-cell cluster fallback via O(layerCount) per-layer linked list (never O(L * N)):
    // if many contacts collapse into <= 4 world cells (tight airport or synthetic
    // test patch), expose bounded overflow challengers so physical clearance decides.
    const wantMore = Math.min(
      Math.max(rawQuota * 2, 32),
      output.layerDemand[l],
    );
    if (list.count < wantMore && table.usedCount <= 4) {
      const limit = wantMore * 2;
      for (let s = _layerHead[l]; s >= 0; s = _nextInLayer[s]) {
        if (_rankStamp[s] === rStamp) continue;
        const st = state[s];
        if (
          st & STATE_SELECTED ||
          (st & STATE_PRESENT && input.stateCooldownUntil[s] > now)
        )
          continue;
        _rankStamp[s] = rStamp;
        _pushRank(list, s);
        if (list.count >= limit) break;
      }
    }
    if (list.count > 1)
      _sortRows(list.indices, list.count, _compareChallengers);
    _layerExhausted[l] = list.count > 0 ? 0 : 1;
  }

  // Reserve the globe and continental overviews for the aperture. At Country
  // and closer scales the regular box budget and physical spacing apply across
  // the full wide viewport.
  const regime = p[P_VIEW_REGIME];
  _capArgs.outsideOpacity = outsideOpacity;
  _capArgs.viewRegime = regime >= 0 ? VIEW_BAND_IDS[regime] : '';
  _capArgs.boxBudget = effectiveBoxBudget;
  _capArgs.sensorTube = p[P_SENSOR_TUBE] === 1;
  const outsideBoxCap = outsideKeyholeBoxCap(_capArgs);
  _outsideCap = outsideBoxCap;
  // Physical bracket clearance with enter/exit hysteresis (no screen-grid seams!).
  _nums[NUM_ENTER_PAD] = Math.max(3, Math.min(18, boxCellSize * 0.22));
  const exitPad = 0;
  _resetClearance(width, height);
  const stopMult = STOP_ADMISSION_MULT[p[P_DENSITY]] ?? 1;
  const lastSolveAt = p[P_LAST_SOLVE_AT];
  const solveDtSec =
    lastSolveAt > 0
      ? Math.max(0.05, Math.min(1, (now - lastSolveAt) / 1000))
      : 0.25;
  // Calm motion & zoom admission policy:
  //  - Brackets stay live at every pan/zoom speed (zero VIS:0 blackouts).
  //  - Pure fast lateral whip-pans / globe twirls freeze new text callouts so
  //    incumbents never fight.
  //  - During continuous zooming, incumbents rapidly exit the viewport edges;
  //    allow calm open-space deficit refill whenever surviving incumbents drop
  //    below 65% of label budget so telescopic zoom never starves to 1 label.
  //  - Gentle slow drags (<180 px/s) allow calm open-space reveals without
  //    ever evicting incumbents.
  let survivingLabeledCount = 0;
  if (!rest && incumbentCount > 0) {
    for (let k = 0; k < incumbentCount; k++) {
      if (flags[_incumbents[k]] & ROW_SELECTED_LABEL) survivingLabeledCount++;
    }
  }
  const zoomDeficitFloor = Math.ceil(effectiveLabelBudget * 0.65);
  const zoomRefill =
    zooming && survivingLabeledCount < zoomDeficitFloor
      ? Math.max(
          2,
          Math.min(
            5,
            Math.ceil(
              (effectiveLabelBudget * 0.72 - survivingLabeledCount) * 0.45,
            ),
          ),
        )
      : 0;
  // Never-empty-sky guard for long continent-spanning fast twirls: stay
  // strictly frozen (`0`) while incumbents remain on screen; only trickle in
  // calm anchor labels if a rapid sweep carries almost all incumbents off-edge.
  const emptySkyFloor = Math.min(4, Math.floor(effectiveLabelBudget * 0.25));
  const fastTwirlRefill =
    !zooming &&
    survivingLabeledCount < emptySkyFloor &&
    effectiveLabelBudget >= 8
      ? Math.min(3, emptySkyFloor + 2 - survivingLabeledCount)
      : 0;
  output.maxNewLabels = zooming
    ? zoomRefill
    : motion === MOTION_FAST
      ? fastTwirlRefill
      : motion === MOTION_MOVING
        ? p[P_FLOW] >= MOTION_TWIRL_FREEZE_PX_S
          ? fastTwirlRefill
          : Math.max(1, Math.round(6 * stopMult * solveDtSec))
        : p[P_SETTLE_RAMP] === 1
          ? Math.max(4, Math.round(24 * stopMult * solveDtSec))
          : Number.POSITIVE_INFINITY;

  _selectedCount = 0;
  _acceptedOutside = 0;
  _newAdmitted = 0;
  let overQuotaCount = 0;

  if (incumbentCount > 1) {
    for (let i = 0; i < incumbentCount; i++) {
      const idx = _incumbents[i];
      const lbl = flags[idx] & ROW_RENDER_LABEL ? 2 : 0;
      const pin =
        state[idx] & STATE_PRESENT &&
        now - input.stateSelectedAt[idx] < BOX_MIN_LIFETIME_MS
          ? 1
          : 0;
      _incumbentFlags[idx] = lbl | pin;
    }
    _sortRows(_incumbents, incumbentCount, _compareIncumbents);
  }
  // Never evict incumbents mid-pan/zoom/tilt; converging brackets resolve
  // cleanly at REST using actual bracket overlap (0 px exit pad, never grid seams).
  const checkIncumbentSpacing = rest;

  // Box Pass 0A: retain alert/emergency incumbents (>= 130) FIRST.
  for (let k = 0; k < incumbentCount; k++) {
    const idx = _incumbents[k];
    if (input.priority[idx] < ALERT_BOX_PRIORITY) continue;
    const l = input.layer[idx];
    const outside = outsideCol[idx] === 1;
    if (outside && _acceptedOutside >= outsideBoxCap) {
      _releaseBox(idx, R_BUDGET);
      continue;
    }
    if (rest) {
      if (_selectedCount >= boxCapacity) {
        _releaseBox(idx, R_BUDGET);
        continue;
      }
      const alertFloor = _layerTargets[l] > 0 ? _layerTargets[l] : 1;
      if (_layerAccepted[l] >= alertFloor) {
        _overQuota[overQuotaCount++] = idx;
        _releaseBox(idx, R_LAYER_QUOTA);
        continue;
      }
    }
    if (checkIncumbentSpacing && !_isClear(idx, exitPad)) {
      _releaseBox(idx, R_COLLISION);
      continue;
    }
    _accept(idx, false);
  }

  // Box Pass 0B: admit newly arrived emergencies/alerts (>= 130).
  _runNewBoxPhase(false, true);

  // Test held labels against alert footprints before adding ordinary icons.
  // A Regional glyph already has its bracket. Two touching ordinary icons
  // can retain both labels when their actual plates have clear placements.
  if (allGlyphs) {
    let retained = 0;
    for (let k = 0; k < incumbentCount; k++) {
      const idx = _incumbents[k];
      if (input.priority[idx] >= ALERT_BOX_PRIORITY) continue;
      if (!_selectedCount || _isClear(idx, exitPad)) {
        _incumbents[retained++] = idx;
      } else {
        _releaseBox(idx, R_OUTRANKED);
      }
    }
    let ordinary = 0;
    for (let k = 0; k < retained; k++) {
      const idx = _incumbents[k];
      if (flags[idx] & ROW_SELECTED_LABEL) {
        _accept(idx, false);
      } else {
        _incumbents[ordinary++] = idx;
      }
    }
    incumbentCount = ordinary;
  }

  // Box Pass 1A: retain within-quota ordinary incumbents (respecting real
  // minimum-lifetime hold & quota dead-band!).
  for (let k = 0; k < incumbentCount; k++) {
    const idx = _incumbents[k];
    if (input.priority[idx] >= ALERT_BOX_PRIORITY) continue;
    const l = input.layer[idx];
    const outside = outsideCol[idx] === 1;
    if (outside && _acceptedOutside >= outsideBoxCap) {
      _releaseBox(idx, R_BUDGET);
      continue;
    }
    const pinned =
      state[idx] & STATE_PRESENT &&
      now - input.stateSelectedAt[idx] < BOX_MIN_LIFETIME_MS;
    const layerRetentionCap = output.layerQuotaSet[l]
      ? output.layerQuota[l]
      : Number.isNaN(input.layerPrevQuota[l])
        ? _layerTargets[l]
        : input.layerPrevQuota[l];
    if (rest) {
      if (_selectedCount >= boxCapacity && !pinned) {
        _releaseBox(idx, R_BUDGET);
        continue;
      }
      if (_layerAccepted[l] >= layerRetentionCap && !pinned) {
        _overQuota[overQuotaCount++] = idx;
        _releaseBox(idx, R_LAYER_QUOTA);
        continue;
      }
    }
    if (checkIncumbentSpacing && !_isClear(idx, exitPad)) {
      _releaseBox(idx, R_COLLISION);
      continue;
    }
    _accept(idx, false);
  }

  // Box Pass 2A: fill under-quota layers up to their entitlement first.
  _runNewBoxPhase(false, false);

  // Box Pass 1B: retain over-quota incumbents using leftover capacity before
  // spillover admits replacements.
  if (overQuotaCount > 0 && _selectedCount < boxCapacity) {
    for (let k = 0; k < overQuotaCount && _selectedCount < boxCapacity; k++) {
      const idx = _overQuota[k];
      const outside = outsideCol[idx] === 1;
      if (outside && _acceptedOutside >= outsideBoxCap) {
        _releaseBox(idx, R_BUDGET);
        continue;
      }
      if (checkIncumbentSpacing && !_isClear(idx, exitPad)) {
        _releaseBox(idx, R_COLLISION);
        continue;
      }
      _accept(idx, false);
    }
  }

  // Box Pass 2B: spillover remaining capacity across non-exhausted layers.
  _runNewBoxPhase(true, true);
  _runNewBoxPhase(true, false);

  // Only schedule a cooldown retry when box fill is meaningfully below
  // capacity (< 90%), preventing endless post-stop timer storms.
  if (_selectedCount < Math.floor(effectiveBoxBudget * 0.9)) {
    if (Number.isFinite(earliestInsideCooldown)) {
      output.nextCooldownRetryAt = earliestInsideCooldown;
    }
    if (
      _acceptedOutside < outsideBoxCap &&
      Number.isFinite(earliestOutsideCooldown) &&
      earliestOutsideCooldown < output.nextCooldownRetryAt
    ) {
      output.nextCooldownRetryAt = earliestOutsideCooldown;
    }
  }
  const selectedCount = _selectedCount;
  output.selectedCount = selectedCount;
  output.newBoxesAdmitted = _newAdmitted;

  // 3. The label cohort, strictly from the selected boxes: every incumbent
  // label in selection order, then the best challenger of each label cell.
  const useRadialSpread = teleported || p[P_LABELS_HELD] === 0 || zoomingIn;
  output.radialSpread = useRadialSpread ? 1 : 0;
  const labelCellSize =
    selectedCount <= 16
      ? 24
      : p[P_DENSITY] >= 100
        ? Math.max(
            24,
            0.8 * Math.sqrt(aEff / Math.max(1, effectiveLabelBudget)),
          )
        : Math.max(
            24,
            Math.min(
              64,
              0.72 * Math.sqrt(aEff / Math.max(1, effectiveLabelBudget)),
            ),
          );
  output.labelCellSize = labelCellSize;
  const invLabelCell = 1 / labelCellSize;
  const lblCols = Math.max(1, Math.ceil(width * invLabelCell));
  const lblRows = Math.max(1, Math.ceil(height * invLabelCell));
  const cellCount = lblCols * lblRows;
  if (_labelCellGen.length < cellCount) {
    const cap = capacityFor(_labelCellGen.length, cellCount, 2048);
    _labelCellGen = new Int32Array(cap);
    _labelCellWinner = new Int32Array(cap);
    _labelCellUsed = new Int32Array(cap);
  }
  const lblStamp = ++_labelCellStamp;
  let lblUsedCount = 0;
  let cohort = 0;
  let demand = 0;
  for (let k = 0; k < selectedCount; k++) {
    const idx = output.selected[k];
    const f = flags[idx];
    if (!(f & ROW_LABEL_ELIGIBLE)) continue;
    const isLabelIncumbent = (f & ROW_SELECTED_LABEL) !== 0;
    // New labels enter at a readable placement inside the aperture (or anywhere
    // across wide desktop maps at Country and below via the outside floor).
    const khAlpha = Math.max(input.keyholeAlpha[idx], labelOutsideFloor);
    if (khAlpha <= 0 && !isLabelIncumbent) continue;
    demand++;
    if (isLabelIncumbent) {
      output.cohortRow[cohort] = idx;
      output.cohortSpreadRank[cohort] = useRadialSpread
        ? spreadRankAt(
            input.x[idx],
            input.y[idx],
            labelCellSize,
            keyholeX,
            keyholeY,
          )
        : input.hash[idx] >>> 8;
      cohort++;
      continue;
    }
    const cellX = input.x[idx] * invLabelCell;
    const cellY = input.y[idx] * invLabelCell;
    let lcx = Math.max(0, Math.min(lblCols - 1, Math.floor(cellX)));
    let lcy = Math.max(0, Math.min(lblRows - 1, Math.floor(cellY)));
    if (orbital) {
      // A challenger may drift across a grid seam and back between solves.
      // Keep its previous cell through an eighth-cell band on either side.
      if (!teleported && f & ROW_CELL_HELD) {
        const x = input.labelCellX[idx],
          y = input.labelCellY[idx];
        if (x < lblCols && cellX >= x - 0.125 && cellX < x + 1.125) lcx = x;
        if (y < lblRows && cellY >= y - 0.125 && cellY < y + 1.125) lcy = y;
      }
      output.cellWritten[idx] = 1;
      output.cellX[idx] = lcx;
      output.cellY[idx] = lcy;
    }
    const lCellId = lcy * lblCols + lcx;
    if (_labelCellGen[lCellId] !== lblStamp) {
      _labelCellGen[lCellId] = lblStamp;
      _labelCellWinner[lCellId] = idx;
      _labelCellUsed[lblUsedCount++] = lCellId;
    } else if (_compareChallengers(idx, _labelCellWinner[lCellId]) < 0) {
      _labelCellWinner[lCellId] = idx;
    }
  }
  output.cohortIncumbentCount = cohort;
  for (let u = 0; u < lblUsedCount; u++) {
    const idx = _labelCellWinner[_labelCellUsed[u]];
    output.cohortRow[cohort] = idx;
    output.cohortSpreadRank[cohort] = useRadialSpread
      ? spreadRankAt(
          input.x[idx],
          input.y[idx],
          labelCellSize,
          keyholeX,
          keyholeY,
        )
      : input.hash[idx] >>> 8;
    cohort++;
  }
  output.cohortCount = cohort;
  output.totalLabelEligibleDemand = demand;
}
