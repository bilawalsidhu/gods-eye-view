import '@jtarrio/signals/demod/demodulator.js';
import { getDemod, getMode } from '@jtarrio/signals/demod/modes.js';
import { makeLowPassKernel } from '@jtarrio/signals/dsp/coefficients.js';
import { FrequencyShifter, IqFIRFilter } from '@jtarrio/signals/dsp/filters.js';
import { getPower } from '@jtarrio/signals/dsp/power.js';
import { getIqResampler } from '@jtarrio/signals/dsp/resamplers.js';
import {
  AdsbStreamDecoder,
  decodeAdsbMessage,
  pruneAircraftTracks,
  updateAircraftTrack,
} from './adsbDecoder.js';
import { analyzeSpectrum } from './spectrum.js';
import { recordFromDecoderTrack } from '../sources/adsbRecords.js';

let mode = 'fm';
let sampleRate = 2_048_000;
let receiverLocation = null;
let demodulator = null;
let atcTuning;
let blockCount = 0;
let removeDc = false;
let tune = 0;
const aircraft = new Map();
// Positions refused by the decoder's speed check since the last clear.
const decoderStats = { positionsRejected: 0 };
const adsbStream = new AdsbStreamDecoder();

function hasAtcCarrier(i, q, lag, threshold) {
  if (i.length < 2 * lag) return false;
  // Channel-filtered noise loses correlation over this delay. An AM carrier
  // retains it even when its phase rotates because of a tuning error.
  let real = 0;
  let imag = 0;
  let earlyPower = 0;
  let latePower = 0;
  for (let index = lag; index < i.length; index += 1) {
    const earlyI = i[index - lag];
    const earlyQ = q[index - lag];
    const lateI = i[index];
    const lateQ = q[index];
    real += lateI * earlyI + lateQ * earlyQ;
    imag += lateQ * earlyI - lateI * earlyQ;
    earlyPower += earlyI ** 2 + earlyQ ** 2;
    latePower += lateI ** 2 + lateQ ** 2;
  }
  return real ** 2 + imag ** 2 > threshold ** 2 * earlyPower * latePower;
}

function createAtcDemodulator(
  inputRate,
  { channelSpacingKhz = 25, frequencyOffsetHz = 0 },
) {
  const outputRate = 48_000;
  const bandwidth = channelSpacingKhz === 8.33 ? 7_000 : 10_000;
  const mixer = frequencyOffsetHz ? new FrequencyShifter(inputRate) : null;
  const taps = 151;
  const resampler = getIqResampler(inputRate, outputRate, { legacyTaps: taps });
  const filter = new IqFIRFilter(
    makeLowPassKernel(outputRate, bandwidth / 2, taps),
  );
  const carrierStep = 1 - Math.exp(-1 / (outputRate * 0.008));
  const fadeFrames = Math.round(outputRate * 0.004);
  const carrierLag = Math.round(outputRate * 0.001);
  const holdFrames = Math.round(outputRate * 0.12);
  const minCarrierLevel = 1 / 128;
  let carrier;
  let fade = 0;
  let hold = 0;

  return {
    demodulate(samplesI, samplesQ) {
      mixer?.inPlace(samplesI, samplesQ, -frequencyOffsetHz);
      const [i, q] = resampler.resample(samplesI, samplesQ);
      if (!i.length) return { left: i, snr: null };
      const widebandPower = getPower(i, q);
      filter.inPlace(i, q);
      const channelPower = getPower(i, q);
      const snr = (channelPower * outputRate) / (widebandPower * bandwidth);
      const hasCarrier =
        channelPower > minCarrierLevel ** 2 &&
        hasAtcCarrier(i, q, carrierLag, hold > 0 ? 0.25 : 0.4);
      let sum = 0;
      for (let index = 0; index < i.length; index += 1) {
        i[index] = Math.sqrt(i[index] * i[index] + q[index] * q[index]);
        sum += i[index];
      }

      // Seed the carrier from actual samples. Use the current block's level
      // for gain as soon as a transmission starts, even after a quiet block.
      const mean = sum / i.length;
      carrier ??= mean;
      const gain = 1 / Math.max(mean, carrier, minCarrierLevel);
      for (let index = 0; index < i.length; index += 1) {
        const amplitude = i[index];
        carrier += carrierStep * (amplitude - carrier);
        const audio = (amplitude - carrier) * gain;
        // Keep a short tail between transmissions and ramp both edges.
        const open = hasCarrier || index < hold;
        fade = Math.max(0, Math.min(fade + (open ? 1 : -1), fadeFrames));
        i[index] = fade
          ? Math.max(-0.95, Math.min(0.95, audio)) * (fade / fadeFrames)
          : 0;
      }
      hold = hasCarrier ? holdFrames : Math.max(0, hold - i.length);
      return { left: i, snr };
    },
  };
}

function configure(nextMode, nextSampleRate, location, tuning = {}) {
  const selectedMode =
    nextMode === 'atc' || nextMode === 'adsb' ? nextMode : 'fm';
  const modeChanged = mode !== selectedMode;
  mode = selectedMode;
  sampleRate =
    Number(nextSampleRate) || (mode === 'adsb' ? 2_000_000 : 2_048_000);
  receiverLocation = location || receiverLocation;
  atcTuning = tuning;
  blockCount = 0;
  demodulator =
    mode === 'fm'
      ? getDemod(sampleRate, 48_000, { ...getMode('WBFM'), stereo: false })
      : null;
  if (mode === 'atc') demodulator = createAtcDemodulator(sampleRate, atcTuning);
  if (modeChanged) {
    adsbStream.reset();
    aircraft.clear();
  }
}

