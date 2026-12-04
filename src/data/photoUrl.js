/**
 * Checks shared by the photo readers (Wikimedia Commons, Planespotters): an
 * `https:` URL on an expected host, and an image dimension. Pure: no fetch,
 * no DOM.
 */

/** The parsed `https:` URL, or null for anything else or with userinfo/port. */
export function httpsUrl(value) {
  if (typeof value !== 'string' || !value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  if (url.protocol !== 'https:' || url.username || url.password || url.port)
    return null;
  return url;
}

/** An `https:` URL on exactly one of `hosts`, or null. */
export function httpsUrlOn(hosts, value) {
  const url = httpsUrl(value);
  return url && [hosts].flat().includes(url.hostname) ? url : null;
}

/** A positive size in whole pixels, or null. */
export function dimension(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
}
