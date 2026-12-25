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

test('ATC audio recovers the first AM tone at tune and after a quiet channel', async (t) => {
  const { thread, inbox } = realWorker(t);
  await until(() => inbox.some((message) => message.type === 'ready'));
  const sampleRate = 2_048_000;
  const audioRate = 48_000;
  const toneHz = 1_000;
  const blockLength = 32_768;
  const audioBlockLength = (blockLength * audioRate) / sampleRate;
  let nextId = 0;

  for (const [tune, channelSpacingKhz, quietBlocks] of [
    [42, 8.33, 0],
    [43, 25, 16],
  ]) {
    const signalBlocks = 6;
    const blockCount = quietBlocks + signalBlocks;
    thread.postMessage({
      type: 'configure',
      mode: 'atc',
      channelSpacingKhz,
      sampleRate,
      tune,
    });
    for (let block = 0; block < blockCount; block += 1) {
      const iq = new Uint8Array(blockLength * 2);
      for (let index = 0; index < blockLength; index += 1) {
        const radians =
          (2 * Math.PI * (block * blockLength + index)) / sampleRate;
        const amplitude =
          block < quietBlocks ? 1 : 55 + 25 * Math.sin(toneHz * radians);
        iq[2 * index] = Math.round(127.5 + amplitude * Math.cos(600 * radians));
        iq[2 * index + 1] = Math.round(
          127.5 + amplitude * Math.sin(600 * radians),
        );
      }
      thread.postMessage({ type: 'samples', id: nextId++, buffer: iq.buffer }, [
        iq.buffer,
      ]);
    }
    await until(
      () => inbox.filter((message) => message.type === 'ack').length === nextId,
    );
    const audio = inbox.filter(
      (message) => message.type === 'atc' && message.tune === tune,
    );
    assert.equal(audio.length, blockCount);
    assert.ok(audio.every(({ bins }) => bins === null));
    const samples = audio.flatMap(({ samples }) => Array.from(samples));
    assert.equal(samples.length, blockCount * audioBlockLength);
    assert.ok(
      samples.every((sample) => Math.abs(sample) <= 1),
      'audio stays within full scale through tuning and transmission onset',
    );

    // The first complete block after the filter settles already contains
    // audio, before the next 16 ms input block can make it to the worker.
    const start = quietBlocks * audioBlockLength;
    const firstTone = samples.slice(start + 384, start + audioBlockLength);
    assert.ok(toneAmplitude(firstTone, toneHz, audioRate) > 0.25);
  }
});

function toneAmplitude(samples, toneHz, audioRate) {
  let cosine = 0;
  let sine = 0;
  for (const [index, sample] of samples.entries()) {
    const phase = (2 * Math.PI * toneHz * index) / audioRate;
    cosine += sample * Math.cos(phase);
    sine += sample * Math.sin(phase);
  }
  return (2 * Math.hypot(sine, cosine)) / samples.length;
}

test('ATC offset tuning rejects a strong DC spike without removing a weak AM carrier', async (t) => {
  const { thread, inbox } = realWorker(t);
  await until(() => inbox.some((message) => message.type === 'ready'));
  const sampleRate = 2_048_000;
  const audioRate = 48_000;
  const frequencyOffsetHz = 128_000;
  const beatHz = 1_800;
  const toneHz = 1_000;
  const blockLength = 32_768;
  const blockCount = 12;

  thread.postMessage({
    type: 'configure',
    mode: 'atc',
    channelSpacingKhz: 8.33,
    frequencyOffsetHz,
    sampleRate,
    removeDc: true,
    tune: 1,
  });
  thread.postMessage({ type: 'reset', tune: 2 });
  for (let block = 0; block < blockCount; block += 1) {
    const iq = new Uint8Array(blockLength * 2);
    for (let index = 0; index < blockLength; index += 1) {
      const radians =
        (2 * Math.PI * (block * blockLength + index)) / sampleRate;
      const amplitude = 5 * (1 + 0.4 * Math.cos(toneHz * radians));
      const phase = (frequencyOffsetHz + beatHz) * radians;
      iq[2 * index] = Math.round(127.5 + 24 + amplitude * Math.cos(phase));
      iq[2 * index + 1] = Math.round(127.5 - 8 + amplitude * Math.sin(phase));
    }
    thread.postMessage({ type: 'samples', id: block, buffer: iq.buffer }, [
      iq.buffer,
    ]);
  }
  await until(
    () => inbox.filter(({ type }) => type === 'ack').length === blockCount,
  );
  const audio = inbox.filter(({ type }) => type === 'atc');
  assert.equal(audio.length, blockCount);
  assert.ok(audio.every(({ tune }) => tune === 2));
  const samples = audio
    .flatMap(({ samples }) => Array.from(samples))
    .slice(-4_800);
  const wanted = toneAmplitude(samples, toneHz, audioRate);
  const spur = toneAmplitude(samples, beatHz, audioRate);
  assert.ok(wanted > 0.25, `desired AM amplitude ${wanted}`);
  assert.ok(spur < wanted / 30, `DC beat amplitude ${spur}`);
});

