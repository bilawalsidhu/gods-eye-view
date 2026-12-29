/** Whether a place search that matched only part of a name found the place asked for. */

/** Words too common to tie a place found to the name asked. */
const PLACE_STOPWORDS = new Set(['the', 'of', 'in', 'at', 'on', 'and']);

/** A name's words, lowercased and without accents. */
function placeWords(text) {
  return String(text || '')
    .normalize('NFD')
    .replace(/\p{M}/gu, '')
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((word) => word.length >= 2 && !PLACE_STOPWORDS.has(word));
}

/** Levenshtein distance, given up past `limit`. */
function editDistance(a, b, limit) {
  if (Math.abs(a.length - b.length) > limit) return limit + 1;
  let row = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    const next = [i];
    for (let j = 1; j <= b.length; j++)
      next[j] = Math.min(
        row[j] + 1,
        next[j - 1] + 1,
        row[j - 1] + (a[i - 1] === b[j - 1] ? 0 : 1),
      );
    row = next;
  }
  return row[b.length];
}

/** Whether a word of the name asked is a word of the place found, or nearly. */
function wordNamed(asked, found) {
  if (asked === found) return true;
  if (asked.length < 4 || found.length < 4) return false;
  if (found.startsWith(asked) || asked.startsWith(found)) return true;
  const limit = asked.length >= 8 ? 2 : 1;
  return editDistance(asked, found, limit) <= limit;
}

/**
 * A geocode outcome whose place matches the name only in part
 * (`partial_match`, Google's mark) and plainly names something else is a
 * miss: no word of the name asked, before its first comma, is in the place's
 * own name (accents, case and a letter or two aside; its address does not
 * count, so a church in Hamburg is not the "Port of Hamburg"), or a short
 * Latin-letter code ("LHR") found something other than an airport carrying
 * that code. Any other partial match ("Tokio" for Tokyo) stands.
 */
export function exactPlace(outcome, query) {
  const place = outcome?.place;
  if (place?.partial_match !== true) return outcome;
  const said = String(query || '').trim();
  const asked = placeWords(said.split(',')[0]);
  const code =
    asked.length === 1 &&
    /^[A-Za-z]{2,4}$/.test(said) &&
    (said === said.toUpperCase() || !/[aeiouy]/i.test(said));
  const label = String(place.label || '');
  const own = placeWords(place.name || label.split(',')[0]);
  const named = code
    ? (place.types || []).includes('airport') &&
      placeWords(`${place.name || ''} ${label}`).includes(asked[0])
    : asked.some((word) => own.some((other) => wordNamed(word, other)));
  return named ? outcome : { ...outcome, place: null, answered: true };
}
