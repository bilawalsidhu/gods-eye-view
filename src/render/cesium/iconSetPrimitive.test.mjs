import assert from 'node:assert/strict';
import test from 'node:test';
import fs from 'node:fs';
import * as Cesium from 'cesium';
import { ATLAS_MAX_LOD, iconAtlas } from '../../data/iconAtlas.js';
import { createIconSet } from '../../data/iconSet.js';
import { writeHoldSegment } from '../../data/iconSegment.js';
import { IconSetPrimitive, overDepthBias } from './iconSetPrimitive.js';
import { VIEW_RINGS_MAX, viewLayout } from '../../data/viewSheet.js';

// Node has no WebGL context to report line-width limits.
Cesium.ContextLimits._minimumAliasedLineWidth = 1;
Cesium.ContextLimits._maximumAliasedLineWidth = 10;

/** The primitive's draw commands, made without a context: programs stubbed. */
function commandsOf(options = {}, context = undefined) {
  const made = [];
  const fromCache = Cesium.ShaderProgram.fromCache;
  Cesium.ShaderProgram.fromCache = ({ fragmentShaderSource }) => {
    const program = { defines: fragmentShaderSource.defines, destroy() {} };
    made.push(program);
    return program;
  };
  try {
    const primitive = new IconSetPrimitive({
      set: createIconSet(),
      renderTime: () => Cesium.JulianDate.now(),
      ...options,
    });
    primitive._createCommands(context);
    return { primitive, programs: made };
  } finally {
    Cesium.ShaderProgram.fromCache = fromCache;
  }
}

test('orbital render and pick commands cover LEO, MEO and GEO from below in the correct depth frustum', () => {
  const set = createIconSet();
  const row = set.add('satellite');
  const { primitive } = commandsOf({
    set,
    positionBoundsPaddingPx: () => 64,
    translucent: () => true,
  });
  // Stub the GL uploads only. Run the normal command selection for each camera pass.
  primitive._syncAtlas =
    primitive._syncViews =
    primitive._syncCamera =
      () => {};
  primitive._allocate = primitive._upload = () => {};
  primitive._texture = {};
  const surface = commandsOf().primitive._surfaceCommand.boundingVolume;
  const eye = new Cesium.Cartesian3(6_800_000, 0, 0);
  const direction = Cesium.Cartesian3.UNIT_X;
  const frustum = new Cesium.PerspectiveFrustum({
    fov: 0.5,
    aspectRatio: 1,
    far: 100_000_000,
  });
  const culling = frustum.computeCullingVolume(
    eye,
    direction,
    Cesium.Cartesian3.UNIT_Z,
  );
  assert.equal(culling.computeVisibility(surface), Cesium.Intersect.OUTSIDE);
  for (const altitude of [1_340_000, 20_200_000, 35_786_000]) {
    const anchor = Cesium.Cartesian3.fromDegrees(0, 0, altitude);
    writeHoldSegment(set.segments, row, anchor, 0);
    for (const pick of [false, true]) {
      const commandList = [];
      primitive.update({
        context: {
          defaultTexture: {},
          drawingBufferWidth: 1000,
          drawingBufferHeight: 1000,
        },
        camera: { getPixelSize: () => (anchor.x - eye.x) / 1000 },
        passes: { render: !pick, pick },
        commandList,
        useLogDepth: true,
        mode: Cesium.SceneMode.SCENE3D,
      });
      assert.equal(commandList.length, 1);
      const command = commandList[0];
      assert.equal(command.cull, true);
      assert.equal(command.pickId, 'v_pickColor');
      assert.deepEqual(
        command.boundingVolume.center,
        anchor,
        'the bound moves with this row',
      );
      assert.notEqual(
        culling.computeVisibility(command.boundingVolume),
        Cesium.Intersect.OUTSIDE,
      );
      // Cesium View uses this interval to place the command in its near/far bins.
      const interval = command.boundingVolume.computePlaneDistances(
        eye,
        direction,
      );
      assert.ok(
        interval.start < anchor.x - eye.x && anchor.x - eye.x < interval.stop,
      );
      assert.equal(
        surface.radius,
        6_500_000,
        'a separate surface set keeps its original bound',
      );
    }
  }
});

test('a translucent set draws one blended pass in order, as translucent billboards do', () => {
  const { primitive } = commandsOf({ translucent: () => true });
  const single = primitive._singleCommand;
  // In the opaque pass, out of the translucent pass's order-independent blend.
  assert.equal(single.pass, Cesium.Pass.OPAQUE);
  const state = single.renderState;
  // Equal depths pass, so the last row drawn is on top.
  assert.equal(state.depthTest.enabled, true);
  assert.equal(state.depthTest.func, Cesium.DepthFunction.LESS_OR_EQUAL);
  assert.equal(state.depthMask, true);
  assert.equal(state.blending.enabled, true);
  assert.equal(
    state.blending.functionSourceRgb,
    Cesium.BlendFunction.SOURCE_ALPHA,
  );
  // Every fragment drawn: neither pass's alpha split.
  assert.deepEqual(single.shaderProgram.defines, []);
  assert.equal(primitive.drawsBlend('translucent'), true);
  assert.equal(primitive.drawsBlend('additive'), false);
});

test('by default the set draws an opaque pass and a translucent one, and draws no blend itself', () => {
  const { primitive } = commandsOf();
  const [opaque, translucent] = primitive._commands;
  assert.equal(opaque.pass, Cesium.Pass.OPAQUE);
  assert.deepEqual(opaque.shaderProgram.defines, ['OPAQUE']);
  assert.equal(opaque.renderState.depthTest.func, Cesium.DepthFunction.LESS);
  assert.equal(translucent.pass, Cesium.Pass.TRANSLUCENT);
  assert.deepEqual(translucent.shaderProgram.defines, ['TRANSLUCENT']);
  assert.equal(translucent.renderState.depthMask, false);
  assert.equal(
    translucent.renderState.blending.functionSourceRgb,
    Cesium.BlendFunction.SOURCE_ALPHA,
  );
  assert.equal(primitive.drawsBlend('translucent'), false);
});

