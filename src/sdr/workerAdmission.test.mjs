import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker as ThreadWorker } from 'node:worker_threads';

import { SdrController } from './controller.js';
import { AIRSPY_RAW_BLOCK_BYTES } from './airspyR2.js';
import { until } from '../testSupport/until.mjs';

const ADMISSION = {
  maxBlocks: 4,
  maxBytes: 4 * 64,
  maxAgeMs: 60,
  watchdogMs: 10,
  readyTimeoutMs: 150,
};

/** A decoder stand-in that records blocks and acknowledges as told. */
function installWorker(t, { ack = 'auto', readyAfterMs = 0 } = {}) {
  const workers = [];
  class AckWorker {
    constructor() {
      this.blocks = [];
      this.messages = [];
      this.terminated = false;
      workers.push(this);
      // Like the real worker, report ready once the module has loaded.
      if (readyAfterMs !== null)
        setTimeout(() => this.emit({ type: 'ready' }), readyAfterMs);
    }
    postMessage(message) {
      this.messages.push(message);
      if (message?.type !== 'samples') return;
      this.blocks.push(message.id);
      if (ack === 'auto') queueMicrotask(() => this.ack(message.id));
    }
    ack(id) {
      this.onmessage?.({ data: { type: 'ack', id } });
    }
    emit(data) {
      this.onmessage?.({ data });
    }
    terminate() {
      this.terminated = true;
    }
  }
  const prior = globalThis.Worker;
  globalThis.Worker = AckWorker;
  t.after(() => {
    globalThis.Worker = prior;
  });
  return workers;
}

test('blocks request a spectrum only while seeking', (t) => {
  // Deterministic: the _postSamples contract directly, no read loop or polling.
  const workers = installWorker(t, { ack: 'manual' });
  const controller = new SdrController({
    storage: { getItem: () => null, setItem() {} },
    webUsb: {},
    workerAdmission: ADMISSION,
  });
  const post = () => {
    assert.equal(controller._postSamples(new ArrayBuffer(64)), true);
    const sent = workers[0].messages.filter((m) => m.type === 'samples');
    return sent[sent.length - 1];
  };
  controller._setState({ seeking: false });
  assert.equal(post().spectrum, false, 'listening: no spectrum');
  controller._setState({ seeking: true });
  assert.equal(post().spectrum, true, 'seeking: spectrum requested');
  controller._setState({ seeking: false });
  assert.equal(post().spectrum, false, 'after seek: no spectrum');
});

test('Airspy worker admission bounds input time at the higher hardware rate', async (t) => {
  const workers = installWorker(t, { ack: 'manual' });
  const controller = new SdrController({ webUsb: {}, storage: null });
  t.after(() => controller.destroy());
  controller.selectReceiver('airspy');
  for (const [rate, limit] of [
    [2_500_000, 8],
    [10_000_000, 20],
  ]) {
    controller._configureWorker(rate);
    for (let index = 0; index < limit; index++)
      assert.equal(
        controller._postSamples(new ArrayBuffer(AIRSPY_RAW_BLOCK_BYTES)),
        true,
      );
    assert.equal(
      controller._postSamples(new ArrayBuffer(AIRSPY_RAW_BLOCK_BYTES)),
      false,
    );
    assert.equal(controller._pendingBytes, limit * AIRSPY_RAW_BLOCK_BYTES);
    for (const id of workers[0].blocks.splice(0)) workers[0].ack(id);
  }
});

/** The real sdr.worker.js in a Node worker thread, with a browser-like `self`. */
function realWorker(t) {
  const module = new URL('./sdr.worker.js', import.meta.url).href;
  const thread = new ThreadWorker(
    `const { parentPort } = require('node:worker_threads');
     globalThis.self = globalThis;
     self.postMessage = (m, transfer) => parentPort.postMessage(m, transfer);
     parentPort.on('message', (data) => self.onmessage && self.onmessage({ data }));
     import(${JSON.stringify(module)}).then(() => parentPort.postMessage({ type: 'ready' }));`,
    { eval: true },
  );
  const inbox = [];
  thread.on('message', (message) => inbox.push(message));
  t.after(() => thread.terminate());
  return { thread, inbox };
}

function iqBlock(samples = 32_768, dcI = 0, dcQ = 0) {
  const bytes = new Uint8Array(samples * 2);
  for (let n = 0; n < samples; n += 1) {
    const phase = (2 * Math.PI * 100_000 * n) / 2_048_000;
    bytes[2 * n] = Math.round(127.5 + dcI + 60 * Math.cos(phase));
    bytes[2 * n + 1] = Math.round(127.5 + dcQ + 60 * Math.sin(phase));
  }
  return bytes.buffer;
}

