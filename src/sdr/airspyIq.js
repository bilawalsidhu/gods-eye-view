export const AIRSPY_BASEBAND_RATE = 2_000_000;
export const AIRSPY_ADSB_OVERSAMPLE_RATE = 4_000_000;

const ADC_MIDSCALE = 2048;
const CUTOFF_HZ = 900_000;
const FILTER_HALF_WIDTH_SECONDS = 4e-6;

// Fuse the real-IF mixer with the low-pass resampler. At Fs/4, each sample
// contributes to only I or Q, with alternating signs within each component.
function resampleKernel(rawRate, radius, fraction, cutoffHz) {
  const taps = new Float32Array(4 * Math.ceil((2 * radius + 2) / 4));
  const cutoff = cutoffHz / rawRate;
  let sum = 0;
  for (let tap = 0; tap < taps.length; tap++) {
    const distance = tap - radius - fraction;
    if (Math.abs(distance) >= radius) continue;
    const angle = (Math.PI * distance) / radius;
    const window = 0.42 + 0.5 * Math.cos(angle) + 0.08 * Math.cos(2 * angle);
    const sinc =
      distance === 0
        ? 2 * cutoff
        : Math.sin(2 * Math.PI * cutoff * distance) / (Math.PI * distance);
    taps[tap] = window * sinc;
    sum += taps[tap];
  }
  // Factor two compensates for mixing one side of a real IF into baseband.
  const gain = 2 / (ADC_MIDSCALE * sum);
  const signOrigin = fraction === 0 ? radius : 0;
  for (let tap = 0; tap < taps.length; tap++)
    taps[tap] *= (tap - signOrigin) & 2 ? -gain : gain;
  return taps;
}

/**
 * Convert the R2's unpacked 12-bit real ADC stream to interleaved Float32 IQ.
 * The firmware advertises complex rates while USB supplies twice as many real
 * samples. The 4 MS/s output lets Mode S examine two 2 MS/s sampling phases.
 * Use one converter per continuous receive stream.
 */
export class AirspyIqConverter {
  constructor(sampleRate, { outputRate = AIRSPY_BASEBAND_RATE } = {}) {
    if (sampleRate !== 2_500_000 && sampleRate !== 10_000_000)
      throw new RangeError('Unsupported Airspy R2 IQ sample rate');
    if (
      outputRate !== AIRSPY_BASEBAND_RATE &&
      outputRate !== AIRSPY_ADSB_OVERSAMPLE_RATE
    )
      throw new RangeError('Unsupported Airspy R2 IQ output rate');

    const rawRate = 2 * sampleRate;
    const oversampling = outputRate === AIRSPY_ADSB_OVERSAMPLE_RATE;
    // At 20 MS/s, the wider Mode S transition band allows a shorter filter.
    const halfWidth =
      oversampling && sampleRate === 10_000_000
        ? FILTER_HALF_WIDTH_SECONDS / 2
        : FILTER_HALF_WIDTH_SECONDS;
    const radius = 2 * Math.ceil((rawRate * halfWidth) / 2);
    // Keep more of a Mode S pulse's bandwidth in the oversampled output.
    // The real IF can represent offsets only up to the Fs/4 carrier itself.
    const cutoff =
      outputRate === AIRSPY_BASEBAND_RATE
        ? CUTOFF_HZ
        : Math.min(1_400_000, (0.9 * rawRate) / 4);
    // Both output rates advance by an exact integer number of quarter-samples.
    this._stride = (4 * rawRate) / outputRate;
    this._radius = radius;
    const wholeKernel = resampleKernel(rawRate, radius, 0, cutoff);
    // At integer positions each symmetric sample pair shares its tap weight.
    this._halfKernel = wholeKernel.slice(radius, 2 * radius + 1);
    this._kernels = [null];
    for (
      let quarter = this._stride & 3;
      this._kernels[quarter] === undefined;
      quarter = (quarter + this._stride) & 3
    )
      this._kernels[quarter] = resampleKernel(
        rawRate,
        radius,
        quarter / 4,
        cutoff,
      );
    this._history = new Int16Array(wholeKernel.length - 1);
    this._input = new Int16Array(0);
    this.reset();
  }

  reset() {
    this._history.fill(0);
    this._offset = 0;
    this._phase = -this._history.length & 3;
  }

  /** @param {DataView} block Little-endian ADC words from WebUSB. */
  convert(block) {
    if (!(block instanceof DataView) || block.byteLength % 2)
      throw new TypeError('Expected complete Airspy ADC words');

    const rawCount = block.byteLength / 2;
    const historyCount = this._history.length;
    const inputLength = historyCount + rawCount;
    if (this._input.length < inputLength)
      this._input = new Int16Array(inputLength);
    const input = this._input;
    input.set(this._history);
    for (let index = 0; index < rawCount; index++) {
      input[historyCount + index] =
        (block.getUint16(2 * index, true) & 0xfff) - ADC_MIDSCALE;
    }

    const end = 4 * rawCount;
    let offset = this._offset;
    const count = Math.max(0, Math.ceil((end - offset) / this._stride));
    const iq = new Float32Array(2 * count);
    for (let index = 0; index < iq.length; index += 2) {
      const start = offset >> 2;
      const taps = this._kernels[offset & 3];
      let phase = this._phase + start;
      let even = 0;
      let odd = 0;
      if (taps) {
        for (let tap = 0; tap < taps.length; tap += 2) {
          const source = start + tap;
          even += input[source] * taps[tap];
          odd += input[source + 1] * taps[tap + 1];
        }
      } else {
        const centre = start + this._radius;
        const half = this._halfKernel;
        phase += this._radius;
        even = input[centre] * half[0];
        for (let tap = 1; tap < half.length; tap += 2) {
          const next = tap + 1;
          odd += (input[centre + tap] - input[centre - tap]) * half[tap];
          even += (input[centre + next] + input[centre - next]) * half[next];
        }
      }

      // libairspy's mixer uses the positive Fs/4 rotation. The R820T's
      // high-side LO inverts the real IF, so this preserves RF offset signs.
      switch (phase & 3) {
        case 0:
          iq[index] = -even;
          iq[index + 1] = -odd;
          break;
        case 1:
          iq[index] = odd;
          iq[index + 1] = -even;
          break;
        case 2:
          iq[index] = even;
          iq[index + 1] = odd;
          break;
        case 3:
          iq[index] = -odd;
          iq[index + 1] = even;
          break;
      }
      offset += this._stride;
    }

    this._history.set(input.subarray(rawCount, inputLength));
    this._offset = offset - end;
    this._phase = (this._phase + rawCount) & 3;
    return iq;
  }
}
