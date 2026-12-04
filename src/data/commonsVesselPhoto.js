/**
 * @module commonsVesselPhoto
 * @description Builds the Wikidata and Wikimedia Commons requests that find a
 * vessel's photo, and reads their answers into the one photo every surface
 * shows. A vessel is found by its IMO number (seven digits) or its MMSI (nine
 * digits): the image (P18) of the Wikidata item with that IMO (P458), else
 * with that MMSI (P587); else a photo (a JPEG file) of the Commons category
 * `IMO <imo>` or of its first subcategory; else a photo of the item's Commons
 * category (P373), the same way.
 *
 * Commons hosts only freely licensed files; a file is still shown only when
 * its metadata names a licence, with its author and licence as the credit and
 * a link to its Commons page. A photo whose image is not on Commons' image
 * hosts (`upload.wikimedia.org`, `thumb.wikimedia.org` for thumbnails), or
 * whose page is not on `commons.wikimedia.org`, is
 * "no photo": nothing arbitrary is ever shown or linked. An image's query
 * string (Commons adds tracking parameters to thumbnails) is dropped.
 * Pure: no fetch, no DOM.
 */

import { dimension, httpsUrlOn } from './photoUrl.js';

/** The only hosts an image may come from: Commons' files and thumbnails. */
const IMAGE_HOSTS = Object.freeze([
  'upload.wikimedia.org',
  'thumb.wikimedia.org',
]);
/** The only host a photo may link to. */
const PAGE_HOST = 'commons.wikimedia.org';
/** The Commons API, with `origin=*` for an anonymous cross-origin read. */
const COMMONS_API = `https://${PAGE_HOST}/w/api.php`;
/** The Wikidata API, with `origin=*` for an anonymous cross-origin read. */
const WIKIDATA_API = 'https://www.wikidata.org/w/api.php';
/** The image width asked for: sharp in the panel on a 2× screen. */
export const IMAGE_WIDTH = 800;
/** Files whose image info one request reads at most. */
export const FILES_PER_REQUEST = 10;
/** The files a Wikidata item's image (P18) may be: its editors chose it. */
const ITEM_IMAGE_FILE = /\.(?:jpe?g|png|webp)$/i;
/** The files taken from a category: photos only. A ship's category also
 *  holds PNG, WebP and SVG diagrams and drawings, which are not photos. */
const CATEGORY_PHOTO_FILE = /\.jpe?g$/i;

const NO_PHOTO = Object.freeze({ found: false });

/** A vessel's IMO number: seven digits. */
export const IMO = /^\d{7}$/;
/** A vessel's MMSI: nine digits. */
export const MMSI = /^\d{9}$/;

/** How Wikimedia's APIs ask a browser client to name itself. */
export const WIKIMEDIA_HEADERS = Object.freeze({
  'Api-User-Agent':
    'GodsEyeView (https://github.com/bilawalsidhu/gods-eye-view)',
});

/** `key=value` pairs joined with `&`, each value percent-encoded. */
function queryString(params) {
  return Object.entries(params)
    .map(([key, value]) => `${key}=${encodeURIComponent(value)}`)
    .join('&');
}

/**
 * The vessel's ids that can be asked for: a seven-digit IMO and a nine-digit
 * MMSI, each '' when absent or malformed.
 * @param {{imo?: *, mmsi?: *}} ids
 * @returns {{imo: string, mmsi: string}}
 */
export function vesselPhotoIds({ imo, mmsi } = {}) {
  const imoText = String(imo ?? '')
    .trim()
    .replace(/^IMO\s*/i, '');
  const mmsiText = String(mmsi ?? '').trim();
  return {
    imo: IMO.test(imoText) ? imoText : '',
    mmsi: MMSI.test(mmsiText) ? mmsiText : '',
  };
}

/** The Wikidata properties a vessel is found by. */
export const VESSEL_PROPERTIES = Object.freeze({ imo: 'P458', mmsi: 'P587' });

/**
 * The Wikidata search for the items whose `property` statement is `value`
 * (`haswbstatement:P458=9241061`).
 * @param {string} property A property id, P458 (IMO) or P587 (MMSI).
 * @param {string} value The vessel's id, digits only.
 * @returns {string}
 */
export function wikidataSearchUrl(property, value) {
  return `${WIKIDATA_API}?${queryString({
    action: 'query',
    list: 'search',
    format: 'json',
    origin: '*',
    srlimit: '3',
    srsearch: `haswbstatement:${property}=${value}`,
  })}`;
}

/**
 * The item a Wikidata search uniquely identified (its Q-id), or null.
 * @param {*} payload The Wikidata API's JSON answer.
 * @returns {?string}
 */
