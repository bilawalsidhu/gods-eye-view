import assert from 'node:assert/strict';
import * as Cesium from 'cesium';
import test from 'node:test';
import {
  ADDITIVE_PASS,
  UNDER_BASE_SORT_DISTANCE_SQ,
  UNDER_CASING_SORT_DISTANCE_SQ,
  UNDER_LABEL_SORT_DISTANCE_SQ,
  UNDER_PASS,
  blendCommands,
  blendHost,
} from './setBlend.js';

const { Pass, BlendingState, RenderState } = Cesium;

// Node has no WebGL context to report line-width limits.
Cesium.ContextLimits._minimumAliasedLineWidth = 1;
Cesium.ContextLimits._maximumAliasedLineWidth = 10;

const opaqueState = RenderState.fromCache({
  depthTest: { enabled: true },
  depthMask: true,
});
const translucentState = RenderState.fromCache({
  depthTest: { enabled: true },
  depthMask: false,
  blending: BlendingState.ALPHA_BLEND,
});
const groundState = RenderState.fromCache({
  stencilTest: { enabled: true },
  depthMask: false,
  blending: BlendingState.ALPHA_BLEND,
});

const bounds = new Cesium.BoundingSphere(Cesium.Cartesian3.ZERO, 1);
const commands = () => [
  new Cesium.DrawCommand({
    pass: Pass.OPAQUE,
    renderState: opaqueState,
    boundingVolume: bounds,
  }),
  new Cesium.DrawCommand({
    pass: Pass.TRANSLUCENT,
    renderState: translucentState,
    boundingVolume: bounds,
  }),
  new Cesium.DrawCommand({
    pass: Pass.TERRAIN_CLASSIFICATION,
    renderState: groundState,
  }),
];

const drawn = (list) =>
  list.map((c) => ({
    pass: c.pass,
    blending: c.renderState.blending.enabled
      ? c.renderState.blending.functionDestinationRgb ===
        Cesium.BlendFunction.ONE
        ? 'add'
        : 'alpha'
      : 'none',
    depthMask: c.renderState.depthMask,
    depthTest: c.renderState.depthTest.enabled,
    stencil: c.renderState.stencilTest.enabled,
  }));

test('no blend draws commands as given', () => {
  const list = commands();
  const before = drawn(list);
  blendCommands(list, 0, undefined);
  assert.deepEqual(drawn(list), before);
});

test('opaque: every command opaque, unblended, with depth writes; ground keeps its pass', () => {
  const list = commands();
  blendCommands(list, 0, 'opaque');
  assert.deepEqual(
    drawn(list).map(({ pass, blending, depthMask }) => [
      pass,
      blending,
      depthMask,
    ]),
    [
      [Pass.OPAQUE, 'none', true],
      [Pass.OPAQUE, 'none', true],
      [Pass.TERRAIN_CLASSIFICATION, 'none', false],
    ],
  );
  assert.equal(list[2].renderState.stencilTest.enabled, true, 'stencil kept');
});

test('translucent: alpha-blended without depth writes, even opaque ones', () => {
  const list = commands();
  blendCommands(list, 0, 'translucent');
  assert.deepEqual(
    drawn(list).map(({ pass, blending, depthMask }) => [
      pass,
      blending,
      depthMask,
    ]),
    [
      [Pass.TRANSLUCENT, 'alpha', false],
      [Pass.TRANSLUCENT, 'alpha', false],
      [Pass.TERRAIN_CLASSIFICATION, 'alpha', false],
    ],
  );
});

test('additive: added after opaque commands, without depth writes, still depth-tested', () => {
  const list = commands();
  blendCommands(list, 0, 'additive');
  assert.deepEqual(
    drawn(list).map(({ pass, blending, depthMask, depthTest }) => [
      pass,
      blending,
      depthMask,
      depthTest,
    ]),
    [
      [ADDITIVE_PASS, 'add', false, true],
      [ADDITIVE_PASS, 'add', false, true],
      [Pass.TERRAIN_CLASSIFICATION, 'add', false, false],
    ],
  );
});

