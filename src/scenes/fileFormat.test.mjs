// src/scenes/fileFormat.test.mjs — pluggable SceneDirector fileFormat hooks.
import '../testSupport/registerDom.mjs';
import '../testSupport/stubMgrs.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { SceneDirector } from './director.js';
import { stringifySceneDocument } from '../director/document.js';
import LayerPanelsView from '../ui/views/LayerPanelsView.vue';
import { applicationPinia } from '../ui/vueRuntime.js';

HTMLDialogElement.prototype.showModal ??= function () {
  this.open = true;
};

const VALID_PROJECT = {
  version: 6,
  scenes: [
    {
      id: 'imported-scene',
      title: 'Imported Scene',
      shots: [
        {
          id: 'imported-shot',
          title: 'First Shot',
          durationSec: 3,
          holdSec: 2,
          camera: { lat: 10, lon: 20, alt: 500, pitch: -45 },
        },
      ],
    },
  ],
};

function makeDirector(t, { fileFormat = null } = {}) {
  localStorage.clear();
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = applicationPinia();
  const app = createApp(LayerPanelsView).use(pinia);
  app.mount(host);
  const viewer = {
    canvas: document.createElement('canvas'),
    scene: {
      canvas: document.createElement('canvas'),
      requestRender() {},
    },
    camera: { cancelFlight() {} },
  };
  const styleManager = {
    subscribeCameraHandoff: () => () => {},
    getCameraState: () => ({
      lat: 1,
      lon: 2,
      alt: 300,
      heading: 0,
      pitch: -30,
      roll: 0,
    }),
  };
  const dataManager = {
    getAll: () => [],
    layers: new Map(),
    subscribeVisibilityRequests: () => () => {},
  };
  const director = new SceneDirector(viewer, styleManager, dataManager, {
    fileFormat,
  });
  t.after(async () => {
    await director.destroy();
    app.unmount();
    localStorage.clear();
  });
  return { director, host };
}

test('SceneDirector fileFormat configures #scene-import-file accept and delegates exportProject', async (t) => {
  const exported = [];
  const { director } = makeDirector(t, {
    fileFormat: {
      accept: '.custom.zip,application/json,.json',
      async exportProject({
        project,
        selectedSceneId,
        setStatus,
        publishExported,
      }) {
        exported.push({ count: project.scenes.length, selectedSceneId });
        setStatus('Custom exported');
        publishExported();
      },
    },
  });
  await nextTick();
  const input = document.getElementById('scene-import-file');
  assert.equal(
    input.getAttribute('accept'),
    '.custom.zip,application/json,.json',
  );

  const events = [];
  director.subscribe(({ change }) => {
    if (change?.type) events.push(change.type);
  });
  await director.exportProject();
  await nextTick();
  assert.equal(exported.length, 1);
  assert.ok(exported[0].count > 0);
  assert.equal(
    document.getElementById('scene-status')?.textContent,
    'Custom exported',
  );
  assert.ok(events.includes('project-exported'));

  director.setFileFormat(null);
  await nextTick();
  assert.equal(input.getAttribute('accept'), 'application/json,.json');
});

test('SceneDirector fileFormat delegates share downloads without blob URL clicks', async (t) => {
  const shares = [];
  const { director } = makeDirector(t, {
    fileFormat: {
      async exportShare({ kind, project, text, fileName, setStatus }) {
        shares.push({
          kind,
          scenes: project.scenes.length,
          fileName,
          bytes: text.length,
        });
        setStatus(`Shared ${kind}`);
      },
    },
  });
  await nextTick();
  director._sharing.share();
  await nextTick();
  const downloadBtn = [
    ...document.querySelectorAll('[data-director-dialog] button'),
  ].find((node) => node.textContent === 'Download scene JSON');
  assert.ok(downloadBtn);
  downloadBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  assert.equal(shares.length, 1);
  assert.equal(shares[0].kind, 'scene');
  assert.equal(shares[0].fileName, 'scene.json');
  assert.ok(shares[0].bytes > 0);
  assert.equal(
    document.getElementById('scene-status')?.textContent,
    'Shared scene',
  );
});

test('SceneDirector fileFormat prepareImport and onApplied work for direct import and preview dialog', async (t) => {
  const applied = [];
  const sceneJson = stringifySceneDocument(VALID_PROJECT);
  const { director } = makeDirector(t, {
    fileFormat: {
      async prepareImport(file) {
        return {
          file: { name: 'converted.json', text: async () => sceneJson },
          displayName: file.name,
          selection: { sceneId: 'imported-scene', shotId: 'imported-shot' },
          onApplied({ saved, fileName, setStatus }) {
            applied.push({ saved, fileName });
            if (saved) {
              setStatus(`Custom imported ${fileName}`);
              return true;
            }
          },
        };
      },
    },
  });

  // Direct import path
  const ok = await director.importProjectFile({
    name: 'archive.geostory.zip',
    text: async () => 'not-json',
  });
  assert.equal(ok, true);
  assert.deepEqual(applied, [
    { saved: true, fileName: 'archive.geostory.zip' },
  ]);
  await nextTick();
  assert.equal(
    document.getElementById('scene-status')?.textContent,
    'Custom imported archive.geostory.zip',
  );

  // Preview dialog path
  await director._sharing.preview({
    name: 'previewed.geostory.zip',
    text: async () => 'not-json',
  });
  await nextTick();
  const applyBtn = document.querySelector('[data-director-apply-import]');
  assert.ok(
    applyBtn,
    'preview dialog should open after prepareImport succeeds',
  );
  applyBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 10));
  await nextTick();
  assert.deepEqual(applied.at(-1), {
    saved: true,
    fileName: 'previewed.geostory.zip',
  });
  assert.equal(
    document.getElementById('scene-status')?.textContent,
    'Custom imported previewed.geostory.zip',
  );
});

test('SceneDirector fileFormat reports saved=false to onApplied when storage save fails', async (t) => {
  const applied = [];
  const sceneJson = stringifySceneDocument(VALID_PROJECT);
  const { director } = makeDirector(t, {
    fileFormat: {
      async prepareImport(file) {
        return {
          file: { name: 'converted.json', text: async () => sceneJson },
          displayName: file.name,
          onApplied({ saved, fileName }) {
            applied.push({ saved, fileName });
          },
        };
      },
    },
  });
  const originalSave = director._saveProject.bind(director);
  director._saveProject = () => false;
  try {
    const ok = await director.importProjectFile({
      name: 'unsaved.geostory.zip',
      text: async () => 'not-json',
    });
    assert.equal(ok, true);
    assert.deepEqual(applied, [
      { saved: false, fileName: 'unsaved.geostory.zip' },
    ]);
  } finally {
    director._saveProject = originalSave;
  }
});