test('over-depth rows reject out-of-frustum log depths, guard globe depth at compile time, and keep PickDepth clean', () => {
  // Shaders do not compile under node: verify both shader contracts, the
  // compile-time WebGL 1 guard, the depthMask:false surface command and the
  // update() depth-pick skip that keep PickDepth / wheel zoom on the surface.
  const source = fs.readFileSync(
    new URL('./iconSetPrimitive.js', import.meta.url),
    'utf8',
  );
  const [vertex, fragment] = source
    .slice(source.indexOf('const VERTEX_SHADER'))
    .split('const FRAGMENT_SHADER')
    .map((shader) => shader.replace(/\/\/.*$/gm, '')); // comments out

  // Frustum discard runs before overDepth with Cesium's exact 0.9999999 near
  // cutoff so out-of-frustum sprites never draw over closer geometry.
  assert.match(
    fragment,
    /v_depthFromNearPlusOne\s*<=\s*0\.9999999\s*\|\|\s*v_depthFromNearPlusOne\s*>\s*czm_farDepthFromNearPlusOne/,
  );
  // Globe-depth texture access is compiled out unless ICON_GLOBE_DEPTH is set
  // (preventing unbound sampler crashes on WebGL 1 without WEBGL_depth_texture).
  assert.match(fragment, /#ifdef ICON_GLOBE_DEPTH[\s\S]*czm_globeDepthTexture/);
  assert.match(
    fragment,
    /#ifdef ICON_PICK_OUTPUT[\s\S]*out_FragColor\s*=\s*v_pickColor/,
  );
  assert.match(fragment, /u_surfaceDepth/);
  assert.match(fragment, /u_overDepthBias/);
  assert.match(fragment, /min\(gev_own,\s*gev_globe\)/);
  assert.match(
    fragment,
    /clamp\(gev_target\s*-\s*u_overDepthBias,\s*1\.0e-5,\s*1\.0\)/,
  );
  // The vertex shader flags the row and leaves its log depth alone.
  assert.match(
    vertex,
    /gl_Position\.z = -gl_Position\.w;[^}]*v_overDepth = 1\.0;/,
  );
  assert.doesNotMatch(vertex, /v_depthFromNearPlusOne\s*=/);

  // Without depthTexture (WebGL 1 fallback): ICON_GLOBE_DEPTH is NOT defined.
  const noDepth = commandsOf(
    { drawOrder: () => -3 },
    { webgl2: false, depthTexture: false },
  );
  for (const program of noDepth.programs) {
    assert.ok(!program.defines.includes('ICON_GLOBE_DEPTH'));
  }

  // With depthTexture: ICON_GLOBE_DEPTH is defined, and surface sets
  // (drawOrder < 0) have both a depthMask:false render command and a
  // depthMask:false pick-only command (pickId: undefined bypasses Cesium's
  // DerivedCommand.getPickRenderState depthMask override so scene.pick never
  // pollutes PickDepth and sky/terrain picks match render order).
  const withDepth = commandsOf(
    { drawOrder: () => -3 },
    { webgl2: true, depthTexture: true },
  );
  for (const program of withDepth.programs) {
    assert.ok(program.defines.includes('ICON_GLOBE_DEPTH'));
  }
  const surface = withDepth.primitive._surfaceCommand;
  assert.equal(surface.pass, Cesium.Pass.OPAQUE);
  assert.equal(surface.renderState.depthTest.enabled, true);
  assert.equal(
    surface.renderState.depthTest.func,
    Cesium.DepthFunction.LESS_OR_EQUAL,
  );
  assert.equal(surface.renderState.depthMask, false);
  assert.equal(surface.renderState.blending.enabled, true);
  assert.equal(surface.pickId, undefined);

  const surfacePick = withDepth.primitive._surfacePickCommand;
  assert.equal(surfacePick.pass, Cesium.Pass.OPAQUE);
  assert.equal(surfacePick.renderState.depthTest.enabled, true);
  assert.equal(
    surfacePick.renderState.depthTest.func,
    Cesium.DepthFunction.LESS_OR_EQUAL,
  );
  assert.equal(surfacePick.renderState.depthMask, false);
  assert.equal(surfacePick.renderState.blending.enabled, false);
  assert.equal(surfacePick.pickId, undefined);
  assert.equal(surfacePick.pickOnly, true);
  assert.ok(surfacePick.shaderProgram.defines.includes('ICON_PICK_OUTPUT'));

  // Higher drawOrder layers get a strictly larger bias (smaller depth),
  // including fractional drawOrder steps.
  assert.ok(overDepthBias(0) > overDepthBias(-0.5));
  assert.ok(overDepthBias(-0.5) > overDepthBias(-1));
  assert.ok(overDepthBias(-1) > overDepthBias(-2));
  assert.ok(overDepthBias(-2) > overDepthBias(-3));
  assert.ok(overDepthBias(-3) > overDepthBias(-7));
  assert.ok(overDepthBias(-12) > 0);

  // Drive update() across render, pick, depth-pick, and fallback modes.
  const runUpdate = (
    primitive,
    { passes, useLogDepth = true, depthTexture = true },
  ) => {
    const commandList = [];
    primitive._syncAtlas = () => {};
    primitive._syncViews = () => {};
    primitive._allocate = () => {};
    primitive._upload = () => {};
    primitive._syncCamera = () => {};
    primitive._texture = {};
    primitive._generation = primitive.set.generation;
    Object.defineProperty(primitive.set, 'count', {
      value: 1,
      configurable: true,
    });
    primitive.update({
      passes,
      useLogDepth,
      mode: Cesium.SceneMode.SCENE3D,
      context: { depthTexture, defaultTexture: {} },
      commandList,
    });
    return commandList;
  };

  // Every `u_*` uniform declared in either shader must have a callback in `_uniforms`.
  for (const shader of [vertex, fragment]) {
    for (const match of shader.matchAll(
      /\buniform\s+\w+\s+(u_[A-Za-z0-9_]+)/g,
    )) {
      const name = match[1];
      assert.equal(
        typeof withDepth.primitive._uniforms[name],
        'function',
        `shader uniform ${name} must be bound in IconSetPrimitive._uniforms`,
      );
    }
  }

  const renderCmds = runUpdate(withDepth.primitive, {
    passes: { render: true, pick: false, depth: false, offscreen: false },
  });
  assert.deepEqual(renderCmds, [surface]);
  assert.equal(withDepth.primitive._uniforms.u_pickPass(), 0);
  assert.equal(withDepth.primitive.drawsBlend('translucent'), true);

  const pickCmds = runUpdate(withDepth.primitive, {
    passes: { render: false, pick: true, depth: false, offscreen: false },
  });
  assert.deepEqual(pickCmds, [surfacePick]);
  assert.equal(withDepth.primitive._uniforms.u_pickPass(), 1);

  // Without log depth, without depthTexture, or with opaque/additive blend,
  // surface sets fall back to standard commands.
  const noLogDepthCmds = runUpdate(withDepth.primitive, {
    passes: { render: true, pick: false, depth: false, offscreen: false },
    useLogDepth: false,
  });
  assert.deepEqual(noLogDepthCmds, withDepth.primitive._commands);
  assert.equal(withDepth.primitive.drawsBlend('translucent'), false);

  const noDepthTexCmds = runUpdate(withDepth.primitive, {
    passes: { render: true, pick: false, depth: false, offscreen: false },
    depthTexture: false,
  });
  assert.deepEqual(noDepthTexCmds, withDepth.primitive._commands);

  for (const blend of ['opaque', 'additive']) {
    const customSurface = commandsOf(
      { drawOrder: () => -3, blend: () => blend },
      { webgl2: true, depthTexture: true },
    );
    const customCmds = runUpdate(customSurface.primitive, {
      passes: { render: true, pick: false, depth: false, offscreen: false },
    });
    assert.deepEqual(customCmds, customSurface.primitive._commands);
    assert.equal(customSurface.primitive.drawsBlend('translucent'), false);
  }

  // Depth-only picks (pickTranslucentDepth / depth probe) skip icon commands.
  const depthCmds = runUpdate(withDepth.primitive, {
    passes: { render: false, pick: true, depth: true, offscreen: false },
  });
  assert.equal(depthCmds.length, 0);
});