test('the real worker processes Airspy ADC blocks for FM and ADS-B across a mode switch', async (t) => {
  const { thread, inbox } = realWorker(t);
  await until(() => inbox.some((message) => message.type === 'ready'));

  const airspySampleRate = 10_000_000;
  const rawRate = airspySampleRate * 2;
  const postBlock = (id, count, level, spectrum = false) => {
    const data = new DataView(new ArrayBuffer(count * 2));
    for (let n = 0; n < count; n++)
      data.setUint16(n * 2, 2048 + Math.round(2048 * level(n)), true);
    thread.postMessage({ type: 'samples', buffer: data.buffer, id, spectrum }, [
      data.buffer,
    ]);
  };
  thread.postMessage({
    type: 'configure',
    mode: 'fm',
    tune: 1,
    airspySampleRate,
  });
  thread.postMessage({ type: 'reset', tune: 2 });
  for (let id = 0; id < 3; id++) {
    postBlock(
      id,
      32_000,
      (n) =>
        0.4 * Math.cos(n * (Math.PI / 2 - (2 * Math.PI * 300_000) / rawRate)),
      true,
    );
  }
  await until(() =>
    inbox.some((message) => message.type === 'ack' && message.id === 2),
  );
  const fm = inbox.filter((message) => message.type === 'fm');
  assert.equal(fm.length, 3);
  assert.ok(fm.every(({ samples, tune }) => tune === 2 && samples.length > 0));
  const { bins } = fm[2];
  const peak = bins.indexOf(Math.max(...bins));
  assert.ok(Math.abs((peak / bins.length - 0.5) * 2_000_000 - 300_000) < 2_000);

  const frame = Buffer.from('8D4840D6202CC371C32CE0576098', 'hex');
  const pulses = new Set([0, 2, 7, 9]);
  for (let bit = 0; bit < 112; bit++) {
    const value = (frame[bit >> 3] >> (7 - (bit & 7))) & 1;
    pulses.add(16 + 2 * bit + (value ? 0 : 1));
  }
  const adsb = (n) =>
    pulses.has(Math.floor(n / 10 - 50.2))
      ? 0.68 * Math.cos((n * Math.PI) / 2 + 0.3)
      : 0;
  thread.postMessage({
    type: 'configure',
    mode: 'adsb',
    tune: 3,
    airspySampleRate,
  });
  postBlock(3, 1501, adsb);
  postBlock(4, 2099, (n) => adsb(n + 1501));
  await until(() =>
    inbox.some((message) => message.type === 'ack' && message.id === 4),
  );
  const decoded = inbox.filter((message) => message.type === 'adsb');
  assert.equal(decoded.length, 1);
  assert.equal(decoded[0].tune, 3);
  assert.equal(decoded[0].decodedCount, 1);
});

test('the real decoder acknowledges every numbered block after its output, in every path', async (t) => {
  const { thread, inbox } = realWorker(t);
  await until(() => inbox.some((m) => m.type === 'ready'));
  thread.postMessage({
    type: 'configure',
    mode: 'fm',
    sampleRate: 2_048_000,
    tune: 5,
  });
  for (const id of [0, 1, 2]) {
    const buffer = iqBlock();
    thread.postMessage({ type: 'samples', buffer, id }, [buffer]);
  }
  await until(() => inbox.filter((m) => m.type === 'ack').length === 3);
  const fm = inbox.filter((m) => m.type === 'fm');
  assert.equal(fm.length, 3);
  assert.ok(
    fm.every((m) => m.tune === 5),
    'configure re-synced the tune tag',
  );
  const order = inbox.filter((m) => m.type === 'fm' || m.type === 'ack');
  assert.deepEqual(
    order.map((m) => m.type),
    ['fm', 'ack', 'fm', 'ack', 'fm', 'ack'],
    'each ack follows that block output',
  );
  // An invalid block produces no output and is still acknowledged.
  thread.postMessage({ type: 'samples', buffer: null, id: 3 });
  // ADS-B: output is rare, acknowledgement is not.
  thread.postMessage({
    type: 'configure',
    mode: 'adsb',
    sampleRate: 2_000_000,
  });
  const adsb = iqBlock(16_384);
  thread.postMessage({ type: 'samples', buffer: adsb, id: 4 }, [adsb]);
  await until(() => inbox.filter((m) => m.type === 'ack').length === 5);
  assert.deepEqual(
    inbox.filter((m) => m.type === 'ack').map((m) => m.id),
    [0, 1, 2, 3, 4],
  );
});

test('the real decoder computes spectra only when requested, with audio unchanged', async (t) => {
  const { thread, inbox } = realWorker(t);
  await until(() => inbox.some((m) => m.type === 'ready'));
  const run = async (spectrum, firstId, removeDc = false) => {
    thread.postMessage({
      type: 'configure',
      mode: 'fm',
      sampleRate: 2_048_000,
      tune: 1,
      removeDc,
    });
    // Retuning resets the decoder without dropping the HackRF correction.
    thread.postMessage({ type: 'reset', tune: 2 });
    for (let index = 0; index < 6; index += 1) {
      const buffer = iqBlock(32_768, 20, -16);
      thread.postMessage(
        { type: 'samples', buffer, id: firstId + index, spectrum },
        [buffer],
      );
    }
    await until(
      () =>
        inbox.filter((m) => m.type === 'ack' && m.id >= firstId).length === 6,
    );
    return inbox.filter((m) => m.type === 'fm').splice(-6);
  };
  const listening = await run(false, 0);
  const seeking = await run(true, 100);
  const corrected = await run(true, 200, true);
  const uncorrectedBins = seeking[5].bins;
  const correctedBins = corrected[5].bins;
  const center = correctedBins.length / 2;
  assert.ok(uncorrectedBins[center] - correctedBins[center] > 40);
  assert.equal(corrected[5].tune, 2);
  assert.deepEqual(corrected[5].samples, seeking[5].samples);
  assert.ok(
    listening.every((m) => m.bins === null),
    'no FFT while listening',
  );
  assert.equal(
    seeking.filter((m) => m.bins instanceof Float32Array).length,
    2,
    'every third block',
  );
  assert.deepEqual(
    listening.map((m) => m.samples.length),
    seeking.map((m) => m.samples.length),
    'audio output unchanged',
  );
  assert.deepEqual(
    Array.from(listening[5].samples),
    Array.from(seeking[5].samples),
  );
});