export function readWikidataSearch(payload) {
  const hits = payload?.query?.search;
  if (
    !Array.isArray(hits) ||
    hits.length !== 1 ||
    payload.continue ||
    payload.query.searchinfo?.totalhits > 1
  )
    return null;
  const title = hits[0]?.title;
  return typeof title === 'string' && /^Q\d+$/.test(title) ? title : null;
}

/** The statements of one Wikidata item. */
export function wikidataEntityUrl(id) {
  return `${WIKIDATA_API}?${queryString({
    action: 'wbgetentities',
    format: 'json',
    origin: '*',
    props: 'claims',
    ids: id,
  })}`;
}

/** The value of an item's first `property` statement, or ''. */
function claimValue(claims, property) {
  const value = claims?.[property]?.[0]?.mainsnak?.datavalue?.value;
  return typeof value === 'string' ? value : '';
}

/**
 * Read a Wikidata item into the file title of its image (P18), when that is
 * a JPEG, PNG or WebP file, its Commons category (P373), and its IMO
 * statements when present.
 * @param {*} payload The `wbgetentities` answer.
 * @param {string} id The item asked for.
 * @returns {{image: ?string, category: ?string, imos?: string[]}}
 */
export function readWikidataEntity(payload, id) {
  const claims = payload?.entities?.[id]?.claims;
  const image = fileTitle(claimValue(claims, 'P18'));
  const imoClaims = claims?.[VESSEL_PROPERTIES.imo];
  const imos = Array.isArray(imoClaims)
    ? [
        ...new Set(
          imoClaims
            .map((claim) => claim?.mainsnak?.datavalue?.value)
            .filter((value) => typeof value === 'string' && IMO.test(value)),
        ),
      ]
    : [];
  return {
    image: image && ITEM_IMAGE_FILE.test(image) ? image : null,
    category: categoryTitle(claimValue(claims, 'P373')),
    ...(imos.length && { imos }),
  };
}

/** A Commons file title (`File:Name.jpg`) from a P18 value (a file name). */
function fileTitle(value) {
  const name = (typeof value === 'string' ? value : '')
    .replace(/^File:/i, '')
    .replace(/_/g, ' ')
    .trim();
  return name && !name.includes('/') ? `File:${name}` : null;
}

/** A Commons category title (`Category:Name`) from a P373 value. */
function categoryTitle(value) {
  const name = (typeof value === 'string' ? value : '')
    .replace(/^Category:/i, '')
    .replace(/_/g, ' ')
    .trim();
  return name ? `Category:${name}` : null;
}

/** The Commons category of the vessel's IMO number. */
export function imoCategoryTitle(imo) {
  return `Category:IMO ${imo}`;
}

/** The files and subcategories of a Commons category. */
export function categoryMembersUrl(category) {
  return `${COMMONS_API}?${queryString({
    action: 'query',
    list: 'categorymembers',
    cmtitle: category,
    cmtype: 'file|subcat',
    cmlimit: '500',
    format: 'json',
    formatversion: '2',
    origin: '*',
  })}`;
}

/**
 * Read a category's members: its photos (JPEG files) and its
 * subcategories, each sorted by title.
 * @param {*} payload The Commons API's JSON answer.
 * @returns {{files: string[], subcategories: string[]}}
 */
export function readCategoryMembers(payload) {
  const members = payload?.query?.categorymembers;
  const files = [];
  const subcategories = [];
  if (!Array.isArray(members)) return { files, subcategories };
  for (const member of members) {
    const title = typeof member?.title === 'string' ? member.title : '';
    if (member?.ns === 6 && CATEGORY_PHOTO_FILE.test(title)) files.push(title);
    else if (member?.ns === 14 && title) subcategories.push(title);
  }
  const byTitle = (a, b) => (a < b ? -1 : a > b ? 1 : 0);
  return {
    files: files.sort(byTitle),
    subcategories: subcategories.sort(byTitle),
  };
}

/** The image info of up to FILES_PER_REQUEST files, with an 800 px thumbnail. */
export function imageInfoUrl(titles) {
  return `${COMMONS_API}?${queryString({
    action: 'query',
    prop: 'imageinfo',
    titles: titles.slice(0, FILES_PER_REQUEST).join('|'),
    iiprop: 'url|size|extmetadata',
    iiurlwidth: String(IMAGE_WIDTH),
    iiextmetadatafilter:
      'Artist|Attribution|AttributionRequired|LicenseShortName|License|NonFree',
    format: 'json',
    formatversion: '2',
    origin: '*',
  })}`;
}

/** An image URL on Commons' image hosts, without its query or fragment. */
function imageUrl(value) {
  const url = httpsUrlOn(IMAGE_HOSTS, value);
  if (!url) return null;
  url.search = '';
  url.hash = '';
  return url;
}

function text(value) {
  return typeof value === 'string' ? value.trim() : '';
}

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};