test('a changed blend turns commands again from what they were given', () => {
  const list = commands();
  const kept = list.slice();
  blendCommands(list, 0, 'additive');
  blendCommands(kept.slice(), 0, 'opaque');
  assert.equal(kept[1].pass, Pass.OPAQUE);
  blendCommands(kept.slice(), 0, undefined);
  assert.deepEqual(
    kept.map((c) => [c.pass, c.renderState]),
    [
      [Pass.OPAQUE, opaqueState],
      [Pass.TRANSLUCENT, translucentState],
      [Pass.TERRAIN_CLASSIFICATION, groundState],
    ],
    'back as given',
  );
  // A state the host gives anew is what it now has.
  const fresh = RenderState.fromCache({
    depthMask: true,
    cull: { enabled: true },
  });
  blendCommands(kept.slice(), 0, 'translucent');
  kept[0].renderState = fresh;
  blendCommands(kept.slice(0, 1), 0, undefined);
  assert.equal(kept[0].renderState, fresh);
});

test('a blended host turns only its own commands, in render passes, each frame', () => {
  const [mine, ,] = commands();
  const other = new Cesium.DrawCommand({
    pass: Pass.OPAQUE,
    renderState: opaqueState,
    boundingVolume: bounds,
  });
  let blend = 'translucent';
  const host = blendHost(
    { update: (fs) => fs.commandList.push(mine) },
    () => blend,
  );
  const frame = (render = true) => {
    const frameState = { commandList: [other], passes: { render } };
    host.update(frameState);
    return frameState.commandList;
  };
  assert.equal(frame(false)[1].pass, Pass.OPAQUE, 'picks untouched');
  const list = frame();
  assert.equal(list[0].pass, Pass.OPAQUE, 'not its own');
  assert.equal(list[1].pass, Pass.TRANSLUCENT);
  blend = undefined;
  assert.equal(frame()[1].pass, Pass.OPAQUE, 'the next frame, as given');
  assert.equal(
    blendHost(host, () => 'opaque'),
    host,
    'wrapped once',
  );
});

test('a host that draws the blend itself keeps its commands as made, and others turn back', () => {
  const [mine] = commands();
  let blend = 'additive';
  let drawsIt = false;
  const host = blendHost(
    {
      update: (fs) => fs.commandList.push(mine),
      drawsBlend: (asked) => drawsIt && asked === 'translucent',
    },
    () => blend,
  );
  const frame = () => {
    const frameState = { commandList: [], passes: { render: true } };
    host.update(frameState);
    return frameState.commandList[0];
  };
  const given = { renderState: mine.renderState, pass: mine.pass };
  assert.notEqual(frame().renderState, given.renderState, 'turned to additive');
  blend = 'translucent';
  drawsIt = true;
  const drawn = frame();
  assert.equal(drawn.renderState, given.renderState, 'as made');
  assert.equal(drawn.pass, given.pass);
  blend = undefined;
  drawsIt = false;
  assert.equal(frame().renderState, given.renderState, 'still as made');
});

test('under: alpha-blended after globe/3D tiles and before opaque commands, depth-tested without depth writes', () => {
  const list = commands();
  blendCommands(list, 0, 'under');
  assert.deepEqual(
    drawn(list).map(({ pass, blending, depthMask, depthTest }) => [
      pass,
      blending,
      depthMask,
      depthTest,
    ]),
    [
      [UNDER_PASS, 'alpha', false, true],
      [UNDER_PASS, 'alpha', false, true],
      [Pass.TERRAIN_CLASSIFICATION, 'alpha', false, false],
    ],
  );
  // A command whose bounding volume cannot compute distanceSquaredTo stays in
  // Pass.TRANSLUCENT so Cesium's backToFront sort never throws.
  const unbounded = new Cesium.DrawCommand({
    pass: Pass.TRANSLUCENT,
    renderState: translucentState,
  });
  blendCommands([unbounded], 0, 'under');
  assert.equal(unbounded.pass, Pass.TRANSLUCENT);
});

