import { airspyGainRegisters } from './gain.js';
import { withUsbDeadline } from './usbDevices.js';

/** Airspy One family USB ID. The firmware rate table identifies the R2 profile. */
export const AIRSPY_R2_USB_FILTERS = Object.freeze([
  Object.freeze({ vendorId: 0x1d50, productId: 0x60a1 }),
]);

// USB protocol follows libairspy v1.0.10. See THIRD_PARTY_NOTICES.md.
const REQUEST = {
  RECEIVER_MODE: 1,
  SET_SAMPLE_RATE: 12,
  SET_FREQUENCY: 13,
  SET_LNA_GAIN: 14,
  SET_MIXER_GAIN: 15,
  SET_VGA_GAIN: 16,
  SET_LNA_AGC: 17,
  SET_MIXER_AGC: 18,
  GPIO_WRITE: 21,
  GET_SAMPLE_RATES: 25,
  SET_PACKING: 26,
};
const RX_ENDPOINT = 1;
const RX_OFF = 0;
const RX_ON = 1;
const BIAS_GPIO = (1 << 5) | 13; // Port 1, pin 13, as used by libairspy.
const R2_SAMPLE_RATE = 10_000_000;
const MAX_SAMPLE_RATES = 64;
export const AIRSPY_RAW_BLOCK_BYTES = 262_144;

export class AirspyR2ProfileError extends Error {}

function vendorRequest(request, value = 0, index = 0) {
  return { requestType: 'vendor', recipient: 'device', request, value, index };
}

function frequencyPayload(frequencyHz) {
  if (
    !Number.isInteger(frequencyHz) ||
    frequencyHz < 24_000_000 ||
    frequencyHz > 1_700_000_000
  )
    throw new RangeError('Airspy R2 frequency is outside the native RX range');
  const data = new DataView(new ArrayBuffer(4));
  data.setUint32(0, frequencyHz, true);
  return data;
}

/**
 * Claim an Airspy with the R2 firmware rate profile for reception. Callers must
 * drain outstanding reads before control work. A live transfer failure requires
 * closing the session. USB blocks contain little-endian 12-bit real ADC samples
 * in 16-bit words. The advertised rates are the corresponding complex IQ rates.
 */