test('ATC squelch mutes noise, opens for weak AM, and holds through short gaps', async (t) => {
  const { thread, inbox } = realWorker(t);
  await until(() => inbox.some((message) => message.type === 'ready'));
  const sampleRate = 2_048_000;
  const audioRate = 48_000;
  const toneHz = 1_000;
  const blockLength = 32_768;
  const audioBlockLength = (blockLength * audioRate) / sampleRate;
  const firstTransmission = 12;
  const gap = firstTransmission + 5;
  const secondTransmission = gap + 3;
  const end = secondTransmission + 5;
  const blockCount = end + 16;
  let nextId = 0;

  for (const [tune, channelSpacingKhz, frequencyOffsetHz] of [
    [61, 25, 0],
    [62, 8.33, 128_000],
  ]) {
    thread.postMessage({
      type: 'configure',
      mode: 'atc',
      channelSpacingKhz,
      frequencyOffsetHz,
      sampleRate,
      tune,
    });
    let seed = 0x112233;
    const noise = () => {
      seed = (Math.imul(seed, 1664525) + 1013904223) >>> 0;
      return 32 * (seed / 2 ** 32 - 0.5);
    };
    for (let block = 0; block < blockCount; block += 1) {
      const signal =
        (block >= firstTransmission && block < gap) ||
        (block >= secondTransmission && block < end);
      const iq = new Uint8Array(blockLength * 2);
      for (let index = 0; index < blockLength; index += 1) {
        const phase =
          (2 * Math.PI * (block * blockLength + index)) / sampleRate;
        const carrier = (frequencyOffsetHz + 1_200) * phase;
        const adjacent = (frequencyOffsetHz + 8_333) * phase;
        const amplitude = signal
          ? 2 * (1 + 0.55 * Math.cos(toneHz * phase))
          : 0;
        iq[2 * index] = Math.round(
          127.5 +
            amplitude * Math.cos(carrier) +
            32 * Math.cos(adjacent) +
            noise(),
        );
        iq[2 * index + 1] = Math.round(
          127.5 +
            amplitude * Math.sin(carrier) +
            32 * Math.sin(adjacent) +
            noise(),
        );
      }
      thread.postMessage({ type: 'samples', id: nextId++, buffer: iq.buffer }, [
        iq.buffer,
      ]);
    }
    await until(
      () => inbox.filter(({ type }) => type === 'ack').length === nextId,
    );
    const audio = inbox
      .filter((message) => message.type === 'atc' && message.tune === tune)
      .map(({ samples }) => samples);
    assert.equal(audio.length, blockCount, 'mute still sends timed PCM');
    assert.ok(
      audio
        .slice(0, firstTransmission)
        .every((samples) => samples.every((sample) => sample === 0)),
      'noise and the adjacent carrier leave the squelch closed',
    );
    assert.ok(
      toneAmplitude(
        audio[firstTransmission].subarray(audioBlockLength / 2),
        toneHz,
        audioRate,
      ) > 0.25,
      'a weak carrier is audible in its first block',
    );
    assert.ok(
      audio[gap + 1].some((sample) => sample !== 0),
      'the squelch stays open through the short gap',
    );
    assert.ok(
      audio
        .slice(-4)
        .every((samples) => samples.every((sample) => sample === 0)),
      'the squelch closes once the tail expires',
    );
  }
});
