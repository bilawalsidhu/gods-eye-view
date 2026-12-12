import assert from 'node:assert/strict';
import test from 'node:test';
import { AdsbStreamDecoder } from './adsbDecoder.js';
import {
  AIRSPY_ADSB_OVERSAMPLE_RATE,
  AIRSPY_BASEBAND_RATE,
  AirspyIqConverter,
} from './airspyIq.js';

const RATES = [2_500_000, 10_000_000];

function adcWords(sampleCount, sample) {
  // Four padding bytes are outside the USB data view.
  const data = new DataView(
    new ArrayBuffer(sampleCount * 2 + 4),
    2,
    sampleCount * 2,
  );
  for (let n = 0; n < sampleCount; n++)
    data.setUint16(2 * n, 2048 + Math.round(2048 * sample(n)), true);
  return data;
}

function rfTone(rate, offset, length = 4000, level = 0.35) {
  const radians = (2 * Math.PI * offset) / (2 * rate);
  return adcWords(
    length,
    (n) => 0.025 + level * Math.cos(n * (Math.PI / 2 - radians)),
  );
}

function toneAmplitude(iq, offset, outputRate = AIRSPY_BASEBAND_RATE) {
  let real = 0;
  let imag = 0;
  const start = 32;
  for (let n = start; n < iq.length / 2; n++) {
    const theta = (2 * Math.PI * n * offset) / outputRate;
    const cos = Math.cos(theta);
    const sin = Math.sin(theta);
    real += iq[n * 2] * cos + iq[n * 2 + 1] * sin;
    imag += iq[n * 2 + 1] * cos - iq[n * 2] * sin;
  }
  return Math.hypot(real, imag) / (iq.length / 2 - start);
}

function sliceSamples(view, start, end) {
  return new DataView(
    view.buffer,
    view.byteOffset + 2 * start,
    2 * (end - start),
  );
}

test('Airspy preserves FM-sideband polarity and suppresses image and alias tones', () => {
  for (const rate of RATES) {
    for (const frequency of [-350_000, 350_000]) {
      const iq = new AirspyIqConverter(rate).convert(rfTone(rate, frequency));
      assert.ok(Math.abs(toneAmplitude(iq, frequency) - 0.35) < 0.005);
      assert.ok(toneAmplitude(iq, -frequency) < 0.004);
    }
    const wanted = new AirspyIqConverter(rate).convert(rfTone(rate, 700_000));
    assert.ok(toneAmplitude(wanted, 700_000) > 0.3);
    const unwanted = new AirspyIqConverter(rate).convert(
      rfTone(rate, 1_300_000),
    );
    assert.ok(toneAmplitude(unwanted, -700_000) < 0.005);
  }
  const outputRate = AIRSPY_ADSB_OVERSAMPLE_RATE;
  const rate = 10_000_000;
  const wanted = new AirspyIqConverter(rate, { outputRate }).convert(
    rfTone(rate, 1_100_000),
  );
  const unwanted = new AirspyIqConverter(rate, { outputRate }).convert(
    rfTone(rate, 2_700_000),
  );
  assert.ok(toneAmplitude(wanted, 1_100_000, outputRate) > 0.3);
  assert.ok(toneAmplitude(unwanted, -1_300_000, outputRate) < 0.005);
});

test('Airspy IQ is sample-for-sample identical across split reads and after reset', () => {
  for (const rate of RATES) {
    for (const outputRate of [
      AIRSPY_BASEBAND_RATE,
      AIRSPY_ADSB_OVERSAMPLE_RATE,
    ]) {
      const block = rfTone(rate, -325_000, 4097);
      const whole = new AirspyIqConverter(rate, { outputRate }).convert(block);
      assert.equal(
        whole.length / 2,
        Math.ceil((4097 * outputRate) / (2 * rate)),
      );
      const converter = new AirspyIqConverter(rate, { outputRate });
      const split = new Float32Array(whole.length);
      let write = 0;
      const edges = [0, 1, 2, 4, 17, 1000, 1001, 2046, 4097];
      for (let i = 1; i < edges.length; i++) {
        const part = converter.convert(
          sliceSamples(block, edges[i - 1], edges[i]),
        );
        split.set(part, write);
        write += part.length;
      }
      assert.equal(write, whole.length);
      assert.deepEqual(split, whole);
      converter.reset();
      assert.deepEqual(converter.convert(block), whole);
    }
  }
});

test('Airspy keeps weak signals below the old IQ byte quantization step', () => {
  const converter = new AirspyIqConverter(10_000_000);
  const iq = converter.convert(rfTone(10_000_000, 300_000, 4000, 0.002));
  assert.ok(toneAmplitude(iq, 300_000) > 0.0015);
  assert.throws(
    () => converter.convert(new DataView(new ArrayBuffer(3))),
    /complete.*words/,
  );
  assert.throws(() => new AirspyIqConverter(2_000_000), /Unsupported/);
});

test('the existing decoder recovers a Mode S frame spanning two Airspy USB blocks', () => {
  const bytes = Uint8Array.from(
    Buffer.from('8D4840D6202CC371C32CE0576098', 'hex'),
  );
  const pulses = new Set([0, 2, 7, 9]);
  for (let bit = 0; bit < 112; bit++) {
    const value = (bytes[bit >> 3] >> (7 - (bit & 7))) & 1;
    pulses.add(16 + 2 * bit + (value ? 0 : 1));
  }
  for (const rate of RATES) {
    const rawPerChip = (2 * rate) / AIRSPY_BASEBAND_RATE;
    for (const pulseOffset of [
      0, 0.1, 0.2, 0.3, 0.4, 0.5, 0.6, 0.7, 0.8, 0.9,
    ]) {
      const block = adcWords(360 * rawPerChip, (n) => {
        const time = n / rawPerChip - 50 - pulseOffset;
        const pulse = pulses.has(Math.floor(time));
        return pulse ? 0.68 * Math.cos((n * Math.PI) / 2 + 0.3) : 0;
      });
      const converter = new AirspyIqConverter(rate, {
        outputRate: AIRSPY_ADSB_OVERSAMPLE_RATE,
      });
      const decoders = [new AdsbStreamDecoder(), new AdsbStreamDecoder()];
      const boundary = 150 * rawPerChip + 1;
      const samples = block.byteLength / 2;
      let outputSamples = 0;
      const frames = [];
      for (const part of [
        sliceSamples(block, 0, boundary),
        sliceSamples(block, boundary, samples),
      ]) {
        const iq = converter.convert(part);
        for (let phase = 0; phase < decoders.length; phase++) {
          const bytes = [];
          for (
            let i = (phase ^ (outputSamples & 1)) * 2;
            i < iq.length;
            i += 4
          ) {
            for (const component of [iq[i], iq[i + 1]])
              bytes.push(
                Math.round(Math.max(0, Math.min(255, 127.5 + 128 * component))),
              );
          }
          // Bridge each timing phase to the existing unsigned-byte decoder.
          frames.push(
            ...decoders[phase].extract(Uint8Array.from(bytes).buffer),
          );
        }
        outputSamples += iq.length / 2;
      }
      assert.ok(
        frames.length > 0,
        `${rate} samples/s, pulse offset ${pulseOffset}`,
      );
      for (const frame of frames) assert.deepEqual(frame, bytes);
    }
  }
});