test('shader wires smooth-max true size, wall-clock dissolve, tint mix and view cross-fade', () => {
  const source = fs.readFileSync(
    new URL('./iconSetPrimitive.js', import.meta.url),
    'utf8',
  );
  const [vertex, fragment] = source
    .slice(source.indexOf('const VERTEX_SHADER'))
    .split('const FRAGMENT_SHADER')
    .map((shader) => shader.replace(/\/\/.*$/gm, ''));
  assert.match(vertex, /in vec4 style4;/);
  assert.match(vertex, /iconSmoothMax\(/);
  assert.match(vertex, /iconDissolveAlpha\(u_wallTime,/);
  assert.match(vertex, /iconTrueSizeTintMix\(/);
  assert.match(vertex, /iconViewGlyphWeight\(/);
  assert.match(fragment, /v_viewWeight/);
  assert.match(fragment, /v_glyphUv/);
  // The atlas is premultiplied through filtering. Restore straight colour
  // once for a standalone glyph or after mixing it with a premultiplied view.
  assert.match(fragment, /pm\.rgb \/ max\(pm\.a, 1\.0e-5\)/);
  assert.match(fragment, /straightColor\(texture\(u_atlas, v_uv\)\)/);
  assert.match(fragment, /dFdx\(v_glyphUv\) \* gSpan/);
  assert.match(fragment, /dFdy\(v_glyphUv\) \* gSpan/);
  assert.match(fragment, /vec4 pmG = textureGrad\(u_atlas, gUv, gDx, gDy\)/);
  assert.match(fragment, /straightColor\(mix\(pmG, pmV, v_viewWeight\)\)/);
  // Pick coverage: cross-fade runs in pick pass too, and pick proxies never flatten.
  assert.doesNotMatch(vertex, /w < 0\.999 && u_pickPass <= 0\.5/);
  assert.match(vertex, /v_proxy <= 0\.5 && !views &&/);
});

test('WebGL 1 keeps 13 vertex attributes and omits ICON_TRUE_SIZE / style4', () => {
  const captured = [];
  const fromCache = Cesium.ShaderProgram.fromCache;
  Cesium.ShaderProgram.fromCache = ({
    vertexShaderSource,
    attributeLocations,
  }) => {
    const program = {
      vertexDefines: vertexShaderSource.defines,
      attributeLocations,
      destroy() {},
    };
    captured.push(program);
    return program;
  };
  try {
    const p1 = new IconSetPrimitive({
      set: createIconSet(),
      renderTime: () => Cesium.JulianDate.now(),
    });
    p1._createCommands({ webgl2: false });
    assert.equal(Object.keys(captured[0].attributeLocations).length, 13);
    assert.equal('style4' in captured[0].attributeLocations, false);
    assert.equal(captured[0].vertexDefines.includes('ICON_TRUE_SIZE'), false);

    captured.length = 0;
    const p2 = new IconSetPrimitive({
      set: createIconSet(),
      renderTime: () => Cesium.JulianDate.now(),
    });
    p2._createCommands({ webgl2: true });
    assert.equal(Object.keys(captured[0].attributeLocations).length, 14);
    assert.equal(captured[0].attributeLocations.style4, 13);
    assert.equal(captured[0].vertexDefines.includes('ICON_TRUE_SIZE'), true);
  } finally {
    Cesium.ShaderProgram.fromCache = fromCache;
  }
});

test('two view sheets: each row reads its own, a colour one’s views draw white beside a tinted fallback, an upright fallback never turns', () => {
  const source = fs.readFileSync(
    new URL('./iconSetPrimitive.js', import.meta.url),
    'utf8',
  );
  const [vertex, fragment] = source
    .slice(source.indexOf('const VERTEX_SHADER'))
    .split('const FRAGMENT_SHADER')
    .map((shader) => shader.replace(/\/\/.*$/gm, ''));
  // The row's flag picks its sheet, its readiness and its layout.
  assert.match(
    vertex,
    /viewSheet = iconFlag\(flags, \$\{ICON_VIEWS_SECOND\.toFixed\(1\)\}\) \? 1 : 0;/,
  );
  assert.match(vertex, /u_viewsReady\[viewSheet\]/);
  assert.match(
    source,
    /u_viewRings\[viewSheet \* \$\{VIEW_RINGS_MAX \/ 2\} \+ int\(ring \* 0\.5\)\]/,
  );
  // A colour sheet's views take a white tint, and only they: the item's
  // tint stays on the row, so the fallback glyph a view fades with keeps it.
  assert.doesNotMatch(vertex, /tintRgb = vec3\(1\.0\)/);
  assert.match(
    vertex,
    /v_viewColour = views && u_viewsColour\[viewSheet\] > 0\.5 \? 1\.0 : 0\.0;/,
  );
  assert.match(fragment, /bool colourView = v_viewColour > 0\.5;/);
  // The glyph wears the item's tint against a colour view; the view does not.
  assert.match(
    fragment,
    /if \(colourView\) \{\s*vec4 glyphColor = czm_gammaCorrect\(straightColor\(pmG\)\);\s*pmG\.rgb = glyphColor\.rgb \* itemTint\.rgb \* pmG\.a;\s*\}/,
  );
  assert.doesNotMatch(fragment, /viewColor\.rgb \*= itemTint/);
  assert.match(fragment, /tinted = colourView;/);
  // Every other draw wears the tint as before; alpha applies to all.
  assert.match(
    fragment,
    /if \(!tinted\) \{\s*color = czm_gammaCorrect\(color\);\s*color\.rgb \*= itemTint\.rgb;\s*\}\s*color\.a \*= itemTint\.a \* u_setAlpha;/,
  );
  // An upright fallback: no turn along the course, nor flattened on the ground.
  assert.match(
    vertex,
    /bool upright = iconFlag\(flags, \$\{ICON_UPRIGHT_FALLBACK\.toFixed\(1\)\}\);/,
  );
  assert.equal(
    vertex.match(/!upright && dx \* dx \+ dy \* dy >= 6\.25e-8/g).length,
    2,
  );
  assert.match(vertex, /v_proxy <= 0\.5 && !views && !upright &&/);
  // The fragment samples the row's sheet.
  assert.match(fragment, /bool second = v_viewSecond > 0\.5;/);
  assert.match(
    source,
    /second \? textureLod\(u_views1, st, lod\) : textureLod\(u_views0, st, lod\)/,
  );
});

test('a set’s two view sheets fill their own uniforms, and a colour sheet says so', () => {
  const grey = {
    image: '/sprites/grey.webp',
    cellPx: 16,
    columns: 4,
    rows: 2,
    ringStepDeg: 60,
    rings: [1, 2, 1],
  };
  const colour = { ...grey, image: '/sprites/colour.webp', rings: [1, 3] };
  const sheets = [
    Object.freeze({
      image: grey.image,
      layout: viewLayout(grey),
      colour: false,
    }),
    Object.freeze({
      image: colour.image,
      layout: viewLayout(colour),
      colour: true,
    }),
  ];
  const { primitive } = commandsOf({ views: (index) => sheets[index] ?? null });
  primitive._syncViews({});
  // Node decodes no image: both fail, and neither is ready to draw.
  assert.equal(primitive.viewsState(0), 'failed');
  assert.equal(primitive.viewsState(1), 'failed');
  assert.deepEqual([primitive._viewsReady.x, primitive._viewsReady.y], [0, 0]);
  assert.deepEqual(
    [primitive._viewsColour.x, primitive._viewsColour.y],
    [0, 1],
  );
  assert.deepEqual(
    Cesium.Cartesian4.pack(primitive._viewGrid[0], []).slice(0, 2),
    [4, 2],
  );
  assert.equal(primitive._viewGrid[0].w, 3, 'three rings');
  assert.equal(primitive._viewGrid[1].w, 2, 'two rings');
  // The second sheet's rings start halfway along: [frames, first, frames, first].
  const half = VIEW_RINGS_MAX / 2;
  assert.deepEqual(
    Cesium.Cartesian4.pack(primitive._viewRings[0], []),
    [1, 0, 2, 1],
  );
  assert.deepEqual(
    Cesium.Cartesian4.pack(primitive._viewRings[half], []),
    [1, 0, 3, 1],
  );
  // Read again, unchanged: nothing is redone.
  const entries = [...primitive._viewEntry];
  primitive._syncViews({});
  assert.deepEqual(primitive._viewEntry, entries);
  // The shader reads them through its uniforms, nothing made afresh.
  const u = primitive._uniforms;
  assert.equal(u.u_viewsColour(), primitive._viewsColour);
  assert.equal(u.u_viewGrid(), primitive._viewGrid);
  assert.equal(u.u_viewRings().length, VIEW_RINGS_MAX);
  assert.equal(u.u_views1(), primitive._blank);
  primitive.destroy();
});

class BlankCanvas {
  constructor(width, height) {
    this.width = width;
    this.height = height;
  }
  getContext() {
    return { clearRect() {}, drawImage() {} };
  }
}

/**
 * Fake WebGL for real Cesium textures, buffers and vertex arrays: what is
 * made and deleted, and each texture upload's source (`uploads`, by context,
 * with what the source held then when it records `cells`). Programs and the
 * canvas are stubbed until the test ends (`OffscreenCanvas`: `Canvas`).
 */
function fakeGpu(t, Canvas = BlankCanvas) {
  const createdTextures = [];
  const deletedTextures = new Set();
  const createdBuffers = [];
  const deletedBuffers = new Set();
  const createdVaos = [];
  const deletedVaos = new Set();
  const createdPickIds = [];
  const uploads = [];
  const mipmaps = [];

  const OrigFromCache = Cesium.ShaderProgram.fromCache;
  const savedOffscreen = globalThis.OffscreenCanvas;
  const prevMaxTex = Cesium.ContextLimits._maximumTextureSize;
  Cesium.ContextLimits._maximumTextureSize = 8192;

  Cesium.ShaderProgram.fromCache = () => ({
    destroyed: false,
    isDestroyed() {
      return this.destroyed;
    },
    destroy() {
      this.destroyed = true;
    },
  });
  globalThis.OffscreenCanvas = Canvas;
  t.after(() => {
    Cesium.ContextLimits._maximumTextureSize = prevMaxTex;
    Cesium.ShaderProgram.fromCache = OrigFromCache;
    if (savedOffscreen === undefined) delete globalThis.OffscreenCanvas;
    else globalThis.OffscreenCanvas = savedOffscreen;
  });

  function makeContext(name = 'gl') {
    let bound;
    let premultiply;
    const gl = {
      ARRAY_BUFFER: 0x8892,
      ELEMENT_ARRAY_BUFFER: 0x8893,
      STATIC_DRAW: 0x88e4,
      DYNAMIC_DRAW: 0x88e8,
      TEXTURE_2D: 0x0de1,
      TEXTURE_MAX_LEVEL: 0x813d,
      TEXTURE_MAX_LOD: 0x813b,
      TEXTURE_MIN_FILTER: 0x2801,
      TEXTURE_MAG_FILTER: 0x2800,
      TEXTURE_WRAP_S: 0x2802,
      TEXTURE_WRAP_T: 0x2803,
      ACTIVE_TEXTURE: 0x84e0,
      TEXTURE0: 0x84c0,
      UNPACK_ALIGNMENT: 0x0cf5,
      UNPACK_FLIP_Y_WEBGL: 0x9240,
      UNPACK_PREMULTIPLY_ALPHA_WEBGL: 0x9241,
      UNPACK_COLORSPACE_CONVERSION_WEBGL: 0x9243,
      NONE: 0,
      RGBA: 0x1908,
      RGBA32F: 0x8814,
      FLOAT: 0x1406,
      UNSIGNED_BYTE: 0x1401,
      createTexture() {
        const h = { kind: 'texture', id: createdTextures.length + 1 };
        createdTextures.push(h);
        return h;
      },
      deleteTexture(h) {
        deletedTextures.add(h);
      },
      createBuffer() {
        const h = { kind: 'buffer', id: createdBuffers.length + 1 };
        createdBuffers.push(h);
        return h;
      },
      deleteBuffer(h) {
        deletedBuffers.add(h);
      },
      activeTexture() {},
      bindTexture(target, handle) {
        bound = handle;
      },
      pixelStorei(key, value) {
        if (key === gl.UNPACK_PREMULTIPLY_ALPHA_WEBGL) premultiply = value;
      },
      texImage2D(...args) {
        const source = args[args.length - 1];
        if (source instanceof Canvas)
          uploads.push({
            context: name,
            texture: bound,
            premultiply,
            source,
            cells: source.cells ? new Map(source.cells) : undefined,
          });
      },
      texSubImage2D() {},
      texParameteri(target, key, value) {
        if (bound) bound[key] = value;
      },
      texParameterf(target, key, value) {
        if (bound) bound[key] = value;
      },
      hint() {},
      generateMipmap() {
        assert.equal(bound[gl.TEXTURE_MAX_LEVEL], ATLAS_MAX_LOD);
        assert.equal(bound[gl.TEXTURE_MAX_LOD], ATLAS_MAX_LOD);
        mipmaps.push(bound);
      },
      bindBuffer() {},
      bufferData() {},
      bufferSubData() {},
      enableVertexAttribArray() {},
      vertexAttribPointer() {},
      isContextLost: () => false,
    };
    return {
      _gl: gl,
      webgl2: true,
      _webgl2: true,
      floatingPointTexture: true,
      halfFloatingPointTexture: true,
      textureFloatLinear: false,
      elementIndexUint: true,
      instancedArrays: true,
      vertexArrayObject: true,
      depthTexture: false,
      defaultTexture: { id: 'blank' },
      drawingBufferWidth: 1000,
      drawingBufferHeight: 1000,
      _vertexAttribDivisors: new Array(16).fill(0),
      _previousDrawInstanced: false,
      glCreateVertexArray() {
        const h = { kind: 'vao', id: createdVaos.length + 1 };
        createdVaos.push(h);
        return h;
      },
      glBindVertexArray() {},
      glDeleteVertexArray(h) {
        deletedVaos.add(h);
      },
      glVertexAttribDivisor() {},
      isDestroyed: () => false,
      createPickId() {
        const pick = {
          color: Cesium.Color.WHITE,
          destroyed: false,
          isDestroyed() {
            return this.destroyed;
          },
          destroy() {
            this.destroyed = true;
          },
        };
        createdPickIds.push(pick);
        return pick;
      },
    };
  }
  const makeFrameState = (commandList = [], context) => ({
    context,
    camera: {
      positionWC: new Cesium.Cartesian3(7_000_000, 0, 0),
      rightWC: new Cesium.Cartesian3(0, 1, 0),
      upWC: new Cesium.Cartesian3(0, 0, 1),
      positionCartographic: { height: 600_000 },
    },
    passes: { render: true, pick: false, depth: false, offscreen: false },
    commandList,
    useLogDepth: true,
    mode: Cesium.SceneMode.SCENE3D,
  });
  return {
    createdTextures,
    deletedTextures,
    createdBuffers,
    deletedBuffers,
    createdVaos,
    deletedVaos,
    createdPickIds,
    uploads,
    mipmaps,
    makeContext,
    makeFrameState,
  };
}

test('atlas uploads stay linear without bounded mipmaps and retry missing or failed allocations', (t) => {
  const gpu = fakeGpu(t);
  const primitive = new IconSetPrimitive({ set: createIconSet() });
  t.after(() => primitive.destroy());
  iconAtlas.slot('mip-fallback', 64, {});
  const context = gpu.makeContext();
  const gl = context._gl;
  primitive._syncAtlas({});
  primitive._syncAtlas({ ...context, _gl: { isContextLost: () => true } });
  assert.equal(gpu.uploads.length, 0);
  t.mock.method(gl, 'createTexture', () => null, { times: 1 });
  primitive._syncAtlas(context);
  assert.equal(primitive._texture, null);
  const bindings = t.mock.method(gl, 'bindTexture');
  t.mock.method(
    gl,
    'texParameterf',
    () => {
      throw new Error('cap failed');
    },
    { times: 1 },
  );
  assert.throws(() => primitive._syncAtlas(context), /cap failed/);
  assert.ok(gpu.deletedTextures.has(gpu.createdTextures.at(-1)));
  assert.equal(bindings.mock.calls.at(-1).arguments[1], null);
  assert.equal(primitive._texture, null);
  primitive._syncAtlas(context);
  assert.equal(gpu.mipmaps.length, 1);

  const linear = (ctx) => {
    primitive._syncAtlas(ctx);
    assert.equal(
      primitive._texture.sampler.minificationFilter,
      Cesium.TextureMinificationFilter.LINEAR,
    );
    assert.equal(gpu.mipmaps.length, 1);
    assert.ok(gpu.uploads.at(-1).premultiply);
  };
  linear({ ...gpu.makeContext(), webgl2: false });
  const partial = gpu.makeContext();
  delete partial._gl.TEXTURE_MAX_LOD;
  linear(partial);
  t.mock.method(iconAtlas, 'ensureCanvas', () => new BlankCanvas(1023, 1023));
  linear(gpu.makeContext());
});

test('stale atlas textures, VAO buffers and extras textures are destroyed on repack, hide, clear and destroy, and recover on re-enable', (t) => {
  const {
    createdTextures,
    deletedTextures,
    createdBuffers,
    deletedBuffers,
    createdVaos,
    deletedVaos,
    createdPickIds,
    makeContext,
    makeFrameState: frameIn,
  } = fakeGpu(t);
  const context = makeContext();
  const makeFrameState = (commandList = []) => frameIn(commandList, context);

  const slotA = iconAtlas.slot('hal1702-a.png', 32, {});
  const set = createIconSet({ capacity: 4 });
  const row = set.add('r1');
  set.setShown(row, true);
  set.setImage(row, slotA, slotA);
  writeHoldSegment(
    set.segments,
    row,
    Cesium.Cartesian3.fromDegrees(0, 0, 1000),
    0,
  );

  const primitive = new IconSetPrimitive({
    set,
    renderTime: () => Cesium.JulianDate.now(),
  });

  // 1. First render allocates real Cesium atlas texture, VAO, buffers and extras texture.
  const cmds1 = [];
  primitive.update(makeFrameState(cmds1));
  assert.equal(cmds1.length, 2, 'drew opaque + translucent commands');
  const atlasTex1 = primitive._texture;
  const extrasTex1 = primitive._extras;
  const vao1 = primitive._vertexArray;
  assert.ok(atlasTex1 && !atlasTex1.isDestroyed());
  assert.ok(extrasTex1 && !extrasTex1.isDestroyed());
  assert.ok(vao1 && !vao1.isDestroyed());

  // 2. Repacking iconAtlas replaces the atlas texture and destroys the stale GL texture.
  const slotB = iconAtlas.slot('hal1702-b.png', 32, {});
  assert.ok(slotB >= 0);
  const cmds2 = [];
  primitive.update(makeFrameState(cmds2));
  assert.equal(
    atlasTex1.isDestroyed(),
    true,
    'replaced atlas texture destroyed',
  );
  const atlasTex2 = primitive._texture;
  assert.notEqual(atlasTex2, atlasTex1);
  assert.equal(atlasTex2.isDestroyed(), false);

  // 3. Hiding via set.show = false releases stale atlas texture immediately on repack
  //    even without another update() call.
  set.show = false;
  iconAtlas.slot('hal1702-c.png', 32, {});
  assert.equal(
    atlasTex2.isDestroyed(),
    true,
    'hidden primitive releases stale atlas texture on repack',
  );
  set.show = true;
  primitive.update(makeFrameState([]));
  const atlasTex3 = primitive._texture;
  assert.ok(atlasTex3 && !atlasTex3.isDestroyed());

  // 4a. Same-tick hide -> offscreen height-query pass -> show (query.js) must NOT tear down resources.
  primitive.show = false;
  const offscreenFrame = makeFrameState([]);
  offscreenFrame.passes = {
    render: true,
    pick: false,
    depth: false,
    offscreen: true,
  };
  primitive.update(offscreenFrame);
  assert.equal(
    atlasTex3.isDestroyed(),
    false,
    'same-tick offscreen height query keeps atlas texture alive',
  );
  assert.equal(
    vao1.isDestroyed(),
    false,
    'same-tick offscreen height query keeps VAO alive',
  );
  assert.equal(
    extrasTex1.isDestroyed(),
    false,
    'same-tick offscreen height query keeps extras texture alive',
  );
  assert.equal(
    iconAtlas.canvas,
    null,
    'the backing canvas went once the one set holding the atlas uploaded it',
  );
  primitive.show = true;

  // 4b. Hiding primitive on a real render pass destroys atlas texture, VAO, buffers, extras, and frees backing canvas.
  primitive.show = false;
  primitive.update(makeFrameState([]));
  assert.equal(
    atlasTex3.isDestroyed(),
    true,
    'atlas texture destroyed on hidden render pass',
  );
  assert.equal(vao1.isDestroyed(), true, 'VAO destroyed on hidden render pass');
  assert.equal(
    extrasTex1.isDestroyed(),
    true,
    'extras texture destroyed on hidden render pass',
  );
  assert.equal(primitive._vertexArray, null);
  assert.equal(primitive._extras, null);
  assert.equal(
    primitive._commands[0].vertexArray,
    undefined,
    'command detached from destroyed VAO',
  );
  assert.equal(
    iconAtlas.canvas,
    null,
    'backing canvas freed when no primitive is active',
  );

  // 5. Toggling back ON cleanly repacks atlas, re-allocates VAO/extras, and draws again.
  primitive.show = true;
  const cmds3 = [];
  primitive.update(makeFrameState(cmds3));
  assert.equal(cmds3.length, 2, 'renders cleanly after OFF -> ON toggle');
  const atlasTex4 = primitive._texture;
  const extrasTex2 = primitive._extras;
  const vao2 = primitive._vertexArray;
  assert.ok(atlasTex4 && !atlasTex4.isDestroyed());
  assert.ok(extrasTex2 && !extrasTex2.isDestroyed());
  assert.ok(vao2 && !vao2.isDestroyed());
  assert.equal(primitive._commands[0].vertexArray, vao2);
  assert.equal(
    iconAtlas.canvas,
    null,
    'backing canvas drawn again for the upload, and let go after it',
  );

  // 6. Clearing the set (count -> 0) releases GPU resources on update and recovers on re-populate.
  set.clear();
  const cmds4 = [];
  primitive.update(makeFrameState(cmds4));
  assert.equal(cmds4.length, 0);
  assert.equal(
    atlasTex4.isDestroyed(),
    true,
    'atlas texture released when empty',
  );
  assert.equal(vao2.isDestroyed(), true, 'VAO released when empty');
  assert.equal(extrasTex2.isDestroyed(), true, 'extras released when empty');
  assert.equal(iconAtlas.canvas, null, 'backing canvas freed when empty');

  const row2 = set.add('r2');
  set.setShown(row2, true);
  set.setImage(row2, slotB, slotB);
  writeHoldSegment(
    set.segments,
    row2,
    Cesium.Cartesian3.fromDegrees(1, 1, 1000),
    0,
  );
  const cmds5 = [];
  primitive.update(makeFrameState(cmds5));
  assert.equal(cmds5.length, 2, 're-populating after clear renders cleanly');
  const atlasTex5 = primitive._texture;
  const extrasTex3 = primitive._extras;
  const vao3 = primitive._vertexArray;
  assert.ok(atlasTex5 && !atlasTex5.isDestroyed());
  assert.ok(extrasTex3 && !extrasTex3.isDestroyed());
  assert.ok(vao3 && !vao3.isDestroyed());

  // 6b. Forty images placed between frames make one atlas texture.
  const texturesBeforeBurst = createdTextures.length;
  for (let i = 0; i < 40; i++) iconAtlas.slot(`atlas-burst-${i}.png`, 32, {});
  primitive.update(makeFrameState([]));
  assert.equal(
    createdTextures.length - texturesBeforeBurst,
    1,
    'one atlas texture for the burst',
  );
  assert.equal(atlasTex5.isDestroyed(), true);
  const atlasTex6 = primitive._texture;
  assert.ok(atlasTex6 && !atlasTex6.isDestroyed());

  // 7. Destroy cleans up every GL texture, buffer, VAO, pickId, and backing canvas.
  primitive.destroy();
  assert.equal(atlasTex6.isDestroyed(), true);
  assert.equal(extrasTex3.isDestroyed(), true);
  assert.equal(vao3.isDestroyed(), true);
  assert.equal(
    deletedTextures.size,
    createdTextures.length,
    'every WebGL texture deleted',
  );
  assert.equal(
    deletedBuffers.size,
    createdBuffers.length,
    'every WebGL buffer deleted',
  );
  assert.equal(deletedVaos.size, createdVaos.length, 'every WebGL VAO deleted');
  assert.ok(
    createdPickIds.every((p) => p.destroyed),
    'every pickId destroyed',
  );
  assert.equal(iconAtlas.canvas, null);
});

test('the atlas canvas goes once every set holds the current version, drawn again (the same, at that version) only for a change or a new context: one upload a context and change', (t) => {
  // A canvas whose cells record what is drawn where; another one drawn into
  // it copies its cells (one to one, or the one at `sx,sy`).
  let backingsMade = 0;
  class Canvas {
    constructor(width, height) {
      this.width = width;
      this.height = height;
      this.cells = new Map();
      if (width >= 1024) backingsMade += 1;
    }
    getContext() {
      return {
        clearRect: () => this.cells.clear(),
        drawImage: (image, ...at) => {
          if (at.length === 8) {
            const cell = image.cells.get(`${at[0]},${at[1]}`);
            assert.ok(cell, 'a drawn cell copied');
            this.cells.set(`${at[4]},${at[5]}`, cell);
            return;
          }
          const [x, y, w] = at;
          this.cells.set(
            `${x},${y}`,
            image instanceof Canvas ? image.cells.get('0,0') : { image, w },
          );
        },
      };
    }
  }
  const gpu = fakeGpu(t, Canvas);
  const pending = [];
  const savedImage = globalThis.Image;
  globalThis.Image = class {
    set src(url) {
      this.url = url;
      pending.push(this);
    }
  };
  t.after(() => {
    if (savedImage === undefined) delete globalThis.Image;
    else globalThis.Image = savedImage;
  });
  const slot = iconAtlas.slot('release-a.png', 32, {});
  const setOf = (id) => {
    const set = createIconSet({ capacity: 2 });
    const row = set.add(id);
    set.setShown(row, true);
    set.setImage(row, slot, slot);
    writeHoldSegment(
      set.segments,
      row,
      Cesium.Cartesian3.fromDegrees(0, 0, 1000),
      0,
    );
    return set;
  };
  const renderTime = () => Cesium.JulianDate.now();
  const contextA = gpu.makeContext('a');
  const contextB = gpu.makeContext('b');
  const primitives = [
    [new IconSetPrimitive({ set: setOf('p1'), renderTime }), contextA],
    [new IconSetPrimitive({ set: setOf('p2'), renderTime }), contextA],
    [new IconSetPrimitive({ set: setOf('p3'), renderTime }), contextB],
  ];
  const frame = (list = primitives) => {
    for (const [primitive, context] of list)
      primitive.update(gpu.makeFrameState([], context));
  };
  const allAtCurrent = () =>
    primitives.every(
      ([primitive]) =>
        primitive._atlasVersion === iconAtlas.version && primitive._texture,
    );
  /** Uploads and canvases a step makes, and the version it leaves. */
  const step = (run) => {
    const uploads = gpu.uploads.length;
    const backings = backingsMade;
    const version = iconAtlas.version;
    run();
    assert.deepEqual(
      gpu.mipmaps,
      gpu.uploads.map((upload) => upload.texture),
      'one bounded mip chain per upload, none on steady frames',
    );
    return {
      uploads: gpu.uploads.slice(uploads),
      backings: backingsMade - backings,
      versions: iconAtlas.version - version,
    };
  };
  const sameAcrossContexts = (uploads) => {
    for (const upload of uploads)
      assert.deepEqual(upload.cells, uploads[0].cells, 'one image a version');
  };

  // Three sets in two contexts: one upload a context, then the canvas goes.
  let made = step(() => frame());
  assert.deepEqual(
    made.uploads.map((upload) => upload.context),
    ['a', 'b'],
  );
  sameAcrossContexts(made.uploads);
  for (const { texture, premultiply } of made.uploads) {
    const gl = contextA._gl;
    assert.equal(premultiply, true);
    assert.equal(
      texture[gl.TEXTURE_MIN_FILTER],
      Cesium.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
    );
    assert.equal(
      texture[gl.TEXTURE_MAG_FILTER],
      Cesium.TextureMagnificationFilter.LINEAR,
    );
  }
  assert.ok(allAtCurrent());
  assert.equal(iconAtlas.canvas, null, 'let go once all have uploaded');

  // Nothing changed: nothing drawn, nothing uploaded, no version.
  made = step(() => {
    frame();
    frame();
    frame();
  });
  assert.deepEqual(made, { uploads: [], backings: 0, versions: 0 });

  // A source given while released: drawn then (one version), uploaded once
  // a context, let go again.
  let textures = primitives.map(([primitive]) => primitive._texture);
  made = step(() => iconAtlas.slot('release-b.png', 32, {}));
  assert.equal(made.versions, 1);
  assert.equal(made.backings, 1);
  made = step(() => frame());
  assert.equal(made.uploads.length, 2);
  assert.equal(made.backings, 0, 'the canvas it was drawn into');
  assert.equal(made.versions, 0);
  sameAcrossContexts(made.uploads);
  assert.ok(allAtCurrent());
  primitives.forEach(([primitive], i) => {
    assert.notEqual(primitive._texture, textures[i]);
    assert.equal(textures[i].isDestroyed(), true);
  });
  assert.equal(iconAtlas.canvas, null);

  // An image loaded while released: its load is the version; the next frame
  // draws the canvas whole once, uploads once a context and lets it go.
  const loadedSlot = iconAtlas.slot('release-c.png', 32);
  const [image] = pending.splice(0);
  made = step(() => image.onload());
  assert.deepEqual(made, { uploads: [], backings: 0, versions: 1 });
  assert.equal(iconAtlas.ready(loadedSlot), true);
  made = step(() => frame());
  assert.equal(made.uploads.length, 2);
  assert.equal(made.backings, 1, 'drawn whole again, once');
  assert.equal(made.versions, 0);
  sameAcrossContexts(made.uploads);
  const current = made.uploads[0].cells;
  assert.equal(current.size, iconAtlas.size, 'every image drawn');
  assert.ok(allAtCurrent());
  assert.equal(iconAtlas.canvas, null);
  made = step(() => frame());
  assert.deepEqual(made, { uploads: [], backings: 0, versions: 0 });

  // A set joining a context that holds the version: its texture, no canvas.
  const joining = [
    new IconSetPrimitive({ set: setOf('p4'), renderTime }),
    contextA,
  ];
  made = step(() => frame([joining]));
  assert.deepEqual(made, { uploads: [], backings: 0, versions: 0 });
  assert.equal(joining[0]._texture, primitives[0][0]._texture);
  primitives.push(joining);

  // A new context: the canvas drawn again for it, the same pixels at the
  // same version, uploaded there alone; the others upload nothing.
  textures = primitives.map(([primitive]) => primitive._texture);
  const newContext = [
    new IconSetPrimitive({ set: setOf('p5'), renderTime }),
    gpu.makeContext('c'),
  ];
  made = step(() => frame([newContext]));
  assert.equal(made.backings, 1);
  assert.equal(made.versions, 0);
  assert.deepEqual(
    made.uploads.map((upload) => upload.context),
    ['c'],
  );
  assert.deepEqual(made.uploads[0].cells, current, 'the same pixels');
  primitives.push(newContext);
  made = step(() => frame());
  assert.deepEqual(made, { uploads: [], backings: 0, versions: 0 });
  textures.forEach((texture, i) =>
    assert.equal(primitives[i][0]._texture, texture),
  );
  assert.ok(allAtCurrent());
  assert.equal(iconAtlas.canvas, null);

  // A set behind the current version keeps the canvas until it uploads.
  iconAtlas.slot('release-d.png', 32, {});
  made = step(() => frame(primitives.slice(0, 2)));
  assert.equal(made.uploads.length, 1);
  assert.notEqual(iconAtlas.canvas, null, 'kept for the sets still behind');
  made = step(() => frame());
  assert.deepEqual(
    made.uploads.map((upload) => upload.context),
    ['b', 'c'],
  );
  assert.equal(made.backings, 0);
  assert.equal(iconAtlas.canvas, null);

  for (const [primitive] of primitives) primitive.destroy();
  assert.equal(iconAtlas.canvas, null);
});

test('radialBoundsPaddingPx and orbital auto-expansion enclose GEO and HEO shells at tilted 173,800 km altitude and restore the Earth floor on reset', () => {
  const set = createIconSet();
  const row = set.add('geo');
  let maxRadiusSq = 0;
  const { primitive } = commandsOf({
    set,
    radialBoundsPaddingPx: () => 20,
    maxRadiusSquared: () => maxRadiusSq,
    translucent: () => true,
  });
  primitive._syncAtlas =
    primitive._syncViews =
    primitive._syncCamera =
      () => {};
  primitive._allocate = primitive._upload = () => {};
  primitive._texture = {};

  // An orbital set without explicit radialBoundsPaddingPx still auto-expands
  // whenever rows exceed EARTH_BOUNDS (6,500 km), while surface rows keep EARTH_BOUNDS.
  let autoMaxRadiusSq = 0;
  const autoSet = createIconSet();
  const autoRow = autoSet.add('auto-geo');
  const { primitive: autoPrimitive } = commandsOf({
    set: autoSet,
    maxRadiusSquared: () => autoMaxRadiusSq,
    translucent: () => true,
  });
  autoPrimitive._syncAtlas =
    autoPrimitive._syncViews =
    autoPrimitive._syncCamera =
      () => {};
  autoPrimitive._allocate = autoPrimitive._upload = () => {};
  autoPrimitive._texture = {};

  // Tilted camera at 173,800 km altitude (~180,178 km from Earth centre).
  const camDist = 173_800_000 + 6_378_137;
  const eye = new Cesium.Cartesian3(camDist, 0, 0);
  // Tilted ~12 degrees off nadir toward the limb.
  const direction = Cesium.Cartesian3.normalize(
    new Cesium.Cartesian3(-Math.cos(0.21), Math.sin(0.21), 0),
    new Cesium.Cartesian3(),
  );
  const camera = {
    positionWC: eye,
    getPixelSize(sphere, width, height) {
      const dist = Math.max(
        1,
        Cesium.Cartesian3.distance(eye, sphere.center) - sphere.radius,
      );
      return (2 * dist * Math.tan(Math.PI / 6)) / Math.min(width, height);
    },
  };
  const context = {
    defaultTexture: {},
    drawingBufferWidth: 1280,
    drawingBufferHeight: 800,
  };

  for (const orbitalRadius of [42_164_000, 90_000_000]) {
    const farPoint = new Cesium.Cartesian3(-orbitalRadius, 0, 0);
    writeHoldSegment(set.segments, row, farPoint, 0);
    writeHoldSegment(autoSet.segments, autoRow, farPoint, 0);
    maxRadiusSq = orbitalRadius * orbitalRadius;
    autoMaxRadiusSq = orbitalRadius * orbitalRadius;

    for (const target of [primitive, autoPrimitive]) {
      for (const pick of [false, true]) {
        const commandList = [];
        target.update({
          context,
          camera,
          passes: { render: !pick, pick },
          commandList,
          useLogDepth: true,
          mode: Cesium.SceneMode.SCENE3D,
        });
        assert.equal(commandList.length, 1);
        const bounds = commandList[0].boundingVolume;
        assert.deepEqual(bounds.center, Cesium.Cartesian3.ZERO);
        assert.ok(
          bounds.radius > orbitalRadius,
          `radius ${bounds.radius} must exceed orbital shell ${orbitalRadius} (pick=${pick})`,
        );
        // Verify the far side of the orbital ring stays inside the depth interval.
        const interval = bounds.computePlaneDistances(eye, direction);
        const farDepth = Cesium.Cartesian3.dot(
          Cesium.Cartesian3.subtract(farPoint, eye, new Cesium.Cartesian3()),
          direction,
        );
        assert.ok(
          farDepth < interval.stop,
          `far orbital point depth ${farDepth} must be inside frustum stop ${interval.stop}`,
        );
      }
    }
  }

  // Resetting maxRadiusSquared restores the 6,500 km Earth floor.
  maxRadiusSq = 0;
  const resetCommands = [];
  primitive.update({
    context,
    camera,
    passes: { render: true, pick: false },
    commandList: resetCommands,
    useLogDepth: true,
    mode: Cesium.SceneMode.SCENE3D,
  });
  assert.equal(resetCommands.length, 1);
  assert.equal(resetCommands[0].boundingVolume.radius, 6_500_000);

  // Surface rows without radialBoundsPaddingPx stay on EARTH_BOUNDS (6,500 km).
  autoMaxRadiusSq = 6_390_000 * 6_390_000;
  const surfCommands = [];
  autoPrimitive.update({
    context,
    camera,
    passes: { render: true, pick: false },
    commandList: surfCommands,
    useLogDepth: true,
    mode: Cesium.SceneMode.SCENE3D,
  });
  assert.equal(surfCommands.length, 1);
  assert.equal(surfCommands[0].boundingVolume.radius, 6_500_000);

  primitive.destroy();
  autoPrimitive.destroy();
});