/** HTML as plain text: tags dropped, entities decoded, spaces collapsed. */
export function plainText(html) {
  return text(html)
    .replace(/<[^>]*>/g, ' ')
    .replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name) => {
      if (name[0] !== '#') return ENTITIES[name.toLowerCase()] ?? all;
      const hex = name[1] === 'x' || name[1] === 'X';
      const code = parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10);
      return Number.isFinite(code) && code > 0 && code <= 0x10ffff
        ? String.fromCodePoint(code)
        : '';
    })
    .replace(/\s+/g, ' ')
    .trim();
}

function hasCredit(licence, photographer, attributionRequired = true) {
  return Boolean(
    licence &&
    (photographer ||
      !attributionRequired ||
      /^(?:CC0(?: 1\.0)?|Public domain(?: mark(?: 1\.0)?)?|PDM(?: 1\.0)?)$/i.test(
        licence,
      )),
  );
}

/** One file's image info, checked. */
function checkedImageInfo(page) {
  const info = Array.isArray(page?.imageinfo) ? page.imageinfo[0] : null;
  if (!info || typeof info !== 'object') return null;
  const meta = info.extmetadata || {};
  if (text(meta.NonFree?.value).toLowerCase() === 'true') return null;
  const licence =
    plainText(meta.LicenseShortName?.value) || plainText(meta.License?.value);
  const photographer =
    plainText(meta.Attribution?.value) || plainText(meta.Artist?.value);
  const image = imageUrl(info.thumburl || info.url);
  const link = httpsUrlOn(PAGE_HOST, info.descriptionurl);
  // A licence that asks no credit (Commons' AttributionRequired "false") needs no author.
  const attributionRequired =
    text(meta.AttributionRequired?.value).toLowerCase() !== 'false';
  if (!image || !link || !hasCredit(licence, photographer, attributionRequired))
    return null;
  // The thumbnail's own size; without one, the original's scaled to it.
  let width = dimension(info.thumbwidth);
  let height = dimension(info.thumbheight);
  if (!width || !height) {
    const fullWidth = dimension(info.width);
    const fullHeight = dimension(info.height);
    const scale =
      fullWidth && fullWidth > IMAGE_WIDTH ? IMAGE_WIDTH / fullWidth : 1;
    width = fullWidth ? Math.round(fullWidth * scale) : null;
    height = fullHeight ? Math.round(fullHeight * scale) : null;
  }
  return {
    found: true,
    src: image.href,
    width,
    height,
    photographer,
    licence,
    link: link.href,
    ...(!attributionRequired && { attributionRequired: false }),
  };
}

/**
 * Read an image info answer into the photo of the first file, in `titles`'
 * order, that passes the checks.
 * @param {*} payload The Commons API's JSON answer.
 * @param {string[]} titles The file titles asked for, in order of preference.
 * @returns {{found: true, src: string, width: ?number, height: ?number,
 *   photographer: string, licence: string, link: string,
 *   attributionRequired?: false} | {found: false}}
 */
export function readImageInfo(payload, titles) {
  const pages = payload?.query?.pages;
  if (!Array.isArray(pages)) return NO_PHOTO;
  // The API answers with each title normalized ("_" read as " ").
  const asked = new Map();
  for (const { from, to } of payload.query.normalized || [])
    if (typeof from === 'string' && typeof to === 'string') asked.set(to, from);
  const byTitle = new Map();
  for (const page of pages)
    if (typeof page?.title === 'string')
      byTitle.set(asked.get(page.title) ?? page.title, page);
  for (const title of titles) {
    const photo = checkedImageInfo(byTitle.get(title));
    if (photo) return photo;
  }
  return NO_PHOTO;
}

/**
 * Check an already-read photo again: only an image on Commons' upload host,
 * linked to its Commons page and naming its licence, is a photo.
 * @param {*} photo `{found, src, width, height, photographer, licence, link}`.
 * @returns {{found: true, src: string, width: ?number, height: ?number,
 *   photographer: string, licence: string, link: string,
 *   attributionRequired?: false} | {found: false}}
 */
export function parseCommonsVesselPhoto(photo) {
  if (!photo || typeof photo !== 'object' || photo.found !== true)
    return NO_PHOTO;
  const image = imageUrl(photo.src);
  const page = httpsUrlOn(PAGE_HOST, photo.link);
  const licence = text(photo.licence);
  const photographer = text(photo.photographer);
  const attributionRequired = photo.attributionRequired !== false;
  if (!image || !page || !hasCredit(licence, photographer, attributionRequired))
    return NO_PHOTO;
  return {
    found: true,
    src: image.href,
    width: dimension(photo.width),
    height: dimension(photo.height),
    photographer,
    licence,
    link: page.href,
    ...(!attributionRequired && { attributionRequired: false }),
  };
}
