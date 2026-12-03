/** Resolve a vessel's Wikidata identity to a licensed Wikimedia Commons photo. */
const SPARQL = 'https://query.wikidata.org/sparql';
const COMMONS_API = 'https://commons.wikimedia.org/w/api.php';
const FILE_PATH = '/wiki/Special:FilePath/';
/** Image width asked for, as the Open Vessel Photos lookup asks. */
const IMAGE_WIDTH = 800;
/** Bound each thumbnail to an 800 px box. */
const IMAGE_MAX_HEIGHT = 800;
const MATCH_LIMIT = 20;
const MMSI = /^\d{9}$/;
/** An IMO ship number: seven digits. */
export const IMO = /^\d{7}$/;

const NO_PHOTO = Object.freeze({ found: false });

/**
 * The ships matching an MMSI or IMO, one row per ship and match, with an
 * image when it has one. Returns null
 * when neither is a valid number (the query holds only those digits).
 * @param {string} mmsi
 * @param {string} [imo]
 * @returns {?string}
 */
export function wikidataShipQueryUrl(mmsi, imo = '') {
  const ids = [];
  if (IMO.test(String(imo)))
    ids.push(`{ ?ship wdt:P458 "${imo}" . BIND("imo" AS ?by) }`);
  if (MMSI.test(String(mmsi)))
    ids.push(`{ ?ship wdt:P587 "${mmsi}" . BIND("mmsi" AS ?by) }`);
  if (!ids.length) return null;
  const query = `SELECT ?ship ?by (MIN(STR(?file)) AS ?image) (GROUP_CONCAT(DISTINCT ?imoValue; separator=" ") AS ?shipImo) WHERE { ${ids.join(' UNION ')} OPTIONAL { ?ship wdt:P18 ?file . } OPTIONAL { ?ship wdt:P458 ?imoValue . } } GROUP BY ?ship ?by LIMIT ${MATCH_LIMIT}`;
  return `${SPARQL}?format=json&query=${encodeURIComponent(query)}`;
}

function commonsFile(value) {
  if (typeof value !== 'string') return null;
  try {
    const url = new URL(value);
    if (
      url.hostname !== 'commons.wikimedia.org' ||
      !url.pathname.startsWith(FILE_PATH)
    )
      return null;
    return decodeURIComponent(url.pathname.slice(FILE_PATH.length)) || null;
  } catch {
    return null;
  }
}

/** Choose a file only when the matching ship is unambiguous. */
export function wikidataShipImage(payload, imo = '') {
  const bindings = payload?.results?.bindings;
  // A full page can hide another ship with the same identifier.
  if (!Array.isArray(bindings) || bindings.length >= MATCH_LIMIT) return null;
  const ships = new Map();
  for (const row of bindings) {
    const id = row.ship?.value;
    const by = row.by?.value;
    const file = commonsFile(row.image?.value);
    if (!id || (by !== 'imo' && by !== 'mmsi')) continue;
    if (!ships.has(id))
      ships.set(id, { matches: new Set(), imos: new Set(), files: [] });
    const ship = ships.get(id);
    ship.matches.add(by);
    for (const value of String(row.shipImo?.value || '').split(/\s+/))
      if (IMO.test(value)) ship.imos.add(value);
    if (file) ship.files.push(file);
  }
  const all = [...ships.values()];
  const validImo = IMO.test(imo);
  let matches = validImo ? all.filter((ship) => ship.matches.has('imo')) : [];
  if (!matches.length) matches = all.filter((ship) => ship.matches.has('mmsi'));
  if (matches.length !== 1) return null;
  const [ship] = matches;
  if (
    validImo &&
    !ship.matches.has('imo') &&
    ship.imos.size &&
    !ship.imos.has(imo)
  )
    return null;
  return ship.files.sort()[0] ?? null;
}

/** The Commons query for a file's resized image, page, author and licence. */
export function commonsImageInfoUrl(file) {
  const params = new URLSearchParams({
    action: 'query',
    format: 'json',
    origin: '*',
    prop: 'imageinfo',
    iiprop: 'url|extmetadata',
    iiextmetadatafilter: 'Artist|Attribution|LicenseShortName',
    iiurlwidth: String(IMAGE_WIDTH),
    iiurlheight: String(IMAGE_MAX_HEIGHT),
    titles: `File:${file}`,
  });
  return `${COMMONS_API}?${params}`;
}

export const COMMONS_PAGE_HOST = 'commons.wikimedia.org';
/** Where Commons serves resized images. */
export const COMMONS_IMAGE_HOSTS = Object.freeze([
  'thumb.wikimedia.org',
  'upload.wikimedia.org',
]);

/** An `https:` URL on exactly one of `hosts`, or null. */
export function httpsUrlOn(hosts, value) {
  if (typeof value !== 'string' || !value) return null;
  let url;
  try {
    url = new URL(value);
  } catch {
    return null;
  }
  return url.protocol === 'https:' &&
    !url.username &&
    !url.password &&
    !url.port &&
    [hosts].flat().includes(url.hostname)
    ? url
    : null;
}

/** Commons metadata as plain text: its HTML (an author's link) stripped. */
function plain(value) {
  return typeof value === 'string'
    ? value
        .replace(/<[^>]*>/g, '')
        .replace(/&amp;/g, '&')
        .replace(/&quot;/g, '"')
        .replace(/&#0?39;/g, "'")
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/\s+/g, ' ')
        .trim()
    : '';
}

/** A Commons file needs a credit unless its licence releases it into the public domain. */
export function hasCommonsCredit(licence, photographer) {
  return Boolean(
    photographer ||
    /^(?:CC0(?: 1\.0)?|Public domain(?: mark(?: 1\.0)?)?|PDM(?: 1\.0)?)$/i.test(
      licence,
    ),
  );
}

export function dimension(value) {
  const number = Number(value);
  return Number.isFinite(number) && number > 0 ? Math.round(number) : null;
}

/**
 * Read a Commons image-info answer into the photo every surface shows.
 * @param {*} payload Commons API JSON.
 * @returns {{found: true, src: string, width: ?number, height: ?number,
 *   photographer: string, licence: string, link: string} | {found: false}}
 */
export function parseCommonsPhoto(payload) {
  const pages = payload?.query?.pages;
  const page =
    pages && typeof pages === 'object' ? Object.values(pages)[0] : null;
  const info = page?.imageinfo?.[0];
  if (!info) return NO_PHOTO;
  const image = httpsUrlOn(COMMONS_IMAGE_HOSTS, info.thumburl);
  const link = httpsUrlOn(COMMONS_PAGE_HOST, info.descriptionurl);
  const meta = info.extmetadata || {};
  const licence = plain(meta.LicenseShortName?.value);
  const photographer =
    plain(meta.Attribution?.value) || plain(meta.Artist?.value);
  if (!image || !link || !licence || !hasCommonsCredit(licence, photographer))
    return NO_PHOTO;
  const width = dimension(info.thumbwidth);
  const height = dimension(info.thumbheight);
  if (!width || !height || width > IMAGE_WIDTH || height > IMAGE_MAX_HEIGHT)
    return NO_PHOTO;
  // Commons adds tracking parameters to its image links: the image is the path.
  image.search = '';
  image.hash = '';
  return {
    found: true,
    src: image.href,
    width,
    height,
    photographer,
    licence,
    link: link.href,
  };
}