test('blendHost keeps under in UNDER_PASS on ID picks, restores on depth picks and for additive picks', () => {
  const bounds = new Cesium.BoundingSphere(Cesium.Cartesian3.ZERO, 100);
  const translucentCmd = new Cesium.DrawCommand({
    pass: Pass.TRANSLUCENT,
    renderState: translucentState,
    boundingVolume: bounds,
  });
  const opaqueCmd = new Cesium.DrawCommand({
    pass: Pass.OPAQUE,
    renderState: opaqueState,
    boundingVolume: bounds,
  });
  let mode = 'under';
  const host = blendHost(
    {
      update(frameState) {
        frameState.commandList.push(translucentCmd, opaqueCmd);
      },
    },
    () => mode,
  );
  // Render moves both commands to UNDER_PASS with alpha blend and depthMask=false.
  host.update({ passes: { render: true, pick: false }, commandList: [] });
  assert.equal(translucentCmd.pass, UNDER_PASS);
  assert.equal(opaqueCmd.pass, UNDER_PASS);
  assert.equal(opaqueCmd.renderState.depthMask, false);

  // Colour-ID pick keeps UNDER_PASS so sprites in Pass.OPAQUE overwrite the
  // trail's pick ID at crossings while exposed trail segments still pick.
  host.update({
    passes: { render: false, pick: true, depth: false },
    commandList: [],
  });
  assert.equal(translucentCmd.pass, UNDER_PASS);
  assert.equal(opaqueCmd.pass, UNDER_PASS);
  assert.equal(opaqueCmd.renderState.depthMask, false);

  // Depth-only pick (pickPosition) restores original passes and render states.
  translucentCmd.dirty = false;
  opaqueCmd.dirty = false;
  host.update({
    passes: { render: false, pick: true, depth: true },
    commandList: [],
  });
  assert.equal(translucentCmd.pass, Pass.TRANSLUCENT);
  assert.equal(translucentCmd.dirty, true);
  assert.equal(opaqueCmd.pass, Pass.OPAQUE);
  assert.equal(opaqueCmd.renderState, opaqueState);
  assert.equal(opaqueCmd.dirty, true);

  // Additive blends restore to their original pass on any pick pass.
  mode = 'additive';
  host.update({ passes: { render: true, pick: false }, commandList: [] });
  assert.equal(translucentCmd.pass, ADDITIVE_PASS);
  assert.equal(opaqueCmd.pass, ADDITIVE_PASS);
  host.update({
    passes: { render: false, pick: true, depth: false },
    commandList: [],
  });
  assert.equal(translucentCmd.pass, Pass.TRANSLUCENT);
  assert.equal(opaqueCmd.pass, Pass.OPAQUE);
  assert.equal(opaqueCmd.renderState, opaqueState);
});

test('blendCommands never restores stale original state after Cesium mutates pass or renderState', () => {
  const bounds = new Cesium.BoundingSphere(Cesium.Cartesian3.ZERO, 100);
  const cmd = new Cesium.DrawCommand({
    pass: Pass.OPAQUE,
    renderState: opaqueState,
    boundingVolume: bounds,
  });
  // First render turns opaque -> UNDER_PASS with translucentState.
  blendCommands([cmd], 0, 'under');
  assert.equal(cmd.pass, UNDER_PASS);
  assert.equal(cmd.renderState.depthMask, false);

  // Cesium updates the polyline's material from opaque to translucent, setting
  // Pass.TRANSLUCENT and a cached renderState identical to the wrapper's made state.
  cmd.pass = Pass.TRANSLUCENT;
  cmd.renderState = translucentState;

  // Clearing the blend override must NOT overwrite Cesium's new TRANSLUCENT state
  // with the stale original OPAQUE state.
  blendCommands([cmd], 0, undefined);
  assert.equal(cmd.pass, Pass.TRANSLUCENT);
  assert.equal(cmd.renderState, translucentState);
  assert.equal(cmd.renderState.depthMask, false);
});

test('a collection built translucent keeps its commands where it draws them', () => {
  const [mine] = commands();
  const host = blendHost(
    {
      blendOption: Cesium.BlendOption.TRANSLUCENT,
      update: (fs) => fs.commandList.push(mine),
    },
    () => 'translucent',
  );
  const frameState = { commandList: [], passes: { render: true } };
  host.update(frameState);
  assert.equal(frameState.commandList[0].pass, Pass.OPAQUE, 'blended in order');
  assert.equal(frameState.commandList[0].renderState, opaqueState);
});

