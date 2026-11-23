import assert from 'node:assert/strict';
import test from 'node:test';
import { Worker as ThreadWorker } from 'node:worker_threads';

import { SdrController } from './controller.js';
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

test('the SDR worker recovers audio from a synthetic VHF AM signal', async (t) => {
  const { thread, inbox } = realWorker(t);
  await until(() => inbox.some((message) => message.type === 'ready'), 5_000);
  const sampleRate = 2_048_000;
  const toneHz = 1_000;
  const blockLength = 32_768;
  const warmupBlocks = 96;
  const measuredBlocks = 6;
  const blockCount = warmupBlocks + measuredBlocks;
  thread.postMessage({
    type: 'configure',
    mode: 'atc',
    channelSpacingKhz: 8.33,
    sampleRate,
    tune: 42,
  });
  for (let block = 0; block < blockCount; block += 1) {
    const iq = new Uint8Array(blockLength * 2);
    for (let index = 0; index < blockLength; index += 1) {
      const radians =
        (2 * Math.PI * (block * blockLength + index)) / sampleRate;
      const amplitude = 55 + 25 * Math.sin(toneHz * radians);
      iq[2 * index] = Math.round(127.5 + amplitude * Math.cos(600 * radians));
      iq[2 * index + 1] = Math.round(
        127.5 + amplitude * Math.sin(600 * radians),
      );
    }
    thread.postMessage({ type: 'samples', id: block, buffer: iq.buffer }, [
      iq.buffer,
    ]);
  }
  await until(
    () => inbox.filter((m) => m.type === 'ack').length === blockCount,
    5_000,
  );
  const audio = inbox.filter((m) => m.type === 'atc');
  assert.equal(audio.length, blockCount);
  assert.ok(audio.every((m) => m.tune === 42 && m.bins === null));
  // The library's AM carrier level estimator has a 0.5-second time constant.
  const samples = audio
    .slice(warmupBlocks)
    .flatMap((m) => Array.from(m.samples));
  assert.equal(
    samples.length,
    (measuredBlocks * blockLength * 48_000) / sampleRate,
  );

  let cosine = 0;
  let sine = 0;
  let energy = 0;
  for (const [index, sample] of samples.entries()) {
    const phase = (2 * Math.PI * toneHz * index) / 48_000;
    cosine += sample * Math.cos(phase);
    sine += sample * Math.sin(phase);
    energy += sample ** 2;
  }
  assert.ok(energy / samples.length > 1e-4, 'the recovered tone is audible');
  const toneEnergy = (2 * (sine ** 2 + cosine ** 2)) / samples.length;
  assert.ok(toneEnergy / energy > 0.9, 'the 1 kHz tone dominates the output');
});
