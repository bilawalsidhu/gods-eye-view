import test from 'node:test';
import assert from 'node:assert/strict';
import {
  BOX_NEW,
  DetectionSolveInput,
  DetectionSolveOutput,
  MOTION_REST,
  OP_KEEP,
  OP_RELEASE,
  P_ALL_GLYPHS,
  P_ALLOCATION,
  P_ALTITUDE,
  P_BOX_BUDGET,
  P_DENSITY,
  P_HEIGHT,
  P_KEYHOLE_RADIUS,
  P_KEYHOLE_X,
  P_KEYHOLE_Y,
  P_LABEL_BUDGET,
  P_LABEL_OUTSIDE_FLOOR,
  P_LAST_SOLVE_ALTITUDE,
  P_METERS_PER_PX,
  P_MOTION,
  P_NOW,
  P_ORBITAL,
  P_OUTSIDE_OPACITY,
  P_VIEW_REGIME,
  P_WIDTH,
  P_WORLD_LEVEL,
  RELEASE_REASONS,
  ROW_CELL_HELD,
  ROW_LABEL_ELIGIBLE,
  ROW_OUT_OF_ADMISSION,
  ROW_SELECTED_LABEL,
  STATE_PRESENT,
  STATE_SELECTED,
  packBoxState,
  solveDetection,
} from './detectionSolve.js';
import { VIEW_BAND_IDS } from './viewBands.js';

const EARTH_M = 6_371_000;
const NOW = 100_000;

/**
 * An input of `count` contacts on a 10-column grid 80 px apart, each a
 * kilometre apart on the ground, in one layer, with budgets of `budget`.
 */
function scene(count, { budget = 8, priorities = [] } = {}) {
  const input = new DetectionSolveInput(4);
  input.ensureRows(count);
  input.ensureLayers(1);
  input.rowCount = count;
  input.layerCount = 1;
  input.layerIds[0] = 'flights';
  input.layerWeight[0] = 1;
  input.layerPrevQuota[0] = Number.NaN;
  for (let i = 0; i < count; i++) {
    input.x[i] = 100 + (i % 10) * 80;
    input.y[i] = 100 + Math.floor(i / 10) * 80;
    input.halfW[i] = 11;
    input.halfH[i] = 7;
    // A kilometre apart along the equator: each its own world cell.
    const lon = (i * 1000) / EARTH_M;
    input.wx[i] = EARTH_M * Math.cos(lon);
    input.wy[i] = EARTH_M * Math.sin(lon);
    input.wz[i] = 0;
    input.keyholeAlpha[i] = 1;
    input.band[i] = 8;
    input.priority[i] = priorities[i] ?? 25;
    input.hash[i] = 1000 + i;
    input.layer[i] = 0;
    input.flags[i] = ROW_LABEL_ELIGIBLE;
    packBoxState(input, i, null);
  }
  const p = input.params;
  p[P_WIDTH] = 1000;
  p[P_HEIGHT] = 800;
  p[P_KEYHOLE_X] = 500;
  p[P_KEYHOLE_Y] = 400;
  p[P_KEYHOLE_RADIUS] = 2000;
  p[P_OUTSIDE_OPACITY] = 1;
  p[P_LABEL_OUTSIDE_FLOOR] = 1;
  p[P_ALTITUDE] = 50_000;
  p[P_METERS_PER_PX] = 10;
  p[P_BOX_BUDGET] = budget;
  p[P_LABEL_BUDGET] = budget;
  p[P_NOW] = NOW;
  p[P_LAST_SOLVE_ALTITUDE] = Number.NaN;
  p[P_MOTION] = MOTION_REST;
  p[P_DENSITY] = 100;
  p[P_ALLOCATION] = 0;
  p[P_VIEW_REGIME] = VIEW_BAND_IDS.indexOf('regional');
  p[P_WORLD_LEVEL] = -1;
  p[P_ALL_GLYPHS] = 0;
  return input;
}

const selectedRows = (out) =>
  Array.from(out.selected.subarray(0, out.selectedCount));

const releases = (out) =>
  Array.from({ length: out.releaseCount }, (_, r) => ({
    op: out.releaseOp[r],
    row: out.releaseRow[r],
    reason:
      out.releaseOp[r] === OP_RELEASE
        ? RELEASE_REASONS[out.releaseReason[r]]
        : null,
  }));

