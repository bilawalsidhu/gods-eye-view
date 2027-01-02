import { test } from 'node:test';
import assert from 'node:assert/strict';
import fs from 'node:fs';
import path from 'node:path';
import { createRequire } from 'node:module';
import { fileURLToPath } from 'node:url';
import * as Cesium from 'cesium';
import {
  atEndOfTick,
  billboardLoadError,
  bufferGl,
  bufferTarget,
  cameraFlightActive,
  capGeometryWorkers,
  commandExtents,
  creditDisplayContents,
  customShaderTexture,
  defaultView,
  dropFailedBuildError,
  environmentMapSettled,
  failedBuildIn,
  forgetWheelMovements,
  globeTilesDrawn,
  lastRenderTime,
  lastSeenCamera,
  materialReadImage,
  materialTexture,
  onEngineWorkCompleted,
  orderedGroundLayers,
  pickOffscreenView,
  renderPending,
  rewriteLoadedGeometry,
  setBufferGl,
  stopCameraCoasts,
  surfaceHeight,
  trimGlobeTiles,
  TILE_CONTENT_STATE,
  tileContentState,
  tilesetTileLists,
  tileTouchedFrame,
  unloadExternalTileset,
  unloadFailedTiles,
  updateCameraChanged,
  webglContext,
} from './internals.js';

const ROOT = path.resolve(
  path.dirname(fileURLToPath(import.meta.url)),
  '..',
  '..',
  '..',
);
const require = createRequire(import.meta.url);
const packageSource = (name) =>
  path.join(path.dirname(require.resolve(`${name}/package.json`)), 'Source');
const ENGINE = packageSource('@cesium/engine');
const WIDGETS = packageSource('@cesium/widgets');