function normalizedIq(buffer) {
  const bytes = new Uint8Array(buffer);
  const length = Math.floor(bytes.length / 2);
  const i = new Float32Array(length);
  const q = new Float32Array(length);
  let power = 0;
  for (let index = 0; index < length; index += 1) {
    i[index] = (bytes[index * 2] - 127.5) / 128;
    q[index] = (bytes[index * 2 + 1] - 127.5) / 128;
    power += i[index] * i[index] + q[index] * q[index];
  }
  return {
    i,
    q,
    iqLevelDbfs: 10 * Math.log10(Math.max(power / Math.max(length, 1), 1e-12)),
  };
}

function sampledIqLevel(buffer) {
  const bytes = new Uint8Array(buffer);
  let power = 0;
  let count = 0;
  for (let index = 0; index + 1 < bytes.length; index += 32) {
    const i = (bytes[index] - 127.5) / 128;
    const q = (bytes[index + 1] - 127.5) / 128;
    power += i * i + q * q;
    count += 1;
  }
  return 10 * Math.log10(Math.max(power / Math.max(count, 1), 1e-12));
}

function audioLevel(samples) {
  let power = 0;
  for (const sample of samples) power += sample * sample;
  return (
    20 *
    Math.log10(Math.max(Math.sqrt(power / Math.max(samples.length, 1)), 1e-12))
  );
}

function publicAircraft() {
  const records = [];
  for (const track of aircraft.values()) {
    const record = recordFromDecoderTrack(track);
    if (record) records.push(record);
  }
  return records;
}

/**
 * Every samples message the controller numbered is acknowledged once, after
 * any decoder output, whatever this worker did with it (FM, ADS-B, nothing,
 * or an error, which still reaches onerror). The controller bounds unacked
 * work, so an acknowledgement must never depend on producing output.
 */
self.onmessage = (event) => {
  const message = event.data || {};
  if (message.type !== 'samples' || !Number.isSafeInteger(message.id)) {
    handleMessage(message);
    return;
  }
  try {
    handleMessage(message);
  } finally {
    self.postMessage({ type: 'ack', id: message.id });
  }
};

function handleMessage(message) {
  if (message.type === 'configure') {
    removeDc = message.removeDc === true;
    if (Number.isSafeInteger(message.tune)) tune = message.tune;
    configure(message.mode, message.sampleRate, message.location, {
      channelSpacingKhz: message.channelSpacingKhz,
      frequencyOffsetHz: message.frequencyOffsetHz,
    });
    return;
  }
  if (message.type === 'location') {
    receiverLocation = message.location || null;
    return;
  }
  if (message.type === 'reset') {
    blockCount = 0;
    tune = message.tune;
    adsbStream.reset();
    if (message.clearAircraft) {
      aircraft.clear();
      decoderStats.positionsRejected = 0;
    }
    if (demodulator) configure(mode, sampleRate, receiverLocation, atcTuning);
    return;
  }
  if (message.type !== 'samples' || !(message.buffer instanceof ArrayBuffer))
    return;

  blockCount += 1;
  if (demodulator) {
    // Only seek reads spectra: skip the FFT and its transfer otherwise.
    const bins =
      mode === 'fm' && message.spectrum === true && blockCount % 3 === 0
        ? analyzeSpectrum(message.buffer, { removeDc })
        : null;
    const { i, q, iqLevelDbfs } = normalizedIq(message.buffer);
    const decoded = demodulator.demodulate(i, q, 0);
    // The demodulator owns pooled output arrays. Transfer a copy so detaching
    // the message buffer cannot invalidate the pool used by the next block.
    const samples = new Float32Array(decoded.left);
    self.postMessage(
      {
        type: mode,
        samples,
        bins,
        tune,
        snr:
          Number.isFinite(decoded.snr) && decoded.snr > 0
            ? 10 * Math.log10(decoded.snr)
            : null,
        diagnostics:
          blockCount % 15 === 0
            ? {
                workerBlocks: blockCount,
                iqLevelDbfs,
                audioLevelDbfs: audioLevel(samples),
              }
            : null,
      },
      [samples.buffer, ...(bins ? [bins.buffer] : [])],
    );
    return;
  }

  const now = Date.now();
  let decodedCount = 0;
  for (const bytes of adsbStream.extract(message.buffer, sampleRate, {
    removeDc,
  })) {
    const decoded = decodeAdsbMessage(bytes, { receivedAt: now });
    if (!decoded) continue;
    updateAircraftTrack(aircraft, decoded, receiverLocation, decoderStats);
    decodedCount += 1;
  }
  const removed = pruneAircraftTracks(aircraft, now);
  if (decodedCount || removed || blockCount % 30 === 0) {
    self.postMessage({
      type: 'adsb',
      tune,
      aircraft: publicAircraft(),
      decodedCount,
      positionsRejected: decoderStats.positionsRejected,
      diagnostics:
        blockCount % 30 === 0
          ? {
              workerBlocks: blockCount,
              iqLevelDbfs: sampledIqLevel(message.buffer),
            }
          : null,
    });
  }
}

configure(mode, sampleRate, receiverLocation);
// Module loaded and configured: the controller may start sending blocks.
self.postMessage({ type: 'ready' });
