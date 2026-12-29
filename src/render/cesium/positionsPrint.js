/**
 * @module render/cesium/positionsPrint
 * @description A print of a line's positions: their count and two hashes of
 * their bits, 64 bits in all, in place of a copy of them. It tells whether
 * another array holds the same numbers to the bit (as `Object.is` tells
 * them apart: 0 and -0 differ, NaN is itself), missing a change once in
 * 2^64.
 */

/** A number and its two words, read here so a print makes nothing. */
const NUMBER = new Float64Array(1);
const WORDS = new Int32Array(NUMBER.buffer);

export class PositionsPrint {
  constructor() {
    this.length = 0;
    // Two 32-bit hashes.
    this.a = 0;
    this.b = 0;
  }

  /**
   * Take the print of `positions`.
   * @param {Float64Array} positions
   * @returns {PositionsPrint} This print.
   */
  take(positions) {
    // Two hashes of MurmurHash3's shape, with constants and turns of their
    // own: each word is mixed before it is added, so changes to two words
    // do not undo each other as they do in a plain multiply-and-add.
    let a = 0x9747b28c | 0;
    let b = 0x2f0b4c47 | 0;
    for (let i = 0; i < positions.length * 2; i++) {
      if ((i & 1) === 0) NUMBER[0] = positions[i >> 1];
      const word = WORDS[i & 1];
      let k = Math.imul(word, 0xcc9e2d51);
      k = Math.imul((k << 15) | (k >>> 17), 0x1b873593);
      a ^= k;
      a = (Math.imul((a << 13) | (a >>> 19), 5) + 0xe6546b64) | 0;
      k = Math.imul(word, 0x239b961b);
      k = Math.imul((k << 16) | (k >>> 16), 0xab0e9789 | 0);
      b ^= k;
      b = (Math.imul((b << 19) | (b >>> 13), 5) + 0x561ccd1b) | 0;
    }
    this.length = positions.length;
    this.a = a;
    this.b = b;
    return this;
  }

  /**
   * Whether `positions` are the numbers this is the print of.
   * @param {Float64Array|Array<object>} positions
   * @returns {boolean}
   */
  matches(positions) {
    if (!(positions instanceof Float64Array)) return false;
    if (positions.length !== this.length) return false;
    OTHER.take(positions);
    return OTHER.a === this.a && OTHER.b === this.b;
  }
}

/** The print `matches` takes of what it is given. */
const OTHER = new PositionsPrint();