test('every private field the app reaches is still declared by the installed Cesium', () => {
  const fields = [
    [ENGINE, 'Scene/Scene.js', '_defaultView'],
    [ENGINE, 'Scene/Scene.js', '_picking'],
    [ENGINE, 'Scene/Picking.js', '_pickOffscreenView'],
    [ENGINE, 'Scene/View.js', '_commandExtents'],
    [ENGINE, 'Widget/CesiumWidget.js', '_renderLoopRunning'],
    [ENGINE, 'Core/Event.js', '_listeners'],
    [ENGINE, 'Core/Event.js', '_toAdd'],
    [ENGINE, 'Core/Event.js', '_toRemove'],
    [ENGINE, 'Core/Event.js', '_invokingListeners'],
    [WIDGETS, 'Viewer/Viewer.js', '_cesiumWidget'],
    [ENGINE, 'Renderer/Context.js', '_gl'],
    [ENGINE, 'Scene/Scene.js', '_environmentState'],
    [ENGINE, 'Renderer/Framebuffer.js', '_framebuffer'],
    [ENGINE, 'Renderer/Texture.js', '_texture'],
    [ENGINE, 'Renderer/Buffer.js', '_gl'],
    [ENGINE, 'Renderer/Buffer.js', '_bufferTarget'],
    [ENGINE, 'Scene/Camera.js', '_currentFlight'],
    [ENGINE, 'Widget/CesiumWidget.js', '_entityView'],
    [ENGINE, 'Scene/Scene.js', '_renderRequested'],
    [ENGINE, 'Scene/Scene.js', '_logDepthBufferDirty'],
    [ENGINE, 'Scene/Scene.js', '_hdrDirty'],
    [ENGINE, 'Scene/Scene.js', '_lastRenderTime'],
    [ENGINE, 'Scene/Scene.js', '_view'],
    [ENGINE, 'Scene/View.js', '_cameraClone'],
    [ENGINE, 'Scene/Scene.js', '_frameState'],
    [ENGINE, 'Scene/Globe.js', '_surface'],
    [ENGINE, 'Scene/Globe.js', '_surfaceShaderSet'],
    [ENGINE, 'Scene/GlobeSurfaceShaderSet.js', '_shadersByTexturesFlags'],
    [ENGINE, 'Scene/Sun.js', '_commands'],
    [ENGINE, 'Scene/Moon.js', '_ellipsoidPrimitive'],
    [ENGINE, 'Scene/QuadtreePrimitive.js', '_tilesToRender'],
    [ENGINE, 'Scene/QuadtreePrimitive.js', '_tileReplacementQueue'],
    [ENGINE, 'Scene/CreditDisplay.js', '_staticCredits'],
    [ENGINE, 'Scene/CreditDisplay.js', '_currentFrameCredits'],
    [ENGINE, 'Scene/CreditDisplay.js', '_currentCesiumCredit'],
    [ENGINE, 'Scene/Scene.js', '_globeHeight'],
    [ENGINE, 'Scene/Scene.js', '_globeHeightDirty'],
    [ENGINE, 'Scene/Cesium3DTileset.js', '_addHeightCallbacks'],
    [ENGINE, 'Scene/Cesium3DTileset.js', '_selectedTiles'],
    [ENGINE, 'Scene/Material.js', '_textures'],
    [ENGINE, 'Scene/Cesium3DTile.js', '_contentState'],
    [ENGINE, 'Scene/Cesium3DTile.js', '_touchedFrame'],
    [ENGINE, 'Scene/Cesium3DTile.js', '_content'],
    [ENGINE, 'Scene/Cesium3DTileset.js', '_requestedTilesInFlight'],
    [ENGINE, 'Scene/Cesium3DTileset.js', '_processingQueue'],
    [ENGINE, 'Scene/Cesium3DTileset.js', '_requestedTiles'],
    [ENGINE, 'Scene/Cesium3DTileset.js', '_selectedTiles'],
    [ENGINE, 'Scene/Cesium3DTileset.js', '_selectedTilesToStyle'],
    [ENGINE, 'Scene/Cesium3DTileset.js', '_emptyTiles'],
    [ENGINE, 'Scene/Model/CustomShader.js', '_textureManager'],
    [ENGINE, 'Scene/Primitive.js', '_state'],
    [ENGINE, 'Scene/Primitive.js', '_error'],
    [ENGINE, 'Scene/Primitive.js', '_instanceBoundingSpheres'],
    [ENGINE, 'Scene/Primitive.js', '_instanceBoundingSpheresCV'],
    [ENGINE, 'Scene/Primitive.js', '_va'],
    [ENGINE, 'Scene/Primitive.js', '_attributeLocations'],
    [ENGINE, 'Scene/Primitive.js', '_boundingSpheres'],
    [ENGINE, 'Scene/Primitive.js', '_boundingSphereWC'],
    [ENGINE, 'Scene/Primitive.js', '_boundingSphereCV'],
    [ENGINE, 'Scene/Primitive.js', '_boundingSphere2D'],
    [ENGINE, 'Scene/Primitive.js', '_boundingSphereMorph'],
    [ENGINE, 'Scene/GroundPrimitive.js', '_primitive'],
    [ENGINE, 'Scene/GroundPrimitive.js', '_boundingSpheresKeys'],
    [ENGINE, 'Scene/GroundPrimitive.js', '_boundingSpheres'],
    [ENGINE, 'Scene/GroundPolylinePrimitive.js', '_primitive'],
    [ENGINE, 'Scene/ClassificationPrimitive.js', '_primitive'],
    [ENGINE, 'Scene/OrderedGroundPrimitiveCollection.js', '_collectionsArray'],
    [ENGINE, 'Scene/Material.js', '_texturePaths'],
    [ENGINE, 'Scene/Material.js', '_loadedImages'],
    [ENGINE, 'Core/TaskProcessor.js', '_workerPath'],
    [ENGINE, 'Scene/ScreenSpaceCameraController.js', '_aggregator'],
    [
      ENGINE,
      'Scene/ScreenSpaceCameraController.js',
      '_lastInertiaZoomMovement',
    ],
    [
      ENGINE,
      'Scene/ScreenSpaceCameraController.js',
      '_lastInertiaSpinMovement',
    ],
    [
      ENGINE,
      'Scene/ScreenSpaceCameraController.js',
      '_lastInertiaTranslateMovement',
    ],
    [
      ENGINE,
      'Scene/ScreenSpaceCameraController.js',
      '_lastInertiaTiltMovement',
    ],
    [ENGINE, 'Scene/CameraEventAggregator.js', '_lastMovement'],
    [ENGINE, 'Scene/CameraEventAggregator.js', '_update'],
    [ENGINE, 'Scene/DynamicEnvironmentMapManager.js', '_shouldReset'],
    [ENGINE, 'Scene/DynamicEnvironmentMapManager.js', '_radianceMapDirty'],
    [ENGINE, 'Scene/DynamicEnvironmentMapManager.js', '_radianceCommandsDirty'],
    [
      ENGINE,
      'Scene/DynamicEnvironmentMapManager.js',
      '_convolutionsCommandsDirty',
    ],
    [
      ENGINE,
      'Scene/DynamicEnvironmentMapManager.js',
      '_irradianceCommandDirty',
    ],
    [
      ENGINE,
      'Scene/DynamicEnvironmentMapManager.js',
      '_irradianceTextureDirty',
    ],
    [
      ENGINE,
      'Scene/DynamicEnvironmentMapManager.js',
      '_sphericalHarmonicCoefficientsDirty',
    ],
    [
      ENGINE,
      'Scene/DynamicEnvironmentMapManager.js',
      '_shouldRegenerateShaders',
    ],
    [
      ENGINE,
      'Scene/DynamicEnvironmentMapManager.js',
      '_radianceMapComputeCommands',
    ],
    [
      ENGINE,
      'Scene/DynamicEnvironmentMapManager.js',
      '_convolutionComputeCommands',
    ],
    [
      ENGINE,
      'Scene/DynamicEnvironmentMapManager.js',
      '_irradianceComputeCommand',
    ],
  ];
  const missing = fields.filter(
    ([root, file, field]) =>
      !new RegExp(`this\\.${field}\\s*=`).test(
        fs.readFileSync(path.join(root, file), 'utf8'),
      ),
  );
  assert.deepEqual(missing, []);
  // What `stopCameraCoasts` and `forgetWheelMovements` lean on: a coast
  // runs only while its state is enabled, and replays only a valid last
  // movement, keyed by event type and modifier.
  const controllerSource = fs.readFileSync(
    path.join(ENGINE, 'Scene/ScreenSpaceCameraController.js'),
    'utf8',
  );
  assert.match(controllerSource, /!movementState\.inertiaEnabled/);
  const aggregatorSource = fs.readFileSync(
    path.join(ENGINE, 'Scene/CameraEventAggregator.js'),
    'utf8',
  );
  assert.match(aggregatorSource, /if \(lastMovement\.valid\) \{/);
  assert.match(aggregatorSource, /return !this\._update\[key\];/);
  assert.match(aggregatorSource, /update\[key\] = false;/);
  assert.match(aggregatorSource, /key \+= `\+\$\{modifier\}`/);
  assert.match(
    fs.readFileSync(path.join(ENGINE, 'Scene/Scene.js'), 'utf8'),
    /\nScene\.prototype\.getHeight = function \(cartographic, heightReference\)/,
  );
  const camera = fs.readFileSync(path.join(ENGINE, 'Scene/Camera.js'), 'utf8');
  assert.match(camera, /Camera\.prototype\._updateCameraChanged = function/);
  const billboard = fs.readFileSync(
    path.join(ENGINE, 'Scene/Billboard.js'),
    'utf8',
  );
  assert.match(billboard, /\n {2}loadError: \{/, 'Billboard#loadError');
  const read = (file) => fs.readFileSync(path.join(ENGINE, file), 'utf8');
  assert.match(
    read('Core/RequestScheduler.js'),
    /\nRequestScheduler\.requestCompletedEvent = /,
  );
  assert.match(
    read('Core/TaskProcessor.js'),
    /\nTaskProcessor\.taskCompletedEvent = /,
  );
  // What `capGeometryWorkers` relies on: a processor starts its worker in
  // `scheduleTask`, and `Primitive.js` makes its `createGeometry` processors
  // with no task limit.
  assert.match(
    read('Core/TaskProcessor.js'),
    /TaskProcessor\.prototype\.scheduleTask = function \([^)]*\) \{\s*if \(!defined\(this\._worker\)\) \{\s*this\._worker = createWorker\(this\._workerPath\);/,
  );
  assert.match(
    read('Scene/Primitive.js'),
    /new TaskProcessor\("createGeometry"\)/,
  );
  assert.match(read('Scene/FrameState.js'), /this\.afterRender = \[\]/);
  // A failed worker task raises its error, a done one nothing
  // (`onEngineTask`).
  assert.match(
    read('Core/TaskProcessor.js'),
    /taskCompletedEvent\.raiseEvent\(error\);\s*reject\(error\);\s*\} else \{\s*taskCompletedEvent\.raiseEvent\(\);/,
    'TaskProcessor raises the error of a failed task',
  );
  // A failed build's error is thrown before the FAILED state returns early,
  // so dropping the error leaves a FAILED Primitive drawing nothing
  // (`failedBuildIn`, `dropFailedBuildError`).
  assert.match(
    read('Scene/Primitive.js'),
    /if \(defined\(this\._error\)\) \{\s*throw this\._error;\s*\}[\s\S]{0,300}?if \(this\._state === PrimitiveState\.FAILED\) \{\s*return;\s*\}/,
    'Primitive#update throws a failed build error, then returns for FAILED',
  );
  assert.match(
    read('Scene/Cesium3DTileContentState.js'),
    /UNLOADED: 0,[^\n]*\n\s*LOADING: 1,[^\n]*\n\s*PROCESSING: 2,[^\n]*\n\s*READY: 3,[^\n]*\n\s*EXPIRED: 4,[^\n]*\n\s*FAILED: 5,/,
  );
  // A material takes a texture handed to a uniform only as it updates,
  // destroying the one it held: one handed over and replaced first is
  // no one's (`materialTexture`, draw.js's `dropPendingTexture`).
  assert.match(
    read('Scene/Material.js'),
    /uniformValue instanceof Texture && uniformValue !== texture\) \{[\s\S]{0,200}?tmp\.destroy\(\);[\s\S]{0,40}?material\._textures\[uniformId\] = uniformValue;/,
    'Material takes a uniform texture on update',
  );
  // What makes them matter: each completion redraws the scene.
  const scene = read('Scene/Scene.js');
  // Every tick empties the after-render queue, outside its draw.
  const render = scene.slice(
    scene.indexOf('Scene.prototype.render = function'),
  );
  const body = render.slice(0, render.indexOf('\n};'));
  assert.match(
    body,
    /\n {2}callAfterRenderFunctions\(this\);\n/,
    'callAfterRenderFunctions runs at the top level of Scene#render',
  );
  for (const event of [
    'RequestScheduler.requestCompletedEvent',
    'TaskProcessor.taskCompletedEvent',
  ])
    assert.match(
      scene,
      new RegExp(
        `${event.replace('.', '\\.')}\\.addEventListener\\(\\s*requestRenderAfterFrame\\(this\\)`,
      ),
      event,
    );
});

test('the helpers read and write exactly those fields', () => {
  const bufferContext = {};
  const buffer = { _gl: bufferContext, _bufferTarget: 0x8892 };
  assert.equal(bufferGl(buffer), bufferContext);
  assert.equal(bufferTarget(buffer), 0x8892);
  const other = {};
  setBufferGl(buffer, other);
  assert.equal(buffer._gl, other);
  const view = { _commandExtents: [{ command: {} }] };
  assert.equal(defaultView({ _defaultView: view }), view);
  assert.equal(
    pickOffscreenView({ _picking: { _pickOffscreenView: view } }),
    view,
  );
  assert.equal(commandExtents(view), view._commandExtents);
  assert.deepEqual(commandExtents(undefined), []);
  assert.equal(renderPending({}), false);
  assert.equal(renderPending({ _renderRequested: true }), true);
  assert.equal(renderPending({ _hdrDirty: true }), true);
  assert.equal(renderPending({ _logDepthBufferDirty: true }), true);
  const lighting = (fields = {}) => ({
    enabled: true,
    shouldUpdate: true,
    _radianceMapComputeCommands: new Array(6),
    _convolutionComputeCommands: new Array(36),
    ...fields,
  });
  assert.equal(environmentMapSettled(lighting()), true);
  for (const field of [
    '_shouldReset',
    '_radianceMapDirty',
    '_radianceCommandsDirty',
    '_convolutionsCommandsDirty',
    '_irradianceCommandDirty',
    '_irradianceTextureDirty',
    '_sphericalHarmonicCoefficientsDirty',
    '_shouldRegenerateShaders',
  ])
    assert.equal(
      environmentMapSettled(lighting({ [field]: true })),
      false,
      field,
    );
  const queued = lighting();
  queued._convolutionComputeCommands[7] = {};
  assert.equal(environmentMapSettled(queued), false);
  assert.equal(
    environmentMapSettled(
      lighting({ _radianceMapComputeCommands: [undefined, {}] }),
    ),
    false,
  );
  assert.equal(
    environmentMapSettled(lighting({ _irradianceComputeCommand: {} })),
    false,
  );
  // One that cannot update never changes the lighting again.
  assert.equal(
    environmentMapSettled(lighting({ enabled: false, _shouldReset: true })),
    true,
  );
  assert.equal(
    environmentMapSettled(
      lighting({ shouldUpdate: false, _shouldReset: true }),
    ),
    true,
  );
  const time = {};
  assert.equal(lastRenderTime({ _lastRenderTime: time }), time);
  const clone = {};
  assert.equal(lastSeenCamera({ _view: { _cameraClone: clone } }), clone);
  assert.equal(lastSeenCamera({}), undefined);
  const texture = {};
  assert.equal(
    materialTexture({ _textures: { image: texture } }, 'image'),
    texture,
  );
  assert.equal(materialTexture({}, 'image'), undefined);
  const error = new Error('404');
  assert.equal(billboardLoadError({ loadError: error }), error);
  const gl = {};
  assert.equal(webglContext({ context: { _gl: gl } }), gl);
  assert.equal(cameraFlightActive({ _currentFlight: {} }), true);
  assert.equal(cameraFlightActive({ _currentFlight: undefined }), false);
  let checked = 0;
  updateCameraChanged({ _updateCameraChanged: () => (checked += 1) });
  assert.equal(checked, 1);
  const afterRender = [];
  const fn = () => {};
  atEndOfTick({ _frameState: { afterRender } }, fn);
  assert.deepEqual(afterRender, [fn]);
  const logo = {};
  const statics = [{}];
  const screen = [{ credit: {}, count: 1 }];
  const lightbox = [];
  assert.deepEqual(
    creditDisplayContents({
      _staticCredits: statics,
      _currentFrameCredits: {
        screenCredits: { values: screen },
        lightboxCredits: { values: lightbox },
      },
      _currentCesiumCredit: logo,
    }),
    { statics, screen, lightbox, logo },
  );
  assert.deepEqual(creditDisplayContents(undefined), {
    statics: [],
    screen: [],
    lightbox: [],
    logo: undefined,
  });
  const event = () => {
    const listeners = new Set();
    return {
      addEventListener(cb) {
        listeners.add(cb);
        return () => listeners.delete(cb);
      },
      raise: () => listeners.forEach((cb) => cb('ignored')),
    };
  };
  const RequestScheduler = { requestCompletedEvent: event() };
  const TaskProcessor = { taskCompletedEvent: event() };
  const calls = [];
  const off = onEngineWorkCompleted(
    { RequestScheduler, TaskProcessor },
    (...args) => calls.push(args),
  );
  RequestScheduler.requestCompletedEvent.raise();
  TaskProcessor.taskCompletedEvent.raise();
  assert.deepEqual(calls, [[], []]);
  off();
  TaskProcessor.taskCompletedEvent.raise();
  assert.equal(calls.length, 2);
});

test('capGeometryWorkers keeps primitive geometry to the first processors that take a task, which take the others’ tasks in turn', () => {
  // As Cesium's: a processor starts its worker with its first task.
  const started = [];
  function TaskProcessor(workerPath) {
    this._workerPath = workerPath;
  }
  TaskProcessor.prototype.scheduleTask = function (parameters, transferables) {
    if (!this._worker) {
      this._worker = {};
      started.push(this);
    }
    return { ranIn: this, parameters, transferables };
  };
  const geometry = Array.from(
    { length: 5 },
    () => new TaskProcessor('createGeometry'),
  );
  const combine = new TaskProcessor('combineGeometry');
  capGeometryWorkers({ TaskProcessor }, 2);

  const buffers = [new ArrayBuffer(8)];
  const runs = geometry.map((processor, i) =>
    processor.scheduleTask({ i }, buffers),
  );
  assert.deepEqual(
    runs.map((run) => geometry.indexOf(run.ranIn)),
    [0, 1, 0, 1, 0],
  );
  assert.deepEqual(
    runs.map((run) => run.parameters),
    [{ i: 0 }, { i: 1 }, { i: 2 }, { i: 3 }, { i: 4 }],
  );
  assert.ok(runs.every((run) => run.transferables === buffers));
  // Later tasks: the two keep their own, the others' still go to them.
  assert.equal(geometry[1].scheduleTask({}).ranIn, geometry[1]);
  assert.equal(geometry[4].scheduleTask({}).ranIn, geometry[1]);
  // Any other work keeps its own worker.
  assert.equal(combine.scheduleTask({}).ranIn, combine);
  assert.deepEqual(started, [geometry[0], geometry[1], combine]);
});

test('private Cesium fields are reached only through internals.js', () => {
  // A private field is one Cesium assigns as `this._name`. The app's own objects
  // use underscore fields too, and some share a name with one of Cesium's,
  // so a name the app itself defines (on `this`, a state object or as a key) is
  // the app's; any other `._name` from Cesium's set is a private Cesium read.
  const walk = (dir, filter) =>
    fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
      const full = path.join(dir, entry.name);
      if (entry.isDirectory()) return walk(full, filter);
      return filter(entry.name) ? [full] : [];
    });
  const cesiumPrivate = new Set();
  for (const file of [
    ...walk(ENGINE, (name) => name.endsWith('.js')),
    ...walk(WIDGETS, (name) => name.endsWith('.js')),
  ])
    for (const [, name] of fs
      .readFileSync(file, 'utf8')
      .matchAll(/this\._([A-Za-z]\w*)/g))
      cesiumPrivate.add(name);

  const INTERNALS = 'src/render/cesium/internals.js';
  const sources = walk(path.join(ROOT, 'src'), (name) =>
    /\.(js|vue)$/.test(name),
  )
    .map((file) => path.relative(ROOT, file).split(path.sep).join('/'))
    .filter((file) => file !== INTERNALS)
    .map((file) => [
      file,
      fs
        .readFileSync(path.join(ROOT, file), 'utf8')
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, ''),
    ]);
  const coreOwn = new Set();
  const definitions = [
    /\b(?:this|\w*[sS]tate|owner|self|parts|anno|entry|record|rec|cal|label|controller)\._([A-Za-z]\w*)\s*=(?!=)/g,
    /^\s*(?:static\s+)?(?:async\s+)?_([A-Za-z]\w*)\s*[(=:;]/gm,
    /[{,]\s*_([A-Za-z]\w*)\s*:/g,
  ];
  for (const [, code] of sources)
    for (const pattern of definitions)
      for (const [, name] of code.matchAll(pattern)) coreOwn.add(name);

  // A Cesium object's private field is flagged whatever the app names its own
  // fields: on a receiver that is a Cesium object, or by bracket access.
  const CESIUM_RECEIVER =
    /\b_?(?:viewer|scene|camera|globe|context|frameState|clustering|tileset|imageryProvider|terrainProvider|screenSpaceCameraController|cesiumWidget|imageryLayers|primitives|dataSources|entities|clock)\??\._([A-Za-z]\w*)\b/g;
  const BRACKET = /\[\s*['"`]_([A-Za-z]\w*)['"`]\s*\]/g;
  // Not Cesium's: vector-tile's own layer fields, read where tiles are decoded.
  const NOT_CESIUM = new Map([
    ['src/layers/streetLevel/tileMath.js', new Set(['features'])],
  ]);
  const offenders = [];
  for (const [file, code] of sources) {
    for (const [, name] of code.matchAll(/\._([A-Za-z]\w*)\b/g))
      if (
        cesiumPrivate.has(name) &&
        !coreOwn.has(name) &&
        !NOT_CESIUM.get(file)?.has(name)
      )
        offenders.push(`${file} ._${name}`);
    for (const pattern of [CESIUM_RECEIVER, BRACKET])
      for (const [, name] of code.matchAll(pattern))
        if (cesiumPrivate.has(name)) offenders.push(`${file} ._${name}`);
  }
  assert.deepEqual([...new Set(offenders)], []);
});

test('materialReadImage: an image is read once it is no longer queued for its texture', () => {
  const image = {};
  const material = {
    uniforms: { image },
    _texturePaths: {},
    _loadedImages: [],
  };
  assert.equal(materialReadImage(material, 'image'), false, 'not seen yet');
  material._texturePaths.image = image;
  material._loadedImages.push({ id: 'image', image });
  assert.equal(materialReadImage(material, 'image'), false, 'queued');
  material._loadedImages.length = 0;
  assert.equal(materialReadImage(material, 'image'), true);
  material.uniforms.image = {};
  assert.equal(materialReadImage(material, 'image'), false, 'a newer one');
});

test('rewriteLoadedGeometry writes geometry that fits over a loaded primitive, and nothing that does not', () => {
  const buffer = (bytes) => ({
    sizeInBytes: bytes,
    written: null,
    copyFromArrayView(view, offset) {
      assert.equal(offset, 0);
      this.written = Array.from(view);
    },
  });
  const position = buffer(24);
  const indexBuffer = buffer(6);
  const attributes = [{ index: 0, vertexBuffer: position }];
  const primitive = {
    _va: [
      {
        numberOfAttributes: 1,
        getAttribute: (k) => attributes[k],
        indexBuffer,
      },
    ],
    _attributeLocations: { position: 0 },
    _boundingSpheres: [new Cesium.BoundingSphere()],
    _boundingSphereWC: [new Cesium.BoundingSphere()],
    modelMatrix: Cesium.Matrix4.IDENTITY,
  };
  const combined = (values, indices) => ({
    geometries: [
      {
        attributes: { position: { values } },
        indices,
        boundingSphere: new Cesium.BoundingSphere(
          new Cesium.Cartesian3(1, 2, 3),
          4,
        ),
      },
    ],
    attributeLocations: { position: 0 },
    boundingSpheres: ['instance'],
    boundingSpheresCV: ['instanceCV'],
  });
  // More vertices than its buffer holds: nothing written.
  assert.equal(
    rewriteLoadedGeometry(
      primitive,
      combined(new Float32Array(9), new Uint16Array(3)),
      true,
      Cesium,
    ),
    false,
  );
  assert.equal(position.written, null);
  assert.equal(indexBuffer.written, null);
  assert.equal(primitive._instanceBoundingSpheres, undefined);
  // A fit: written, with its bounds.
  assert.equal(
    rewriteLoadedGeometry(
      primitive,
      combined(
        new Float32Array([1, 2, 3, 4, 5, 6]),
        new Uint16Array([0, 1, 1]),
      ),
      true,
      Cesium,
    ),
    true,
  );
  assert.deepEqual(position.written, [1, 2, 3, 4, 5, 6]);
  assert.deepEqual(indexBuffer.written, [0, 1, 1]);
  assert.deepEqual(primitive._instanceBoundingSpheres, ['instance']);
  assert.deepEqual(primitive._instanceBoundingSpheresCV, ['instanceCV']);
  const wc = primitive._boundingSphereWC[0];
  assert.deepEqual(
    [wc.center.x, wc.center.y, wc.center.z, wc.radius],
    [1, 2, 3, 4],
  );
  // Not loaded: false.
  assert.equal(
    rewriteLoadedGeometry({}, combined(new Float32Array(6)), true, Cesium),
    false,
  );
});

test('customShaderTexture reads the texture a custom shader made for a uniform', () => {
  const texture = {};
  const shader = {
    _textureManager: {
      getTexture: (name) => (name === 'u_a' ? texture : undefined),
    },
  };
  assert.equal(customShaderTexture(shader, 'u_a'), texture);
  assert.equal(customShaderTexture(shader, 'u_b'), undefined);
  assert.equal(customShaderTexture(undefined, 'u_a'), undefined);
});

test('trimGlobeTiles empties the globe cache of what the frame did not draw', () => {
  const trims = [];
  trimGlobeTiles({
    _surface: { _tileReplacementQueue: { trimTiles: (n) => trims.push(n) } },
  });
  trimGlobeTiles(undefined);
  assert.deepEqual(trims, [0]);
});

test('globeTilesDrawn reads the tiles the globe last drew', () => {
  const tiles = [{}];
  assert.equal(globeTilesDrawn({ _surface: { _tilesToRender: tiles } }), tiles);
  assert.deepEqual(globeTilesDrawn(undefined), []);
});

test('unloadFailedTiles puts only tiles that failed without content back to unloaded, at any depth', () => {
  const tile = (_contentState, ...children) => ({ _contentState, children });
  const deep = tile(5);
  const ready = tile(3, deep);
  const failed = tile(5);
  const loading = tile(1);
  // Its content was downloaded, and failed as Cesium processed it.
  const unprocessed = Object.assign(tile(5), { content: {} });
  const root = tile(3, ready, failed, loading, unprocessed);
  assert.equal(unloadFailedTiles({ root }), 2);
  assert.deepEqual(
    [root, ready, deep, failed, loading, unprocessed].map(
      (t) => t._contentState,
    ),
    [3, 3, 0, 0, 1, 5],
  );
});

test('the tile helpers read and write exactly those fields', () => {
  assert.deepEqual(TILE_CONTENT_STATE, {
    UNLOADED: 0,
    LOADING: 1,
    PROCESSING: 2,
    READY: 3,
    EXPIRED: 4,
    FAILED: 5,
  });
  assert.equal(tileContentState({ _contentState: 2 }), 2);
  assert.equal(tileTouchedFrame({ _touchedFrame: 7 }), 7);
  const lists = {
    _requestedTilesInFlight: [{}],
    _processingQueue: [{}],
    _requestedTiles: [{}],
    _selectedTiles: [{}],
    _selectedTilesToStyle: [{}],
    _emptyTiles: [{}],
  };
  assert.deepEqual(tilesetTileLists(lists), Object.values(lists));
  assert.deepEqual(tilesetTileLists({}), []);
  let destroyed = 0;
  const tile = {
    _content: { destroy: () => void (destroyed += 1) },
    _contentState: 3,
    hasTilesetContent: true,
    hasRenderableContent: false,
    children: [{}],
  };
  unloadExternalTileset(tile);
  assert.equal(destroyed, 1);
  assert.deepEqual(tile, {
    _content: undefined,
    _contentState: 0,
    hasTilesetContent: false,
    hasRenderableContent: true,
    children: [],
  });
});

test('Cesium keeps nested tilesets for good, and reloads a tile put back as before its tileset loaded', () => {
  const read = (file) => fs.readFileSync(path.join(ENGINE, file), 'utf8');
  const tile = read('Scene/Cesium3DTile.js');
  // Why pruning exists: unloading skips a tile without renderable content,
  // and only expired content destroys a subtree.
  assert.match(
    tile,
    /Cesium3DTile\.prototype\.unloadContent = function \(\) \{\s*if \(!this\.hasRenderableContent\) \{\s*return;/,
  );
  // A tile with a content address starts out as one with renderable content.
  assert.match(tile, /this\.hasRenderableContent = !hasEmptyContent;/);
  // Traversals request a tile with renderable content that is unloaded ...
  assert.match(
    tile,
    /hasUnloadedRenderableContent: \{\s*get: function \(\) \{\s*return this\.hasRenderableContent && this\.contentUnloaded;/,
  );
  // ... and a nested tileset loaded into it marks it again.
  assert.match(
    tile,
    /EXTERNAL_TILESET\) \{\s*tile\.hasTilesetContent = true;\s*tile\.hasRenderableContent = false;/,
  );
  // Only renderable content goes in the cache, which holds its tiles.
  assert.match(
    tile,
    /if \(!this\.hasTilesetContent && !this\.hasImplicitContent\) \{[\s\S]{0,700}?tileset\._cache\.add\(this\);/,
  );
  // A tile is touched in every traversal that loads, keeps or selects it.
  assert.match(
    read('Scene/Cesium3DTilesetTraversal.js'),
    /touchTile = function \(tile, frameState\) \{[\s\S]{0,200}?tile\._touchedFrame = frameState\.frameNumber;/,
  );
  // A tile no traversal reached holds frame 0, and the frame number wraps
  // from 15,000,000 to 1, never to 0.
  assert.match(tile, /this\._touchedFrame = 0;/);
  assert.match(
    read('Scene/Scene.js'),
    /CesiumMath\.incrementWrap\(\s*frameState\.frameNumber,\s*15000000\.0,\s*1\.0,\s*\)/,
  );
  const tileset = read('Scene/Cesium3DTileset.js');
  // A loaded nested tileset hangs under the tile that named it, counted.
  assert.match(tileset, /parentTile\.children\.push\(rootTile\);/);
  assert.match(tileset, /\+\+statistics\.numberOfTilesTotal;/);
  // Cesium's own subtree removal, which pruning does as it does.
  assert.match(
    tileset,
    /destroyTile\(tileset, tile\);\s*--tileset\._statistics\.numberOfTilesTotal;/,
  );
  assert.match(
    tileset,
    /\n {2}statistics: \{\s*get: function \(\) \{\s*return this\._statistics;/,
  );
  assert.match(
    tileset,
    /Cesium3DTileset\.prototype\.prePassesUpdate = function \(frameState\)/,
  );
});

test('failedBuildIn finds a failed build holding an error, inner ones too, and dropFailedBuildError clears it', () => {
  const error = { statusCode: undefined };
  const { FAILED, CREATING } = Cesium.PrimitiveState;
  const failed = new Cesium.Primitive();
  failed._state = FAILED;
  failed._error = error;
  assert.equal(failedBuildIn(failed, Cesium), failed);
  assert.equal(failedBuildIn({ _primitive: failed }, Cesium), failed);
  assert.equal(
    failedBuildIn({ _primitive: { _primitive: failed } }, Cesium),
    failed,
  );
  assert.equal(
    failedBuildIn({ _state: FAILED, _error: undefined }, Cesium),
    null,
  );
  assert.equal(
    failedBuildIn({ _state: CREATING, _error: error }, Cesium),
    null,
  );
  assert.equal(failedBuildIn(undefined, Cesium), null);
  assert.equal(dropFailedBuildError(failed), error);
  assert.equal(failed._error, undefined);
  assert.equal(failed._state, FAILED);
});

test('orderedGroundLayers lists the collections of an ordered ground collection', () => {
  const layers = [{}, {}];
  assert.equal(orderedGroundLayers({ _collectionsArray: layers }), layers);
  assert.deepEqual(orderedGroundLayers({}), []);
  assert.deepEqual(orderedGroundLayers(undefined), []);
});

test('camera coasts stop, and wheel movements are forgotten for every modifier', () => {
  const controller = {
    _lastInertiaZoomMovement: { inertiaEnabled: true },
    _lastInertiaSpinMovement: { inertiaEnabled: true },
    _lastInertiaTiltMovement: { inertiaEnabled: true },
    _aggregator: {
      _lastMovement: {
        1: { valid: true },
        '1+2': { valid: true },
        10: { valid: true },
        '0+1': { valid: true },
      },
      _update: { 1: false, '1+2': false, 10: false },
    },
  };
  stopCameraCoasts(controller);
  assert.equal(controller._lastInertiaZoomMovement.inertiaEnabled, false);
  assert.equal(controller._lastInertiaSpinMovement.inertiaEnabled, false);
  assert.equal(controller._lastInertiaTiltMovement.inertiaEnabled, false);
  forgetWheelMovements(controller, 1);
  const last = controller._aggregator._lastMovement;
  assert.deepEqual(
    [last[1].valid, last['1+2'].valid, last[10].valid, last['0+1'].valid],
    [false, false, true, true],
  );
  assert.deepEqual(controller._aggregator._update, {
    1: true,
    '1+2': true,
    10: false,
  });
  stopCameraCoasts(undefined);
  forgetWheelMovements({}, 1);
  assert.equal(surfaceHeight({ getHeight: (c, r) => c.h + r }, { h: 5 }, 2), 7);
  assert.equal(surfaceHeight({}, { h: 5 }), undefined);
});
