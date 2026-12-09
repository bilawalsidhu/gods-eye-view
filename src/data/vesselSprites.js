/**
 * @module vesselSprites
 * @description The map sprites of the vessel layer, as SVG data URIs: one hull
 * per vessel kind (`vesselKind` in vesselTypes.js), seen from above with its
 * bow up (north), and one buoy for every aid to navigation, standing upright.
 * What else is not a vessel reuses those and the aircraft glyphs.
 *
 * Every sprite is white with dark detail, drawn on the 96-unit frame of
 * aircraftIcons.js (centre 48,48). The layer tints it at draw time (the
 * kind's colour, white while selected), so one image serves every colour and
 * state, as the aircraft glyphs do: one icon-atlas slot per shape. Hulls
 * share one length and differ in shape only; widths are exaggerated so they
 * read at small sizes.
 */

import { aircraftIcon } from './aircraftIcons.js';
import {
  VESSEL_BUOY,
  VESSEL_HULLS,
  VESSEL_SPRITE_VIEW,
} from './vesselSpriteArt.js';

const VIEW = VESSEL_SPRITE_VIEW;
const C = VIEW / 2;

/** Raster size of every vessel sprite (px): sharp at its largest drawn size. */
export const VESSEL_SPRITE_PX = 64;

/**
 * Fraction of the 96-unit SVG square spanned by every vessel hull from bow
 * (`y = -43`) to stern (`y = +43`). Dividing a ship's real length (m) by this
 * gives the quad world diameter (`trueSizeM`) that matches the 3D hull 1:1.
 */
export const VESSEL_SPRITE_HULL_FILL = 86 / VIEW;

/** Each kind's hull and detail, centred, bow toward −Y (from vesselSpriteArt.js). */
const HULLS = VESSEL_HULLS;

/** The buoy every aid to navigation is drawn as; never turned. */
const BUOY = VESSEL_BUOY;

const cache = new Map();

const b64 = (s) =>
  typeof btoa === 'function'
    ? btoa(s)
    : Buffer.from(s, 'utf8').toString('base64');

function sprite(key, body) {
  let uri = cache.get(key);
  if (!uri) {
    const px = VESSEL_SPRITE_PX;
    const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="${px}" height="${px}" viewBox="0 0 ${VIEW} ${VIEW}"><g transform="translate(${C},${C})">${body}</g></svg>`;
    uri = 'data:image/svg+xml;base64,' + b64(svg);
    cache.set(key, uri);
  }
  return uri;
}

/**
 * The hull sprite of a vessel kind (`other` for one it does not know).
 * @param {string} kind One of `VESSEL_KINDS`.
 * @returns {string} SVG data URI.
 */
export function vesselSprite(kind) {
  const k = Object.hasOwn(HULLS, kind) ? kind : 'other';
  return sprite(k, HULLS[k]);
}

/**
 * The buoy sprite of every aid to navigation.
 * @returns {string} SVG data URI.
 */
export function aidSprite() {
  return sprite('aid', BUOY);
}

/** Words on an aircraft record's type that name a rotorcraft. */
const HELICOPTER_TYPE_TEXT = /\b(helicopters?|rotorcraft)\b/i;

/**
 * Which aircraft glyph draws an AIS aircraft record: `'helicopter'` when its
 * detailed or broad type names a helicopter or rotorcraft, else `'turboprop'`.
 * @param {string|{type?: string|number|null, shipType?: string|number|null,
 *   typeBroad?: string|null}|null|undefined} [vessel]
 * @returns {'helicopter'|'turboprop'}
 */
export function nonVesselAircraftGlyph(vessel = null) {
  const fields =
    vessel && typeof vessel === 'object'
      ? [vessel.type, vessel.shipType, vessel.typeBroad]
      : [vessel];
  return fields.some(
    (value) => typeof value === 'string' && HELICOPTER_TYPE_TEXT.test(value),
  )
    ? 'helicopter'
    : 'turboprop';
}

/**
 * The sprite of a record that is not a vessel (`nonVesselKind` in
 * vesselTypes.js): a station is the ground-station mast of aircraftIcons.js,
 * drawn upright; a search-and-rescue aircraft is its helicopter glyph when
 * `kind` is `'helicopter'` or its type / broad type names a helicopter or
 * rotorcraft ({@link nonVesselAircraftGlyph}), else its turboprop, turned with
 * its course; an aid to navigation, a platform and a distress beacon are
 * the aids' buoy, upright (the layer tints a beacon's red).
 * @param {string} kind `aid`, `station`, `platform`, `aircraft`, `helicopter`
 *   or `beacon`.
 * @param {string|{type?: string|number|null, shipType?: string|number|null,
 *   typeBroad?: string|null}|null} [vessel] Optional type string or record
 *   carrying `type` / `shipType` / `typeBroad`.
 * @returns {string} SVG data URI.
 */
export function nonVesselSprite(kind, vessel = null) {
  if (kind === 'station') return aircraftIcon('station', VESSEL_SPRITE_PX);
  if (kind === 'helicopter')
    return aircraftIcon('helicopter', VESSEL_SPRITE_PX);
  if (kind === 'aircraft')
    return aircraftIcon(nonVesselAircraftGlyph(vessel), VESSEL_SPRITE_PX);
  return aidSprite();
}
