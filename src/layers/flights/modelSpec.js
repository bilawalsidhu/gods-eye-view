import {
  aircraftCallsignRule,
  aircraftModelByCallsign,
  aircraftModelSpec,
  fleetModelSet,
} from '../../data/fleetModels.js';
import { isStationClass } from '../../data/aircraftClass.js';
import { spriteFrameCount, spriteStillFrame } from '../../data/spriteFrames.js';
import { viewLayout } from '../../data/viewSheet.js';

/** What a ground station's model is chosen by: a ground station's type. */
export const GROUND_STATION_MODEL = Object.freeze({ typeCode: 'GRND' });

/**
 * What picks the model of a contact of a class: a station or test
 * transmitter (`isStationClass`, a ground transmitter among them) draws the
 * ground station's mast whatever its type, as its icon is the mast; any other
 * contact is chosen by its own type, category and callsign. For the layers
 * that class a ground transmitter by its class alone (Local ADS-B, Military
 * Flights), so the model, and its cache key, follow the class.
 * @template T
 * @param {T} aircraft
 * @param {string|null|undefined} klass Its {@link classifyAircraft} class.
 * @returns {T|typeof GROUND_STATION_MODEL}
 */
export function modelAircraftOfClass(aircraft, klass) {
  return isStationClass(klass) ? GROUND_STATION_MODEL : aircraft;
}

/**
 * What an aircraft draws with before the fleet model set has loaded: no
 * model (its billboard stays the visual), with neutral geometry for any
 * reader that asks.
 */
export const UNLOADED_AIRCRAFT_MODEL_SPEC = Object.freeze({
  model: null,
  url: null,
  scale: 1,
  scaleXYZ: Object.freeze([1, 1, 1]),
  length: 0,
  nativeRadiusM: 20,
  clearanceM: 0,
  bellyM: 0,
  elevationM: 0,
  tinted: false,
  visualCenterNative: Object.freeze([0, 0, 0]),
  trailAnchorNative: Object.freeze([0, 0, 0]),
  key: 'unloaded',
});

/**
 * The fleet model, life-size scale and measured geometry an aircraft draws
 * with, chosen by its ICAO type and emitter category, and by its callsign
 * for the types that pick by callsign (`fleetModels.js`).
 * Shared by the Flights, Military Flights and Local ADS-B layers so all three
 * draw the same model for the same aircraft. `bellyM` is the model's scaled
 * clearance: how far a grounded aircraft's origin stands above the ground.
 * @param {{typeCode?: string|null, type?: string|null,
 *   category?: string|number|null,
 *   callsign?: string|null}|null|undefined} aircraft
 * @param {object|null} [set] The loaded fleet model set.
 * @returns {object} The spec, or {@link UNLOADED_AIRCRAFT_MODEL_SPEC} before
 *   the set has loaded.
 */
export function aircraftLayerModelSpec(aircraft, set = fleetModelSet()) {
  if (!set) return UNLOADED_AIRCRAFT_MODEL_SPEC;
  // Layers ask on every tick; each type and category is resolved once per set.
  let cache = specCaches.get(set);
  if (!cache) specCaches.set(set, (cache = new Map()));
  const entry = aircraftSpecCacheEntry(cache, aircraft, set);
  let layerSpec = entry.spec;
  if (!layerSpec) {
    const spec = aircraftModelSpec(set, {
      typeCode: aircraft?.typeCode ?? aircraft?.type ?? null,
      category: aircraft?.category ?? null,
      callsign: aircraft?.callsign ?? null,
    });
    layerSpec = Object.freeze({
      ...spec,
      bellyM: spec.clearanceM,
    });
    entry.spec = layerSpec;
  }
  return layerSpec;
}

/** @type {WeakMap<object, Map>} set -> spec cache (aircraftSpecCacheEntry) */
const specCaches = new WeakMap();

/** A cache key part: a string as it is (no new one), anything else as its text. */
const keyText = (value) => (typeof value === 'string' ? value : String(value));

