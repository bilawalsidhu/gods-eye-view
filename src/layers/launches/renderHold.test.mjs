import assert from 'node:assert/strict';
import test from 'node:test';
import { createLifecycle } from './lifecycle.js';
import { createState } from './state.js';
import { bindRenderer } from '../../render/rendererOf.js';
import { fakeInput } from '../../input/testDoubles.mjs';
import { worldClock } from '../../time/worldClock.js';

const noop = () => {};

test('rocket-launches scopes its continuous render hold to active mission animation at 30 FPS max', async () => {
  const preRenderListeners = new Set();
  const holds = [];
  const releases = [];
  const canvas = {
    clientWidth: 1000,
    clientHeight: 800,
    style: { cursor: '' },
  };
  const viewer = { scene: { canvas } };
  fakeInput(viewer);
  bindRenderer(viewer, {
    canvas,
    camera: {
      pose: () => ({
        position: { x: 0, y: 0, z: 20_000_000 },
        heading: 0,
        pitch: -Math.PI / 2,
        roll: 0,
        lon: 0,
        lat: 0,
        fovy: Math.PI / 3,
      }),
      on: () => noop,
      cancelFlight: noop,
      setView: noop,
      flyTo: noop,
    },
    frame: {
      on(event, fn) {
        if (event === 'preRender') preRenderListeners.add(fn);
        return () => preRenderListeners.delete(fn);
      },
      requestRender: noop,
    },
  });

  const state = createState();
  const parts = {
    controls: { watchRowControls: noop, notifyGlobePick: noop },
    panel: {
      createMissionPanel: noop,
      renderMissionRoster: noop,
      renderMissionPanel: noop,
      clearMissionRosterHover: noop,
      clearMissionPanel: noop,
    },
    overlays: {
      createReplayVehicleOverlay: noop,
      clearMissionOverlaySources: noop,
      hideReplayVehicleOverlay: noop,
      destroyReplayVehicleOverlay: noop,
      shortMissionLabel: (v) => String(v || ''),
    },
    rendering: {
      attach: noop,
      detach: noop,
      showMissions: noop,
      missionsShown: () => true,
      updateMissionFrame: noop,
      clearLaunchEntities: noop,
      launchMarkerAt: () => false,
      missionHitsAt: () => [],
      launchIdFromPicks: () => null,
    },
    orbitRendering: {
      syncMissionOrbitPrimitiveVisibility: noop,
      removeMissionOrbitPrimitives: noop,
    },
    selection: {
      focusFullGlobe: () => false,
      setSelectedMission: (id) => {
        state._selectedLaunchId = id;
      },
      stopMissionZoomAnchor: noop,
      focusMission: noop,
    },
    ingestion: {
      captureSatelliteDependency: async () => {},
      restoreSatelliteDependency: async () => {},
      clearPostTleRetry: noop,
    },
    replay: { stopMissionReplay: noop },
    launchPad: {
      initLaunchPadZonePrimitive: noop,
      hideLaunchPadZone: noop,
      destroyLaunchPadZonePrimitive: noop,
    },
    satelliteIntents: { connect: noop },
  };
  const services = {
    render: {
      holdContinuousRender: (owner, opts) => holds.push([owner, opts]),
      releaseContinuousRender: (owner) => releases.push(owner),
    },
    overlays: {},
    picking: {},
  };

  const { methods: lifecycle } = createLifecycle({ state, services, parts });
  lifecycle.init(viewer);
  const fireFrame = () => {
    for (const fn of preRenderListeners) fn();
  };

  // Enabling with no mission selected or replaying must not hold continuous render.
  await lifecycle.enable();
  fireFrame();
  assert.deepEqual(holds, [], 'idle overview takes no continuous render hold');

  // Selecting a mission with live satellite telemetry holds at 30 FPS cap.
  worldClock.goLive();
  state._selectedLaunchId = 'mission-1';
  state._satelliteTelemetry.set('mission-1', { position: () => null });
  fireFrame();
  assert.deepEqual(holds, [['rocket-launches', { maxFps: 30 }]]);

  // Seeking/pausing worldClock releases the 30 FPS hold; playing and goLive re-acquire it.
  worldClock.seek(Date.now() - 60_000);
  assert.deepEqual(releases, ['rocket-launches']);
  worldClock.play();
  assert.equal(holds.length, 2);
  assert.deepEqual(holds[1], ['rocket-launches', { maxFps: 30 }]);
  worldClock.pause();
  assert.equal(releases.length, 2);
  worldClock.goLive();
  assert.equal(holds.length, 3);

  // Deselecting releases the hold cleanly.
  state._selectedLaunchId = null;
  fireFrame();
  assert.equal(releases.length, 3);

  // Active replay takes the capped hold, pausing replay releases it, and disable cleans up.
  state._replayCameraLaunchId = 'mission-1';
  fireFrame();
  assert.equal(holds.length, 4);
  assert.deepEqual(holds[3], ['rocket-launches', { maxFps: 30 }]);

  state._replayPaused = true;
  fireFrame();
  assert.equal(releases.length, 4);
  state._replayPaused = false;
  fireFrame();
  assert.equal(holds.length, 5);

  await lifecycle.disable();
  assert.equal(releases.length, 5);
  await lifecycle.destroy(viewer);
});
