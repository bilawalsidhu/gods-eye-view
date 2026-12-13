import test from 'node:test';
import assert from 'node:assert/strict';
import { bindRenderer } from '../render/rendererOf.js';
import {
  _resetRenderGovernorForTest,
  installRenderGovernor,
} from '../renderGovernor.js';
import { fakeCameraPort } from '../testSupport/fakeCameraPort.mjs';
import { framePortFor } from '../testSupport/fakeFramePort.mjs';
import { createWorldClock } from '../time/worldClock.js';
import { installTrackingRender } from './tools.js';

test('a paused follow rests between scrubs and resumes on play or live', (t) => {
  const viewer = {};
  const { port: camera, emit, listenerCount } = fakeCameraPort();
  camera.followed = { key: 'flights:test' };
  t.after(bindRenderer(viewer, { camera }));
  const clock = createWorldClock();
  let requests = 0;
  const scene = { requestRender: () => requests++ };
  installRenderGovernor(framePortFor(scene), { camera });
  t.after(_resetRenderGovernorForTest);
  const stop = installTrackingRender(viewer, clock);
  t.after(() => clock.pause());
  assert.equal(scene.requestRenderMode, false, 'the live edge advances');
  clock.play();
  clock.pause();
  const before = requests;
  for (let i = 0; i < 300; i++) {
    clock.coverageChanged();
    assert.equal(scene.requestRenderMode, true);
  }
  assert.equal(requests, before);
  clock.seek(1500);
  assert.equal(requests, before + 1);
  emit('moveStart');
  assert.equal(
    scene.requestRenderMode,
    false,
    'manual camera motion still draws',
  );
  emit('moveEnd');
  assert.equal(scene.requestRenderMode, true);
  clock.play();
  assert.equal(scene.requestRenderMode, false);
  camera.followed = null;
  emit('followChanged');
  assert.equal(scene.requestRenderMode, true);
  clock.pause();
  camera.followed = { key: 'flights:second' };
  emit('followChanged');
  assert.equal(scene.requestRenderMode, true);
  clock.goLive();
  assert.equal(scene.requestRenderMode, false);
  stop();
  assert.equal(listenerCount('followChanged'), 0);
  clock.seek(2000);
  clock.play();
  assert.equal(scene.requestRenderMode, true);
});
