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
    name: 'archive.custom.zip',
    text: async () => 'not-json',
  });
  assert.equal(ok, true);
  assert.deepEqual(applied, [{ saved: true, fileName: 'archive.custom.zip' }]);
  await nextTick();
  assert.equal(
    document.getElementById('scene-status')?.textContent,
    'Custom imported archive.custom.zip',
  );

  // Preview dialog path
  await director._sharing.preview({
    name: 'previewed.custom.zip',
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
    fileName: 'previewed.custom.zip',
  });
  assert.equal(
    document.getElementById('scene-status')?.textContent,
    'Custom imported previewed.custom.zip',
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
      name: 'unsaved.custom.zip',
      text: async () => 'not-json',
    });
    assert.equal(ok, true);
    assert.deepEqual(applied, [
      { saved: false, fileName: 'unsaved.custom.zip' },
    ]);
  } finally {
    director._saveProject = originalSave;
  }
});

test('SceneDirector fileFormat preserves method binding, isolates onApplied errors, and guards stale async hooks', async (t) => {
  const sceneJson = stringifySceneDocument(VALID_PROJECT);
  class StatefulFormat {
    constructor() {
      this.tag = 'stateful';
      this.abortedSignals = 0;
    }
    async exportShare({ signal, closeDialog, setStatus }) {
      assert.equal(this.tag, 'stateful');
      await new Promise((resolve) => {
        this.releaseShare = resolve;
      });
      if (signal?.aborted) this.abortedSignals++;
      closeDialog();
      setStatus('Stale share status');
    }
    async prepareImport(file, { signal, setStatus }) {
      assert.equal(this.tag, 'stateful');
      if (file.name === 'throw.custom.zip') throw new Error('corrupt archive');
      if (file.name === 'slow.custom.zip') {
        await new Promise((resolve) => {
          this.releaseSlowPreview = resolve;
        });
        if (signal?.aborted) this.abortedSignals++;
        setStatus('Stale preview status');
        return {
          file: { name: 'slow.json', text: async () => sceneJson },
          displayName: file.name,
        };
      }
      return {
        file: { name: 'ok.json', text: async () => sceneJson },
        displayName: file.name,
        onApplied() {
          throw new Error('post-apply hook error');
        },
      };
    }
  }
  const format = new StatefulFormat();
  const { director } = makeDirector(t, { fileFormat: format });
  await nextTick();

  // Direct prepareImport failure reports real error.message rather than JSON fallback.
  const failed = await director.importProjectFile({
    name: 'throw.custom.zip',
    text: async () => '',
  });
  assert.equal(failed, false);
  await nextTick();
  assert.equal(
    document.getElementById('scene-status')?.textContent,
    'Import failed: corrupt archive',
  );

  // Throwing onApplied does not turn a committed import into a failure.
  const succeeded = await director.importProjectFile({
    name: 'ok.custom.zip',
    text: async () => '',
  });
  assert.equal(succeeded, true);
  await nextTick();
  assert.equal(
    document.getElementById('scene-status')?.textContent,
    'Imported ok.custom.zip',
  );

  // Superseded preview aborts previous signal and ignores stale status updates.
  const slowPreview = director._sharing.preview({
    name: 'slow.custom.zip',
    text: async () => '',
  });
  director._sharing.close();
  format.releaseSlowPreview();
  await slowPreview;
  assert.equal(format.abortedSignals, 1);
  await nextTick();
  assert.notEqual(
    document.getElementById('scene-status')?.textContent,
    'Stale preview status',
  );

  // Stale exportShare settling after Share dialog closed cannot close a newer dialog or overwrite status.
  director._sharing.share();
  await nextTick();
  const downloadBtn = [
    ...document.querySelectorAll('[data-director-dialog] button'),
  ].find((node) => node.textContent === 'Download scene JSON');
  downloadBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  director._sharing.edit();
  await nextTick();
  assert.ok(document.querySelector('[data-director-apply-details]'));
  format.releaseShare();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  assert.equal(format.abortedSignals, 2);
  assert.ok(
    document.querySelector('[data-director-apply-details]'),
    'stale exportShare must not close the newer edit dialog',
  );
  assert.notEqual(
    document.getElementById('scene-status')?.textContent,
    'Stale share status',
  );
});

test('SceneDirector fileFormat preserves panel error status when exportShare reports status before closing dialog', async (t) => {
  const { director } = makeDirector(t, {
    fileFormat: {
      async exportShare({ setStatus, closeDialog }) {
        setStatus('Export failed: validation error');
        closeDialog();
      },
    },
  });
  await nextTick();
  director._sharing.share();
  await nextTick();
  assert.ok(document.querySelector('[data-director-dialog]'));
  const downloadBtn = [
    ...document.querySelectorAll('[data-director-dialog] button'),
  ].find((node) => node.textContent === 'Download scene JSON');
  downloadBtn.click();
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
  assert.equal(document.querySelector('[data-director-dialog]'), null);
  assert.equal(
    document.getElementById('scene-status')?.textContent,
    'Export failed: validation error',
  );
});