/**
 * Write a solve's selection back as the main thread does: every selected
 * row's box selected now (a new one acquired at `now`), the rest kept.
 */
function commit(input, out, states, now = NOW) {
  for (let k = 0; k < out.selectedCount; k++) {
    const idx = out.selected[k];
    const state = (states[idx] ??= {
      selected: false,
      selectedAt: 0,
      cooldownUntil: 0,
      outside: 0,
    });
    if (!state.selected) {
      state.selected = true;
      state.selectedAt = now;
      state.cooldownUntil = 0;
    }
    state.outside = out.outside[idx];
  }
  for (let i = 0; i < input.rowCount; i++) packBoxState(input, i, states[i]);
}

test('growing the columns keeps every packed row', () => {
  const input = scene(3);
  const before = [0, 1, 2].map((i) => [
    input.x[i],
    input.wx[i],
    input.hash[i],
    input.flags[i],
  ]);
  input.ensureRows(5000);
  assert.ok(input.x.length >= 5000);
  assert.ok(input.stateCooldownUntil.length >= 5000);
  assert.deepEqual(
    [0, 1, 2].map((i) => [
      input.x[i],
      input.wx[i],
      input.hash[i],
      input.flags[i],
    ]),
    before,
  );
  input.ensureLayers(40);
  assert.equal(input.layerWeight[0], 1);
  assert.ok(Number.isNaN(input.layerPrevQuota[0]));
});

test('a box state packs into its row and reads back the same', () => {
  const input = scene(3);
  packBoxState(input, 0, null);
  packBoxState(input, 1, {
    selected: true,
    selectedAt: 1234.5,
    cooldownUntil: 0,
    outside: 1,
  });
  packBoxState(input, 2, {
    selected: false,
    selectedAt: 10,
    cooldownUntil: 98_765.25,
    outside: 0,
  });
  assert.equal(input.state[0], 0);
  assert.equal(input.state[1], STATE_PRESENT | STATE_SELECTED);
  assert.equal(input.stateSelectedAt[1], 1234.5);
  assert.equal(input.stateOutside[1], 1);
  assert.equal(input.state[2], STATE_PRESENT);
  assert.equal(input.stateCooldownUntil[2], 98_765.25);
});

test('with no boxes held, the budget is filled by new boxes in priority order', () => {
  const input = scene(20, { budget: 5, priorities: { 7: 60, 13: 40 } });
  const out = solveDetection(input, new DetectionSolveOutput(4));
  assert.equal(out.selectedCount, 5);
  assert.deepEqual(selectedRows(out).slice(0, 2), [7, 13]);
  for (let k = 0; k < out.selectedCount; k++)
    assert.equal(out.selectedBits[k], BOX_NEW);
  assert.equal(out.releaseCount, 0);
  assert.equal(out.newBoxesAdmitted, 5);
  assert.equal(out.layerDemand[0], 20);
  assert.equal(out.layerQuotaSet[0], 1);
});

test('a row out of admission is never offered a box nor counted as demand', () => {
  const input = scene(20, { budget: 5, priorities: { 7: 60, 13: 40 } });
  // Out of admission (callouts only, no text), the highest priority among
  // them: its layer index is the sweep's -1.
  input.flags[7] = ROW_OUT_OF_ADMISSION;
  input.layer[7] = -1;
  packBoxState(input, 7, {
    selected: true,
    selectedAt: 10,
    cooldownUntil: 0,
    outside: 0,
  });
  const out = solveDetection(input, new DetectionSolveOutput(4));
  assert.equal(out.selectedCount, 5);
  assert.ok(!selectedRows(out).includes(7));
  assert.equal(selectedRows(out)[0], 13);
  assert.equal(out.layerDemand[0], 19);
  for (let c = 0; c < out.cohortCount; c++)
    assert.notEqual(out.cohortRow[c], 7);
});

