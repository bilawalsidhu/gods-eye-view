import '@jtarrio/signals/demod/demodulator.js';
import { getDemod, getMode } from '@jtarrio/signals/demod/modes.js';
import {
  AdsbStreamDecoder,
  decodeAdsbMessage,
  pruneAircraftTracks,
  updateAircraftTrack,
} from './adsbDecoder.js';
import {
  AIRSPY_ADSB_OVERSAMPLE_RATE,
  AIRSPY_BASEBAND_RATE,
  AirspyIqConverter,
} from './airspyIq.js';
import { analyzeSpectrum } from './spectrum.js';
import { recordFromDecoderTrack } from '../sources/adsbRecords.js';

let mode = 'fm';
let sampleRate = 2_048_000;
let receiverLocation = null;
let demodulator = null;
let airspyConverter = null;
let blockCount = 0;
let removeDc = false;
let tune = 0;
const aircraft = new Map();
// Positions refused by the decoder's speed check since the last clear.
const decoderStats = { positionsRejected: 0 };
const adsbStream = new AdsbStreamDecoder();

function configure(nextMode, nextSampleRate, location, airspySampleRate) {
  const modeChanged = mode !== (nextMode === 'adsb' ? 'adsb' : 'fm');
  mode = nextMode === 'adsb' ? 'adsb' : 'fm';
  const airspyOutputRate =
    mode === 'adsb' ? AIRSPY_ADSB_OVERSAMPLE_RATE : AIRSPY_BASEBAND_RATE;
  airspyConverter =
    airspySampleRate === undefined
      ? null
      : new AirspyIqConverter(airspySampleRate, {
          outputRate: airspyOutputRate,
        });
  sampleRate = airspyConverter
    ? airspyOutputRate
    : Number(nextSampleRate) || (mode === 'adsb' ? 2_000_000 : 2_048_000);
  receiverLocation = location || receiverLocation;
  blockCount = 0;
  resetFmDemodulator();
  adsbStream.reset();
  if (modeChanged) aircraft.clear();
}

function resetFmDemodulator() {
  demodulator =
    mode === 'fm'
      ? getDemod(sampleRate, 48_000, { ...getMode('WBFM'), stereo: false })
      : null;
}

function normalizedIq(iq) {
  const float = iq instanceof Float32Array;
  const center = float ? 0 : 127.5;
  const scale = float ? 1 : 1 / 128;
  const length = Math.floor(iq.length / 2);
  const i = new Float32Array(length);
  const q = new Float32Array(length);
  let power = 0;
  for (let index = 0; index < length; index += 1) {
    i[index] = (iq[index * 2] - center) * scale;
    q[index] = (iq[index * 2 + 1] - center) * scale;
    power += i[index] * i[index] + q[index] * q[index];
  }
  return {
    i,
    q,
    iqLevelDbfs: 10 * Math.log10(Math.max(power / Math.max(length, 1), 1e-12)),
  };
}

function sampledIqLevel(iq) {
  const float = iq instanceof Float32Array;
  const center = float ? 0 : 127.5;
  const scale = float ? 1 : 1 / 128;
  let power = 0;
  let count = 0;
  for (let index = 0; index + 1 < iq.length; index += 32) {
    const i = (iq[index] - center) * scale;
    const q = (iq[index + 1] - center) * scale;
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
    configure(
      message.mode,
      message.sampleRate,
      message.location,
      message.airspySampleRate,
    );
    return;
  }
  if (message.type === 'location') {
    receiverLocation = message.location || null;
    return;
  }
  if (message.type === 'reset') {
    blockCount = 0;
    tune = message.tune;
    airspyConverter?.reset();
    adsbStream.reset();
    if (message.clearAircraft) {
      aircraft.clear();
      decoderStats.positionsRejected = 0;
    }
    if (mode === 'fm') resetFmDemodulator();
    return;
  }
  if (message.type !== 'samples' || !(message.buffer instanceof ArrayBuffer))
    return;

  const airspyIq = airspyConverter?.convert(new DataView(message.buffer));
  const iq = airspyIq ?? new Uint8Array(message.buffer);
  if (iq.length < 2) return;
  blockCount += 1;
  if (mode === 'fm') {
    // Only seek reads spectra: skip the FFT and its transfer otherwise.
    const bins =
      message.spectrum === true && blockCount % 3 === 0 && iq.length >= 4
        ? analyzeSpectrum(airspyIq ?? message.buffer, { removeDc })
        : null;
    const { i, q, iqLevelDbfs } = normalizedIq(iq);
    const decoded = demodulator.demodulate(i, q, 0);
    // The demodulator owns pooled output arrays. Transfer a copy so detaching
    // the message buffer cannot invalidate the pool used by the next block.
    const samples = new Float32Array(decoded.left);
    self.postMessage(
      {
        type: 'fm',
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
  const frames = airspyIq
    ? adsbStream.extractOversampled(airspyIq)
    : adsbStream.extract(message.buffer, sampleRate, { removeDc });
  for (const bytes of frames) {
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
              iqLevelDbfs: sampledIqLevel(iq),
            }
          : null,
    });
  }
}

configure(mode, sampleRate, receiverLocation);
// Module loaded and configured: the controller may start sending blocks.
self.postMessage({ type: 'ready' });