test('under-base and under-casing sort strictly behind trails in Pass.VOXELS while preserving frustum bounds', () => {
  const realSphere = new Cesium.BoundingSphere(
    new Cesium.Cartesian3(6_378_137, 0, 0),
    250_000,
  );
  const borderCmd = new Cesium.DrawCommand({
    pass: Pass.TRANSLUCENT,
    renderState: translucentState,
    boundingVolume: realSphere,
  });
  const casingCmd = new Cesium.DrawCommand({
    pass: Pass.TRANSLUCENT,
    renderState: translucentState,
    boundingVolume: realSphere,
  });
  const trailCmd = new Cesium.DrawCommand({
    pass: Pass.TRANSLUCENT,
    renderState: translucentState,
    boundingVolume: realSphere,
  });

  blendCommands([casingCmd], 0, 'under-casing');
  blendCommands([borderCmd], 0, 'under-base');
  blendCommands([trailCmd], 0, 'under');

  assert.equal(casingCmd.pass, UNDER_PASS);
  assert.equal(borderCmd.pass, UNDER_PASS);
  assert.equal(trailCmd.pass, UNDER_PASS);
  assert.equal(borderCmd.boundingVolume.center, realSphere.center);
  assert.equal(borderCmd.boundingVolume.radius, realSphere.radius);
  assert.ok(borderCmd.boundingVolume instanceof Cesium.BoundingSphere);

  const eye = new Cesium.Cartesian3(10_000_000, 0, 0);
  const dCasing = casingCmd.boundingVolume.distanceSquaredTo(eye);
  const dBorder = borderCmd.boundingVolume.distanceSquaredTo(eye);
  const dTrail = trailCmd.boundingVolume.distanceSquaredTo(eye);
  assert.equal(dCasing, UNDER_CASING_SORT_DISTANCE_SQ);
  assert.equal(dBorder, UNDER_BASE_SORT_DISTANCE_SQ);
  assert.ok(dCasing > dBorder);
  assert.ok(dBorder > UNDER_LABEL_SORT_DISTANCE_SQ);
  assert.ok(UNDER_LABEL_SORT_DISTANCE_SQ > dTrail);

  // Restoring undefined restores the original BoundingSphere reference.
  blendCommands([borderCmd], 0, undefined);
  assert.equal(borderCmd.boundingVolume, realSphere);
  assert.equal(borderCmd.pass, Pass.TRANSLUCENT);
});

test('under-base and under-casing hosts skip pick/depth/offscreen passes completely and preserve command.dirty', () => {
  const realSphere = new Cesium.BoundingSphere(
    new Cesium.Cartesian3(6_378_137, 0, 0),
    250_000,
  );
  let innerUpdates = 0;
  const cmd = new Cesium.DrawCommand({
    pass: Pass.TRANSLUCENT,
    renderState: translucentState,
    boundingVolume: realSphere,
  });
  cmd.dirty = false;
  const host = blendHost(
    {
      update(fs) {
        innerUpdates += 1;
        fs.commandList.push(cmd);
      },
    },
    () => 'under-base',
  );

  for (const passes of [
    { render: false, pick: true, depth: false, offscreen: false },
    { render: false, pick: false, depth: true, offscreen: false },
    { render: true, pick: false, depth: false, offscreen: true },
  ]) {
    const fs = { commandList: [], passes };
    host.update(fs);
    assert.equal(
      fs.commandList.length,
      0,
      'no commands pushed on non-render pass',
    );
  }
  assert.equal(
    innerUpdates,
    0,
    'inner host.update never ran on pick/depth/offscreen',
  );

  // First render frame transitions Pass.TRANSLUCENT -> Pass.VOXELS once.
  const renderFs = { commandList: [], passes: { render: true } };
  host.update(renderFs);
  assert.equal(innerUpdates, 1);
  assert.equal(renderFs.commandList.length, 1);
  assert.equal(cmd.pass, UNDER_PASS);

  // Subsequent steady frame (after Cesium clears cmd.dirty) must NOT flip cmd.dirty.
  cmd.dirty = false;
  const steadyFs = { commandList: [], passes: { render: true } };
  host.update(steadyFs);
  assert.equal(cmd.dirty, false, 'steady frame does not flip command.dirty');
});
