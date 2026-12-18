// Kartverket "Vrak og hefter i sjøkart" (CC BY 4.0): every wreck in Norway's
// nautical charts, along the coast, in the Norwegian and Barents Seas and at
// Svalbard. Geonorge serves it as a zipped GML file through its download API:
// an order names the file, and the file is fetched from Geonorge's own host.
import { inflateRawSync } from 'node:zlib';
import { KARTVERKET_DATASET_UUID } from '../../src/layers/shipwrecks/records.js';
import { readResponseBytesCapped } from './common/http.js';

const MIB = 1024 * 1024;
const GEONORGE_ORIGIN = 'https://nedlasting.geonorge.no';
export const KARTVERKET_ORDER_URL = `${GEONORGE_ORIGIN}/api/order`;
/** The national file, in geographic ETRS89 (EPSG:4258), as GML. */
export const KARTVERKET_ORDER = Object.freeze({
  orderLines: [
    {
      metadataUuid: KARTVERKET_DATASET_UUID,
      areas: [{ code: '0000', type: 'landsdekkende', name: 'Hele landet' }],
      projections: [{ code: '4258' }],
      formats: [{ name: 'GML' }],
    },
  ],
});
/** The zip is about 0.4 MiB and its GML about 6 MiB today. */
const MAX_ZIP_BYTES = 16 * MIB;
const MAX_GML_BYTES = 96 * MIB;
const MAX_REDIRECTS = 3;

/** A download link on Geonorge's own origin, or null. */
function geonorgeUrl(value, base) {
  try {
    const url = new URL(String(value), base);
    return url.origin === GEONORGE_ORIGIN ? url.href : null;
  } catch {
    return null;
  }
}

/**
 * The first `.gml` file in a zip archive, as text. Reads the central
 * directory, so a data descriptor after the entry is no problem; only stored
 * and deflated entries are read.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function gmlFromZip(bytes) {
  const buf = Buffer.from(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  // End of central directory: at least 22 bytes from the end, with a comment
  // of at most 64 KiB after it.
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 22 - 0xffff); i--)
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  if (eocd < 0) throw new Error('invalid_zip');
  const entries = buf.readUInt16LE(eocd + 10);
  let at = buf.readUInt32LE(eocd + 16);
  for (let n = 0; n < entries; n++) {
    if (at + 46 > buf.length || buf.readUInt32LE(at) !== 0x02014b50)
      throw new Error('invalid_zip');
    const method = buf.readUInt16LE(at + 10);
    const compressed = buf.readUInt32LE(at + 20);
    const size = buf.readUInt32LE(at + 24);
    const nameLength = buf.readUInt16LE(at + 28);
    const extraLength = buf.readUInt16LE(at + 30);
    const commentLength = buf.readUInt16LE(at + 32);
    const local = buf.readUInt32LE(at + 42);
    const name = buf.toString('utf8', at + 46, at + 46 + nameLength);
    at += 46 + nameLength + extraLength + commentLength;
    if (!/\.gml$/i.test(name)) continue;
    if (size > MAX_GML_BYTES) throw new Error('kartverket_too_large');
    if (local + 30 > buf.length || buf.readUInt32LE(local) !== 0x04034b50)
      throw new Error('invalid_zip');
    const start =
      local + 30 + buf.readUInt16LE(local + 26) + buf.readUInt16LE(local + 28);
    const data = buf.subarray(start, start + compressed);
    if (data.length !== compressed) throw new Error('invalid_zip');
    if (method === 0) return data.toString('utf8');
    if (method === 8)
      return inflateRawSync(data, { maxOutputLength: MAX_GML_BYTES }).toString(
        'utf8',
      );
    throw new Error('invalid_zip');
  }
  throw new Error('invalid_zip');
}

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

/**
 * A wreck's position: its point, or the middle of its charted area's bounds.
 * GML in EPSG:4258 lists latitude first.
 */
function position(xml) {
  const point = /<gml:pos[^L>]*>\s*([-\d.eE]+)\s+([-\d.eE]+)\s*</.exec(xml);
  if (point) return { lat: Number(point[1]), lon: Number(point[2]) };
  const list = /<gml:posList[^>]*>([^<]+)</.exec(xml);
  if (!list) return null;
  const values = list[1].trim().split(/\s+/).map(Number);
  let south = Infinity;
  let north = -Infinity;
  let west = Infinity;
  let east = -Infinity;
  for (let i = 0; i + 1 < values.length; i += 2) {
    south = Math.min(south, values[i]);
    north = Math.max(north, values[i]);
    west = Math.min(west, values[i + 1]);
    east = Math.max(east, values[i + 1]);
  }
  if (!Number.isFinite(south + north + west + east)) return null;
  return { lat: (south + north) / 2, lon: (west + east) / 2 };
}

/**
 * The wrecks (`app:Vrak`) in Kartverket's GML, as rows for
 * `normalizeKartverketRows`. Obstructions (`HefteUrenBunn`) are not wrecks
 * and are skipped.
 * @param {string} gml
 * @returns {object[]}
 */
export function parseKartverketGml(gml) {
  const rows = [];
  const feature = /<app:Vrak\b[^>]*>([\s\S]*?)<\/app:Vrak>/g;
  for (const [, xml] of String(gml).matchAll(feature)) {
    const where = position(xml);
    if (!where) continue;
    rows.push({
      id: tag(xml, 'lokalId'),
      ...where,
      type: tag(xml, 'vraktype'),
      nameNo: unescape(tag(xml, 'objektnavnNorsk')),
      nameEn: unescape(tag(xml, 'objektnavnEngelsk')),
      depth: tag(xml, 'dybde') == null ? null : Number(tag(xml, 'dybde')),
    });
  }
  return rows;
}

/**
 * Order and download the national file; resolves to its wreck rows.
 * @param {{fetchImpl: Function, userAgent: string, signal?: AbortSignal}} options
 */
export async function fetchKartverketWreckRows({
  fetchImpl,
  userAgent,
  signal,
}) {
  const headers = { 'User-Agent': userAgent };
  const order = await fetchImpl(KARTVERKET_ORDER_URL, {
    method: 'POST',
    signal,
    redirect: 'error',
    headers: {
      ...headers,
      'Content-Type': 'application/json',
      Accept: 'application/json',
    },
    body: JSON.stringify(KARTVERKET_ORDER),
  });
  if (!order.ok) {
    await order.body?.cancel();
    throw new Error('upstream_unavailable');
  }
  const receipt = JSON.parse(
    new TextDecoder().decode(await readResponseBytesCapped(order, MIB, signal)),
  );
  let url = geonorgeUrl(receipt?.files?.[0]?.downloadUrl);
  if (!url) throw new Error('invalid_kartverket_order');
  // The link redirects to the file, on the same origin; any other is refused.
  for (let hop = 0; ; hop++) {
    const response = await fetchImpl(url, {
      signal,
      redirect: 'manual',
      headers,
    });
    if (response.status >= 300 && response.status < 400) {
      await response.body?.cancel();
      url = geonorgeUrl(response.headers.get('location'), url);
      if (!url || hop >= MAX_REDIRECTS) throw new Error('upstream_unavailable');
      continue;
    }
    if (!response.ok) {
      await response.body?.cancel();
      throw new Error('upstream_unavailable');
    }
    const zip = await readResponseBytesCapped(response, MAX_ZIP_BYTES, signal);
    return parseKartverketGml(gmlFromZip(zip));
  }
}
