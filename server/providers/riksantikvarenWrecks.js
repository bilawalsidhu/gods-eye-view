// Riksantikvaren "Kulturminner – Lokaliteter, Enkeltminner og Sikringssoner"
// (NLOD): the ship-find sites (`lokalitetsart` 20168, "skipsfunn") in
// Norway's heritage register, Askeladden, through Geonorge's keyless WFS. One
// filtered request answers about 2,000 sites, about 6 MiB of GML.
import { readResponseTextCapped } from './common/http.js';

const MIB = 1024 * 1024;
/** Riksantikvaren's code for a ship find. */
export const SHIP_FIND_SITE_TYPE = '20168';
const FILTER =
  '<fes:Filter xmlns:fes="http://www.opengis.net/fes/2.0">' +
  '<fes:PropertyIsEqualTo><fes:ValueReference>app:lokalitetsart</fes:ValueReference>' +
  `<fes:Literal>${SHIP_FIND_SITE_TYPE}</fes:Literal></fes:PropertyIsEqualTo></fes:Filter>`;
export const RIKSANTIKVAREN_WFS_URL =
  'https://wfs.geonorge.no/skwms1/wfs.kulturminner?service=WFS&version=2.0.0' +
  '&request=GetFeature&typeNames=app:Lokalitet' +
  '&srsName=urn:ogc:def:crs:EPSG::4258' +
  `&filter=${encodeURIComponent(FILTER)}`;
const MAX_BYTES = 48 * MIB;

const tag = (xml, name) =>
  new RegExp(`<app:${name}>([^<]*)</app:${name}>`).exec(xml)?.[1] ?? null;

/** Undo the five XML entities; GML text has nothing else. */
const unescape = (text) =>
  text == null
    ? null
    : text
        .replace(/&lt;/g, '<')
        .replace(/&gt;/g, '>')
        .replace(/&quot;/g, '"')
        .replace(/&apos;/g, "'")
        .replace(/&amp;/g, '&');

/** The middle of a site's outline bounds; EPSG:4258 GML lists latitude first. */
function centre(xml) {
  const point = /<gml:pos[^L>]*>\s*([-\d.eE]+)\s+([-\d.eE]+)\s*</.exec(xml);
  if (point) return { lat: Number(point[1]), lon: Number(point[2]) };
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (const [, list] of xml.matchAll(/<gml:posList[^>]*>([^<]+)</g)) {
    const values = list.trim().split(/\s+/).map(Number);
    for (let i = 0; i + 1 < values.length; i += 2) {
      south = Math.min(south, values[i]);
      north = Math.max(north, values[i]);
      west = Math.min(west, values[i + 1]);
      east = Math.max(east, values[i + 1]);
    }
  }
  if (!Number.isFinite(south + north + west + east)) return null;
  return { lat: (south + north) / 2, lon: (west + east) / 2 };
}

/**
 * Ship-find sites in the WFS answer, as rows for
 * `normalizeRiksantikvarenRows`. Only the id, outline, name, protection and
 * public page are read; the free-text description is not.
 * @param {string} gml
 * @returns {object[]}
 */
export function parseRiksantikvarenGml(gml) {
  const rows = [];
  const feature = /<app:Lokalitet\b[^>]*>([\s\S]*?)<\/app:Lokalitet>/g;
  for (const [, xml] of String(gml).matchAll(feature)) {
    if (tag(xml, 'lokalitetsart') !== SHIP_FIND_SITE_TYPE) continue;
    const where = centre(xml);
    if (!where) continue;
    rows.push({
      id: tag(xml, 'kulturminneId') || tag(xml, 'lokalId'),
      ...where,
      name: unescape(tag(xml, 'navn')),
      protection: tag(xml, 'vernetype'),
      url: unescape(tag(xml, 'linkKulturminnesøk')),
    });
  }
  return rows;
}

/**
 * Fetch every ship-find site; resolves to its rows.
 * @param {{fetchImpl: Function, userAgent: string, signal?: AbortSignal}} options
 */
export async function fetchRiksantikvarenWreckRows({
  fetchImpl,
  userAgent,
  signal,
}) {
  const response = await fetchImpl(RIKSANTIKVAREN_WFS_URL, {
    signal,
    redirect: 'error',
    headers: { 'User-Agent': userAgent, Accept: 'application/gml+xml' },
  });
  if (!response.ok) {
    await response.body?.cancel();
    throw new Error('upstream_unavailable');
  }
  const text = await readResponseTextCapped(response, MAX_BYTES, signal);
  if (!/<wfs:FeatureCollection\b/.test(text))
    throw new Error('invalid_riksantikvaren_layer');
  return parseRiksantikvarenGml(text);
}
