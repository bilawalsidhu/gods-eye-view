// src/voice/realtimeInputVisualizer.test.mjs — RealtimeInput's voice visualizer
// stops its rAF loop when silent, muted, or hidden, and wakes when audio or
// visibility resumes (HAL-1941 P1-8).
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { RealtimeInput } from './realtimeInput.js';

test('voice visualizer stops rAF on silence, mute, and hidden tab, and resumes when active', (t) => {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const rafQueue = [];
  let nextRaf = 1;
  const origRaf = globalThis.requestAnimationFrame;
  const origCancelRaf = globalThis.cancelAnimationFrame;
  const origAudioContext = globalThis.AudioContext;
  const origWindowAudioContext = window.AudioContext;

  let energyByte = 0;
  class FakeAudioContext {
    async resume() {}
    createAnalyser() {
      return {
        fftSize: 64,
        smoothingTimeConstant: 0.72,
        frequencyBinCount: 32,
        getByteFrequencyData(arr) {
          arr.fill(energyByte);
        },
      };
    }
    createMediaStreamSource() {
      return { connect() {}, disconnect() {} };
    }
    async close() {}
  }

  globalThis.requestAnimationFrame = (fn) => {
    const id = nextRaf++;
    rafQueue.push({ id, fn });
    return id;
  };
  globalThis.cancelAnimationFrame = (id) => {
    const idx = rafQueue.findIndex((entry) => entry.id === id);
    if (idx >= 0) rafQueue.splice(idx, 1);
  };
  globalThis.AudioContext = FakeAudioContext;
  window.AudioContext = FakeAudioContext;
  t.after(() => {
    globalThis.requestAnimationFrame = origRaf;
    globalThis.cancelAnimationFrame = origCancelRaf;
    globalThis.AudioContext = origAudioContext;
    window.AudioContext = origWindowAudioContext;
  });

  const barUpdates = [];
  const track = { enabled: true };
  const stream = { getAudioTracks: () => [track] };
  const ui = {
    state: {},
    setBars: (bars) => barUpdates.push(bars),
    update() {},
  };
  const input = new RealtimeInput({
    readUi: () => ui,
    readStream: () => stream,
    readStatus: () => 'live',
    operations: {
      isActive: () => true,
      pauseRadioForVoice() {},
      releaseRadioForVoice() {},
    },
  });
  t.after(() => input.stopVoiceVisualizer());

  const runFrame = () => {
    const next = rafQueue.shift();
    if (next) next.fn();
  };

  // Start with active speech: schedules rAF continuously.
  energyByte = 180;
  input.startVoiceVisualizer(stream);
  assert.equal(rafQueue.length, 1, 'active speech schedules rAF');
  runFrame();
  assert.equal(rafQueue.length, 1, 'continuous speech keeps rAF running');
  assert.ok(Array.isArray(barUpdates.at(-1)));

  // Drop to silence: after 3 silent frames rAF stops and switches to idle standby timer.
  energyByte = 0;
  runFrame();
  runFrame();
  runFrame();
  assert.equal(rafQueue.length, 0, 'silence stops 60-120 Hz rAF loop');
  assert.equal(barUpdates.at(-1), null, 'bars rest at standby baseline');

  // Speech returning wakes rAF on the next standby probe.
  energyByte = 160;
  t.mock.timers.tick(150);
  assert.equal(rafQueue.length, 1, 'speech resumes rAF from standby probe');

  // Muting microphone while user speaker stops rAF immediately.
  input.setMicrophoneEnabled(false);
  assert.equal(rafQueue.length, 0, 'muting microphone stops rAF immediately');

  // Unmuting resumes rAF immediately.
  input.setMicrophoneEnabled(true);
  assert.equal(rafQueue.length, 1, 'unmuting microphone wakes rAF');

  // Hiding the page stops rAF; becoming visible wakes it.
  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: true,
  });
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'hidden',
  });
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(rafQueue.length, 0, 'hidden document stops rAF');

  Object.defineProperty(document, 'hidden', {
    configurable: true,
    value: false,
  });
  Object.defineProperty(document, 'visibilityState', {
    configurable: true,
    value: 'visible',
  });
  document.dispatchEvent(new Event('visibilitychange'));
  assert.equal(rafQueue.length, 1, 'visible document wakes rAF');
});