/**
 * What `aircraftModelSpecCacheKey` names, as the path through nested maps
 * of `cache` (type, then category, then the callsign rule for a type that
 * picks its model by callsign, -1 for none): the entry there, made when it
 * has none. No key is made: layers ask for every contact on
 * every pass, and a key made as text was two new strings each time.
 */
function specCacheEntry(cache, aircraft, set) {
  const type = aircraft?.typeCode ?? aircraft?.type ?? '';
  const typeKey = keyText(type);
  let byCategory = cache.get(typeKey);
  if (byCategory === undefined) cache.set(typeKey, (byCategory = new Map()));
  const categoryKey = keyText(aircraft?.category ?? '');
  let entry = byCategory.get(categoryKey);
  if (entry === undefined)
    byCategory.set(categoryKey, (entry = { spec: undefined, byRule: null }));
  if (!set || !aircraftModelByCallsign(set.types, type)) return entry;
  const rule = aircraftCallsignRule(set.types, type, aircraft?.callsign);
  const ruleKey = rule >= 0 ? rule : -1;
  if (entry.byRule === null) entry.byRule = new Map();
  let ruled = entry.byRule.get(ruleKey);
  if (ruled === undefined)
    entry.byRule.set(ruleKey, (ruled = { spec: undefined, byRule: null }));
  return ruled;
}

/**
 * `cache`'s entry for what selects `aircraft`'s model (as
 * `aircraftModelSpecCacheKey` names it), made when it has none: its `spec`
 * read, and written once worked out, so what selects the model is read once
 * an ask. `cache` is a Map kept for this (`new Map()`).
 * @param {Map} cache
 * @param {object|null|undefined} aircraft
 * @param {object|null} [set] The loaded fleet model set.
 * @returns {{spec: object|undefined}}
 */
export function aircraftSpecCacheEntry(cache, aircraft, set = fleetModelSet()) {
  return specCacheEntry(cache, aircraft, set);
}

/**
 * Cache key of an aircraft's model spec: what selects its model. For a type
 * that picks its model by callsign (an airport vehicle) the key adds the
 * rule its callsign matches, or `type` for none, so such a type caches at
 * most one entry per rule and one for its own model.
 * @param {object|null|undefined} aircraft
 * @param {object|null} [set] The loaded fleet model set.
 * @returns {string}
 */
export function aircraftModelSpecCacheKey(aircraft, set = fleetModelSet()) {
  const type = aircraft?.typeCode ?? aircraft?.type ?? '';
  const key = `${type}|${aircraft?.category ?? ''}`;
  if (!set || !aircraftModelByCallsign(set.types, type)) return key;
  const rule = aircraftCallsignRule(set.types, type, aircraft?.callsign);
  return `${key}|${rule >= 0 ? `r${rule}` : 'type'}`;
}

const CENTRED = Object.freeze([0, 0, 0]);
const UNSCALED = Object.freeze([1, 1, 1]);

/**
 * The specs of the models a layer's contacts may bring of their own, by key:
 * a record whose `model` names one is drawn with it, as built, instead of its
 * type's fleet model. Each entry is `{gltf, lengthM, clearanceM, icon?,
 * clip?, colour?}`: its GLB bytes (an `ArrayBuffer` or `Uint8Array`, loaded
 * before the layer starts, so never fetched while it runs), authored as the
 * fleet's models are (nose along −X, metres); its length and how far it
 * reaches below its origin; the flat icon it is drawn with instead of its
 * type's (an `ImageRef`, upright on screen); the glTF animation it loops;
 * and `colour: true` to draw its icon, views and model in their own
 * colours, never tinted. Its bounding radius is taken as half its length.
 * `views: {id, sheet, subject}` draws it from a view sheet of its own where
 * the renderer draws view sheets (`ownViews`).
 * @param {Record<string, {gltf: ArrayBuffer|Uint8Array, lengthM: number,
 *   clearanceM?: number, icon?: object|string, clip?: string,
 *   colour?: boolean, views?: object}>|null|undefined} contactModels
 * @returns {Map<string, object>} key -> spec, frozen; `contactModel` is the
 *   key, `model` null (no fleet model), `gltf` its bytes, `animation` its
 *   clip or null, `views` as `ownViews` gives them or null.
 */