test('a solve fed its own selection keeps every box, none new', () => {
  const input = scene(20, { budget: 5 });
  const out = new DetectionSolveOutput();
  solveDetection(input, out);
  const first = selectedRows(out).sort((a, b) => a - b);
  const states = [];
  commit(input, out, states);
  input.params[P_NOW] = NOW + 16;
  solveDetection(input, out);
  assert.deepEqual(
    selectedRows(out).sort((a, b) => a - b),
    first,
  );
  for (let k = 0; k < out.selectedCount; k++)
    assert.equal(out.selectedBits[k], 0);
  // Each kept incumbent clears any release made for it earlier in the solve.
  assert.deepEqual(
    releases(out).map((r) => r.op),
    first.map(() => OP_KEEP),
  );
});

test('an incumbent over the budget lets its label go, if it holds one', () => {
  const input = scene(6, { budget: 6 });
  const out = new DetectionSolveOutput();
  solveDetection(input, out);
  const states = [];
  commit(input, out, states, NOW - 10_000);
  // Rows 1 and 5 hold labels; the budget shrinks to four, and the last two
  // incumbents by rank (rows 4 and 5) lose their boxes.
  input.flags[1] |= ROW_SELECTED_LABEL;
  input.flags[5] |= ROW_SELECTED_LABEL;
  input.params[P_BOX_BUDGET] = 4;
  solveDetection(input, out);
  assert.deepEqual(
    selectedRows(out).sort((a, b) => a - b),
    [0, 1, 2, 3],
  );
  assert.deepEqual(
    releases(out).filter((r) => r.op === OP_RELEASE),
    [{ op: OP_RELEASE, row: 5, reason: 'budget' }],
  );
});

test('a box in cooldown is not admitted and names the next retry', () => {
  const input = scene(3, { budget: 8 });
  packBoxState(input, 1, {
    selected: false,
    selectedAt: 0,
    cooldownUntil: NOW + 500,
    outside: 0,
  });
  const out = solveDetection(input, new DetectionSolveOutput());
  assert.deepEqual(
    selectedRows(out).sort((a, b) => a - b),
    [0, 2],
  );
  assert.equal(out.nextCooldownRetryAt, NOW + 500);
});

test('the cohort lists label incumbents first, then challengers, never the ineligible', () => {
  const input = scene(6, { budget: 6 });
  input.flags[4] |= ROW_SELECTED_LABEL;
  input.flags[2] = 0; // no label to give
  const out = solveDetection(input, new DetectionSolveOutput());
  assert.equal(out.cohortIncumbentCount, 1);
  assert.equal(out.cohortRow[0], 4);
  const cohort = Array.from(out.cohortRow.subarray(0, out.cohortCount));
  assert.ok(!cohort.includes(2));
  assert.deepEqual(
    cohort.slice(1).sort((a, b) => a - b),
    [0, 1, 3, 5],
  );
  assert.equal(out.totalLabelEligibleDemand, 5);
});

test('orbital label cells written by a solve read back as held by the next', () => {
  const input = scene(4, { budget: 4 });
  input.params[P_ORBITAL] = 1;
  const out = solveDetection(input, new DetectionSolveOutput());
  const cells = [];
  for (let i = 0; i < 4; i++) {
    assert.equal(out.cellWritten[i], 1);
    cells.push([out.cellX[i], out.cellY[i]]);
    input.flags[i] |= ROW_CELL_HELD;
    input.labelCellX[i] = out.cellX[i];
    input.labelCellY[i] = out.cellY[i];
  }
  // A small drift stays in the cell it held.
  for (let i = 0; i < 4; i++) input.x[i] += 2;
  solveDetection(input, out);
  for (let i = 0; i < 4; i++)
    assert.deepEqual([out.cellX[i], out.cellY[i]], cells[i]);
});

test('a solve reuses its output columns once they have grown', () => {
  const input = scene(50, { budget: 10 });
  const out = new DetectionSolveOutput();
  solveDetection(input, out);
  const columns = [
    out.selected,
    out.outside,
    out.releaseRow,
    out.cohortRow,
    out.layerDemand,
  ];
  for (let n = 0; n < 5; n++) {
    commit(input, out, []);
    solveDetection(input, out);
  }
  for (let i = 0; i < columns.length; i++)
    assert.equal(
      [
        out.selected,
        out.outside,
        out.releaseRow,
        out.cohortRow,
        out.layerDemand,
      ][i],
      columns[i],
    );
});