export async function openAirspyR2(device, { timeoutMs = 5_000 } = {}) {
  const [{ vendorId, productId }] = AIRSPY_R2_USB_FILTERS;
  if (device?.vendorId !== vendorId || device.productId !== productId)
    throw new Error('USB device is not from the Airspy One family');
  if (device.opened) throw new Error('Airspy R2 is already open');
  let receiving = false;
  let closing = null;

  function activeDevice() {
    if (closing || !device) throw new Error('Airspy R2 is closed');
    return device;
  }

  const deadline = (promise, operation) =>
    withUsbDeadline(promise, timeoutMs, `Airspy R2 ${operation} stalled`);

  async function write(raw, request, { value = 0, index = 0, data } = {}) {
    const result = await deadline(
      raw.controlTransferOut(vendorRequest(request, value, index), data),
      `USB request ${request}`,
    );
    if (
      result.status !== 'ok' ||
      result.bytesWritten !== (data?.byteLength ?? 0)
    )
      throw new Error(`Airspy R2 USB request ${request} failed`);
  }

  async function readControl(request, index, length) {
    const result = await deadline(
      activeDevice().controlTransferIn(
        vendorRequest(request, 0, index),
        length,
      ),
      `USB request ${request}`,
    );
    if (result.status !== 'ok' || result.data?.byteLength !== length)
      throw new Error(`Airspy R2 USB request ${request} failed`);
    return result.data;
  }

  async function command(request, index, expected) {
    const reply = await readControl(request, index, 1);
    if (reply.getUint8(0) !== expected)
      throw new Error(`Airspy R2 rejected USB request ${request}`);
  }

  async function readSampleRates() {
    const countReply = await readControl(REQUEST.GET_SAMPLE_RATES, 0, 4);
    const count = countReply.getUint32(0, true);
    if (count < 1 || count > MAX_SAMPLE_RATES)
      throw new Error('Airspy R2 returned an invalid sample rate count');
    const rateTable = await readControl(
      REQUEST.GET_SAMPLE_RATES,
      count,
      count * 4,
    );
    const rates = Array.from({ length: count }, (_, i) =>
      rateTable.getUint32(i * 4, true),
    );
    if (rates.includes(0) || new Set(rates).size !== count)
      throw new Error('Airspy R2 returned an invalid sample rate table');
    if (!rates.includes(R2_SAMPLE_RATE))
      throw new AirspyR2ProfileError(
        'Airspy firmware does not advertise the R2 sample rate',
      );
    return Object.freeze(rates);
  }

  async function writeGain({ lna, mixer, vga, lnaAgc, mixerAgc }) {
    // The tuner register requests return zero for success. Rate and packing
    // requests use a separate firmware convention and acknowledge with one.
    await command(REQUEST.SET_MIXER_AGC, Number(mixerAgc), 0);
    await command(REQUEST.SET_LNA_AGC, Number(lnaAgc), 0);
    await command(REQUEST.SET_VGA_GAIN, vga, 0);
    await command(REQUEST.SET_MIXER_GAIN, mixer, 0);
    await command(REQUEST.SET_LNA_GAIN, lna, 0);
  }

  async function pauseAndClearRx() {
    if (receiving) {
      await write(activeDevice(), REQUEST.RECEIVER_MODE, { value: RX_OFF });
      receiving = false;
    }
    await deadline(
      activeDevice().clearHalt('in', RX_ENDPOINT),
      'USB endpoint reset',
    );
  }

  async function startRx() {
    // Close still attempts RX off if the firmware starts despite a USB failure.
    receiving = true;
    await write(activeDevice(), REQUEST.RECEIVER_MODE, { value: RX_ON });
  }

  function close() {
    closing ??= Promise.resolve().then(async () => {
      try {
        if (device && receiving)
          await write(device, REQUEST.RECEIVER_MODE, { value: RX_OFF });
      } finally {
        if (device) await deadline(device.close(), 'USB close');
      }
    });
    return closing;
  }

  let sampleRates;
  try {
    await deadline(device.open(), 'USB open');
    if (device.configuration?.configurationValue !== 1)
      await deadline(device.selectConfiguration(1), 'USB configuration');
    await deadline(device.claimInterface(0), 'USB interface claim');
    sampleRates = await readSampleRates();
    await write(device, REQUEST.RECEIVER_MODE, { value: RX_OFF });
    await write(device, REQUEST.GPIO_WRITE, { index: BIAS_GPIO });
    await command(REQUEST.SET_PACKING, 0, 1);
  } catch (error) {
    await close().catch(() => {});
    throw error;
  }

  return {
    sampleRates,

    async configure({ sampleRate, frequencyHz, gain }) {
      const rateIndex = sampleRates.indexOf(sampleRate);
      if (rateIndex < 0)
        throw new RangeError('Unsupported Airspy R2 sample rate');
      const data = frequencyPayload(frequencyHz);
      const registers = airspyGainRegisters(gain);
      if (!registers) throw new RangeError('Invalid Airspy R2 gain');

      await pauseAndClearRx();
      await command(REQUEST.SET_SAMPLE_RATE, rateIndex, 1);
      await write(activeDevice(), REQUEST.SET_FREQUENCY, { data });
      await writeGain(registers);
      await startRx();
    },

    async setCenterFrequency(frequencyHz) {
      const data = frequencyPayload(frequencyHz);
      await pauseAndClearRx();
      await write(activeDevice(), REQUEST.SET_FREQUENCY, { data });
      await startRx();
      return frequencyHz;
    },

    async setRxGain(gain) {
      const registers = airspyGainRegisters(gain);
      if (!registers) throw new RangeError('Invalid Airspy R2 gain');
      await writeGain(registers);
    },

    async readRawBlock() {
      const raw = activeDevice();
      if (!receiving) throw new Error('Airspy R2 is not receiving');
      const result = await deadline(
        raw.transferIn(RX_ENDPOINT, AIRSPY_RAW_BLOCK_BYTES),
        'raw sample read',
      );
      activeDevice();
      if (
        result.status !== 'ok' ||
        result.data?.byteLength !== AIRSPY_RAW_BLOCK_BYTES
      )
        throw new Error('Airspy R2 raw sample transfer failed');
      return result.data;
    },

    // The controller can discard this handle before falling back to raw close.
    fenceUsb() {
      device = null;
    },

    close,
  };
}