export function contactModelSpecs(contactModels) {
  const specs = new Map();
  for (const [key, entry] of Object.entries(contactModels ?? {})) {
    const bytes = entry?.gltf;
    const gltf =
      bytes instanceof Uint8Array
        ? bytes
        : bytes instanceof ArrayBuffer
          ? new Uint8Array(bytes)
          : null;
    if (!gltf) throw new TypeError(`contact model ${key} needs its GLB bytes`);
    const lengthM = entry.lengthM;
    if (!(lengthM > 0) || !Number.isFinite(lengthM))
      throw new TypeError(`contact model ${key} needs its length in metres`);
    const clearanceM = Number.isFinite(entry.clearanceM) ? entry.clearanceM : 0;
    specs.set(
      key,
      Object.freeze({
        contactModel: key,
        model: null,
        // Its identity: drawn from `gltf`, never fetched.
        url: `contact-models/${encodeURIComponent(key)}.glb`,
        gltf,
        animation:
          typeof entry.clip === 'string' && entry.clip ? entry.clip : null,
        icon: entry.icon ?? null,
        colour: entry.colour === true,
        views: entry.views
          ? ownViews(key, entry.views, entry.icon ?? null, {
              colour: entry.colour === true,
              lengthM,
            })
          : null,
        length: lengthM,
        scale: 1,
        scaleXYZ: UNSCALED,
        nativeRadiusM: lengthM / 2,
        clearanceM,
        bellyM: clearanceM,
        elevationM: 0,
        tinted: false,
        visualCenterNative: CENTRED,
        trailAnchorNative: CENTRED,
        key: `contact:${key}`,
      }),
    );
  }
  return specs;
}

/**
 * A contact model's own views: `{id, sheet, subject}`, the id to register
 * its sheet under, the sheet (a `ViewSheet` with its `fill`, the share of a
 * cell its subject's bounding sphere spans) and its subject (`{first,
 * radiusM?, frames?: {count, fps}}`, as a sheet's manifest gives them). Its
 * frames are blocks one after another from `first`, stepping while it moves
 * and resting on the middle one while it is still (`spriteFrames.js`).
 * Checked as a renderer checks them, so a bad sheet fails when the layer is
 * made, not when it draws.
 * @returns {{id: string, sheet: object, subject: object, fps: number,
 *   still: number, refs: readonly object[], sizeM: number}} Frozen: the
 *   sheet to register (in colour when the sheet or the contact is), the
 *   image ref of each frame (upright fallback: the contact's icon), and the
 *   true size of its quad in metres.
 */
function ownViews(key, { id, sheet, subject } = {}, icon, { colour, lengthM }) {
  if (typeof id !== 'string' || !id)
    throw new TypeError(`contact model ${key} needs its views' id`);
  const layout = viewLayout(sheet);
  const first = subject?.first;
  const count = spriteFrameCount(subject);
  if (
    !Number.isInteger(first) ||
    first < 0 ||
    first + count * layout.frames > layout.columns * layout.rows
  )
    throw new RangeError(
      `contact model ${key}'s view frames run past its sheet`,
    );
  const refs = [];
  for (let f = 0; f < count; f++)
    refs.push(
      Object.freeze({
        views: id,
        first: first + f * layout.frames,
        ...(icon ? { fallback: icon } : {}),
        upright: true,
      }),
    );
  const radiusM = subject.radiusM;
  const fill = sheet.fill;
  return Object.freeze({
    id,
    sheet: Object.freeze({
      image: sheet.image,
      ...(sheet.halfImage !== undefined ? { halfImage: sheet.halfImage } : {}),
      cellPx: sheet.cellPx,
      columns: sheet.columns,
      rows: sheet.rows,
      ringStepDeg: sheet.ringStepDeg,
      rings: Object.freeze([...sheet.rings]),
      colour: colour || sheet.colour === true,
    }),
    subject,
    fps: count > 1 ? subject.frames.fps : 0,
    still: spriteStillFrame(subject),
    refs: Object.freeze(refs),
    sizeM:
      radiusM > 0 && fill > 0 && fill <= 1 ? (2 * radiusM) / fill : lengthM,
  });
}
