/**
 * A US civil registration (an "N-number") as the aircraft's ICAO 24-bit
 * address. The FAA assigns US addresses by a fixed scheme rather than a
 * table: N1 to N99999 map, in order, onto A00001 to ADF7C7. So a tail number
 * finds the aircraft in any feed that reports addresses, which every live
 * feed does, while the registration itself is reported only by some.
 *
 * An N-number is "N", then one to five characters: a first digit 1 to 9,
 * then digits, and at the end up to two letters (no I or O). Four digits may
 * be followed by one letter; five digits by none.
 */

const LETTERS = 'ABCDEFGHJKLMNPQRSTUVWXYZ'; // no I, no O
const DIGITS = '0123456789';

// How many registrations follow each position, letters included.
const SUFFIX_SIZE = 1 + LETTERS.length * (1 + LETTERS.length); // 601
const BUCKET4_SIZE = 1 + LETTERS.length + DIGITS.length; // 35
const BUCKET3_SIZE = DIGITS.length * BUCKET4_SIZE + SUFFIX_SIZE; // 951
const BUCKET2_SIZE = DIGITS.length * BUCKET3_SIZE + SUFFIX_SIZE; // 10111
const BUCKET1_SIZE = DIGITS.length * BUCKET2_SIZE + SUFFIX_SIZE; // 101711
const FIRST = 0xa00001;

// At most five characters after N: digits only; up to three digits then one
// or two letters; or four digits then one letter.
const SHAPE =
  /^N[1-9](?:[0-9]{0,4}|[0-9]{0,2}[A-HJ-NP-Z]{1,2}|[0-9]{3}[A-HJ-NP-Z])$/;

/** The offset of a one- or two-letter suffix after a digit. */
function suffixOffset(suffix) {
  let offset = (LETTERS.length + 1) * LETTERS.indexOf(suffix[0]) + 1;
  if (suffix.length === 2) offset += LETTERS.indexOf(suffix[1]) + 1;
  return offset;
}

/**
 * The six-hex-character ICAO address (lower case) of a US registration such
 * as "N628TS" or "n89321", or null when `registration` is not an N-number.
 */
export function nNumberToIcao24(registration) {
  const reg = String(registration ?? '')
    .trim()
    .toUpperCase()
    .replace(/[\s-]/g, '');
  if (!SHAPE.test(reg)) return null;
  const rest = reg.slice(1);
  let address = FIRST + (Number(rest[0]) - 1) * BUCKET1_SIZE;
  const sizes = [BUCKET2_SIZE, BUCKET3_SIZE, BUCKET4_SIZE];
  for (let i = 1; i < rest.length; i += 1) {
    const ch = rest[i];
    if (LETTERS.includes(ch)) {
      // The fifth character is a single letter of the last bucket.
      address +=
        i === 4 ? 1 + LETTERS.indexOf(ch) : suffixOffset(rest.slice(i));
      break;
    }
    if (i === 4) {
      address += 1 + LETTERS.length + Number(ch);
      break;
    }
    address += SUFFIX_SIZE + Number(ch) * sizes[i - 1];
  }
  return address.toString(16).padStart(6, '0');
}
