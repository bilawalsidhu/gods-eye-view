/**
 * Resolve deictic tool arguments before an action runs.
 *
 * The model never copies coordinates or ids for "this", "here" or "the second
 * one". It passes a sentinel and the runner fills in the real target:
 *
 *   track_entity      {query:'pointer'} | {referent:n}
 *   fly_to_location   {query:'pointer'} | {referent:n}
 *   get_entity_context {scope:'pointer'} | {referent:n}
 *   analyst_query     {scope:{kind:'pointer', km?}}
 *   annotate_map      annotations[].target / toTarget / points[].target =
 *                     'pointer' | 'referent:n' | an OpenStreetMap id
 *                     ('way/123') from the last place search
 *   find_imagery      {area:'pointer'}
 *
 * The pointer is the current turn's snapshot (see pointerContext.js); the
 * referents are the latest result's numbered list (see referents.js).
 * Resolution is pure: it returns rewritten arguments, what they resolved
 * from, or a plain error the model can say.
 */

import { OSM_PRESETS } from '../data/osmPresets.js';
import { finiteOrNull } from './pointerContext.js';
import { OSM_PLACES_LAYER_ID } from '../layers/osmPlaces/model.js';

const POINTER_SENTINEL = 'pointer';

const TRACKABLE_LAYERS = new Set([
  'flights',
  'military',
  'ais-live-vessels',
  'satellites',
]);

/** Layers whose things move. A new one that can be pointed at goes here too. */
const MOVING_LAYERS = new Set([
  ...TRACKABLE_LAYERS,
  'local-adsb',
  'rail',
  'transit',
]);

const DEFAULT_POINTER_RADIUS_KM = 50;

const NO_POINTER =
  'Nothing is under the pointer. Ask the user to point at it or name it.';

/** `referent:2`: an item of the last list, -1 being the last one. */
const REFERENT_WORD = /^referent:\s*(-?\d+)$/i;
const OSM_ID = /^(?:node|way|relation)\/\d+$/;

function isPointer(value) {
  return (
    typeof value === 'string' && value.trim().toLowerCase() === POINTER_SENTINEL
  );
}

function hasPosition(target) {
  return (
    finiteOrNull(target?.lat) !== null && finiteOrNull(target?.lon) !== null
  );
}

function referentIndex(args) {
  if (args?.referent === undefined || args?.referent === null) return null;
  const n = Number(args.referent);
  return Number.isInteger(n) ? n : NaN;
}

function withoutKeys(args, keys) {
  const out = { ...args };
  for (const key of keys) delete out[key];
  return out;
}

/** The pointer as a target record, or null. */
function pointerTarget(pointer) {
  if (!pointer?.fresh) return null;
  if (pointer.entity) {
    return {
      ...pointer.entity,
      lat: pointer.lat,
      lon: pointer.lon,
    };
  }
  if (hasPosition(pointer))
    return { lat: pointer.lat, lon: pointer.lon, label: null };
  return null;
}

/** Has the contact typed chat remembers moved on since it was pointed at? */
function mayHaveMoved(pointer) {
  return Boolean(
    pointer.remembered && MOVING_LAYERS.has(pointer.entity?.layerId),
  );
}

/**
 * What a refusal calls a contact that is gone. A train or a vehicle under
 * typed chat's pointer is labelled with its layer's name, and that layer is
 * still on.
 */
export function goneName({ layerId, id, label, pointed }) {
  return pointed && (layerId === 'rail' || layerId === 'transit')
    ? 'What was pointed at'
    : label || id;
}

/** The pointer as `{target}` with the position it has now, or `{error}`. */
function placedPointer({ pointer, locate }) {
  const target = pointerTarget(pointer);
  if (!target || !hasPosition(target)) return { error: NO_POINTER };
  if (!locate || !mayHaveMoved(pointer)) return { target };
  const pointed = { ...target, pointed: true };
  const now = locate(pointed);
  return now
    ? { target: { ...target, lat: now.lat, lon: now.lon } }
    : { error: `${goneName(pointed)} is no longer loaded.` };
}

function lookupReferent(referents, n) {
  if (Number.isNaN(n)) return { error: 'referent must be a whole number.' };
  const ref = referents?.get?.(n) || null;
  if (!ref)
    return {
      error: `There is no item ${n} in the last list.`,
    };
  return { ref };
}

function resolveTrack(args, { pointer, referents }) {
  const n = referentIndex(args);
  let target = null;
  let source = null;
  if (n !== null) {
    const { ref, error } = lookupReferent(referents, n);
    if (error) return { error };
    target = ref;
    source = 'referent';
  } else if (isPointer(args.query)) {
    target = pointerTarget(pointer);
    if (!target) return { error: NO_POINTER };
    if (!target.layerId)
      return {
        error:
          'The pointer is on the ground, not on an aircraft, ship or satellite.',
      };
    source = 'pointer';
  } else {
    return null;
  }
  if (!TRACKABLE_LAYERS.has(target.layerId))
    return {
      error: `${target.label || 'That'} cannot be followed; only aircraft, ships and satellites can.`,
    };
  return {
    args: {
      ...withoutKeys(args, ['referent']),
      query: String(target.id || target.label),
      layerId: target.layerId,
    },
    used: { source, label: target.label || null, layerId: target.layerId },
  };
}

function resolveFly(args, { pointer, referents }) {
  const n = referentIndex(args);
  let target = null;
  let source = null;
  if (n !== null) {
    const { ref, error } = lookupReferent(referents, n);
    if (error) return { error };
    target = ref;
    source = 'referent';
  } else if (isPointer(args.query)) {
    target = pointerTarget(pointer);
    if (!target) return { error: NO_POINTER };
    source = 'pointer';
  } else {
    return null;
  }
  const rest = withoutKeys(args, ['referent', 'query', 'locationId']);
  const used = { source, label: target.label || null };
  if (
    target.layerId &&
    target.id &&
    (source === 'referent' || mayHaveMoved(pointer))
  ) {
    // Contacts move: locate them when the flight starts, not from a list or
    // from where typed chat's pointer was on them.
    return {
      args: {
        ...rest,
        entity: {
          layerId: target.layerId,
          id: target.id,
          // The answer names it, not its id ("near cam-9").
          ...(target.label ? { label: target.label } : {}),
          ...(hasPosition(target) ? { lat: target.lat, lon: target.lon } : {}),
          ...(source === 'pointer' ? { pointed: true } : {}),
        },
      },
      used,
    };
  }
  if (hasPosition(target))
    return {
      args: { ...rest, latitude: target.lat, longitude: target.lon },
      used,
    };
  if (target.label) return { args: { ...rest, query: target.label }, used };
  return { error: 'That item has no position to fly to.' };
}

function resolveContext(args, { pointer, referents, locate }) {
  const n = referentIndex(args);
  if (n !== null) {
    const { ref, error } = lookupReferent(referents, n);
    if (error) return { error };
    return {
      args: {
        ...withoutKeys(args, ['referent']),
        scope: 'target',
        target: ref,
      },
      used: { source: 'referent', label: ref.label || null },
    };
  }
  if (String(args.scope || '').toLowerCase() !== POINTER_SENTINEL) return null;
  const target =
    placedPointer({ pointer, locate }).target || pointerTarget(pointer);
  if (!target) {
    // A read-only lookup falls back to the usual scope instead of failing.
    return {
      args: { ...args, scope: 'auto' },
      used: { source: 'pointer', label: null, missing: true },
    };
  }
  return {
    args: { ...args, scope: 'target', target },
    used: {
      source: 'pointer',
      label: target.label || null,
    },
  };
}

function resolveAnalyst(args, { pointer, locate }) {
  const scope = args.scope;
  if (!scope || String(scope.kind || '').toLowerCase() !== POINTER_SENTINEL)
    return null;
  const { target, error } = placedPointer({ pointer, locate });
  if (error) return { error };
  const asked = finiteOrNull(scope.km);
  // Only typed chat's pointer has `remembered`. It has no time limit, so bare
  // ground is no reason to count around it instead of in the view.
  if (pointer.remembered !== undefined && !pointer.entity && !(asked > 0))
    return { args: { ...args, scope: { kind: 'view' } } };
  const km =
    asked > 0
      ? asked
      : finiteOrNull(pointer.radiusKm) > 0
        ? pointer.radiusKm
        : DEFAULT_POINTER_RADIUS_KM;
  const nextScope = withoutKeys(scope, ['name']);
  return {
    args: {
      ...args,
      scope: {
        ...nextScope,
        kind: 'radius',
        center: { lat: target.lat, lon: target.lon },
        km,
        // Measured around what the pointer is on, as it is drawn.
        fromPointer: true,
      },
    },
    used: { source: 'pointer', label: target.label || null, km },
  };
}

/**
 * The positioned thing a mark's target stands for, `{target, source}`, or
 * `{error}`; null for a place name, which the annotation engine looks up.
 */
function markTarget(value, { pointer, referents, place, locate }) {
  if (isPointer(value))
    return { ...placedPointer({ pointer, locate }), source: 'pointer' };
  const word = typeof value === 'string' ? value.trim() : '';
  const numbered = REFERENT_WORD.exec(word);
  if (numbered) {
    const { ref, error } = lookupReferent(referents, Number(numbered[1]));
    if (error) return { error };
    return hasPosition(ref)
      ? { target: ref, source: 'referent' }
      : { error: `${ref.label} has no position to mark.` };
  }
  if (!OSM_ID.test(word)) return null;
  const listed = referents
    ?.list?.()
    .find(({ id, layerId }) => id === word && layerId === OSM_PLACES_LAYER_ID);
  const found = listed || place?.(word);
  return found && hasPosition(found)
    ? {
        target: {
          id: word,
          layerId: OSM_PLACES_LAYER_ID,
          label: found.label || found.name || null,
          lat: found.lat,
          lon: found.lon,
        },
        source: 'referent',
      }
    : {
        error: `${word} is not in the last list. Search again, or use a number from that list.`,
      };
}

function resolveAnnotate(args, context) {
  const list = Array.isArray(args.annotations) ? args.annotations : null;
  if (!list) return null;
  let error = null;
  let used = null;
  /** `holder` with `key` replaced by the position it stands for. */
  const placed = (holder, key, latKey, lonKey) => {
    const found = markTarget(holder?.[key], context);
    if (!found) return { next: holder };
    if (found.error) {
      error ??= found.error;
      return { next: holder };
    }
    const { target, source } = found;
    if (used?.source !== 'referent')
      used = { source, label: target.label || null };
    const next = withoutKeys(holder, [key]);
    next[latKey] = target.lat;
    next[lonKey] = target.lon;
    return { next, target };
  };
  const annotations = list.map((spec) => {
    if (!spec || typeof spec !== 'object') return spec;
    let { next, target } = placed(spec, 'target', 'latitude', 'longitude');
    if (target) {
      if (!next.label && target.label) next.label = target.label;
      // Its own outline is drawn, never that of a neighbour or a namesake.
      if (target.layerId === OSM_PLACES_LAYER_ID && OSM_ID.test(target.id)) {
        next.osmId = target.id;
        const kind = OSM_PRESETS[context.place?.(target.id)?.kind];
        if (kind) next.osmTags = kind.tags;
      }
    }
    ({ next } = placed(next, 'toTarget', 'toLatitude', 'toLongitude'));
    if (Array.isArray(spec.points))
      next = {
        ...next,
        points: spec.points.map(
          (point) => placed(point, 'target', 'latitude', 'longitude').next,
        ),
      };
    return next;
  });
  if (error) return { error };
  return used ? { args: { ...args, annotations }, used } : null;
}

function resolveImagery(args, { pointer, locate }) {
  if (!isPointer(args.area)) return null;
  const { target, error } = placedPointer({ pointer, locate });
  if (error) return { error };
  return {
    args: {
      ...withoutKeys(args, ['area']),
      center: { lat: target.lat, lon: target.lon },
      ...(target.label ? { centerLabel: target.label } : {}),
    },
    used: { source: 'pointer', label: target.label || null },
  };
}

const SCREEN_PAIRS = [
  ['screenX', 'screenY'],
  ['toScreenX', 'toScreenY'],
];

function hasScreenPoint(spec) {
  return (
    SCREEN_PAIRS.some(
      ([x, y]) => spec?.[x] !== undefined || spec?.[y] !== undefined,
    ) ||
    (Array.isArray(spec?.points) &&
      spec.points.some(
        (point) => point?.screenX !== undefined || point?.screenY !== undefined,
      ))
  );
}

/**
 * screenX/screenY are normalized against the latest image the model saw, but
 * the annotation resolver reads them against the full canvas. When that image
 * is the pointer crop, map crop coordinates back to the canvas; when the
 * camera moved since, no pixel names anything any more.
 */
function resolveCropPixels(args, { imageFrame, cameraKey }) {
  const list = Array.isArray(args.annotations) ? args.annotations : null;
  if (!list || imageFrame?.kind !== 'crop' || !list.some(hasScreenPoint))
    return null;
  const rect = imageFrame.rect;
  if (
    !rect ||
    (imageFrame.cameraKey && cameraKey && imageFrame.cameraKey !== cameraKey)
  )
    return {
      error:
        'The view has moved since that image, so its pixels no longer match. Name the place or point at it.',
    };
  const map = (value, origin, span) => {
    const n = finiteOrNull(value);
    return n === null ? value : origin + Math.min(1, Math.max(0, n)) * span;
  };
  const remap = (spec) => {
    const next = { ...spec };
    for (const [xKey, yKey] of SCREEN_PAIRS) {
      if (xKey in next) next[xKey] = map(next[xKey], rect.x, rect.w);
      if (yKey in next) next[yKey] = map(next[yKey], rect.y, rect.h);
    }
    return next;
  };
  return {
    args: {
      ...args,
      annotations: list.map((spec) => {
        if (!spec || typeof spec !== 'object') return spec;
        const next = remap(spec);
        if (Array.isArray(spec.points)) next.points = spec.points.map(remap);
        return next;
      }),
    },
  };
}

const RESOLVERS = Object.freeze({
  track_entity: resolveTrack,
  fly_to_location: resolveFly,
  show_street_level: resolveFly,
  get_entity_context: resolveContext,
  analyst_query: resolveAnalyst,
  annotate_map: resolveAnnotate,
  find_imagery: resolveImagery,
});

/**
 * @param {string} name Tool name.
 * @param {object} args Model arguments.
 * @param {object} context
 * @param {object|null} [context.pointer] Current turn's pointer snapshot.
 * @param {{get: Function}|null} [context.referents] Referent registry.
 * @param {(id: string) => object|null} [context.place] An OpenStreetMap place
 *   now on the map, by id.
 * @param {(target: {layerId: string, id: string, pointed: true}) => object|null} [context.locate]
 *   Where a layer's contact is now, `{lat, lon}`; null when it is gone.
 * @param {object|null} [context.imageFrame] What the retained image shows.
 * @param {string|null} [context.cameraKey] Current camera pose identity.
 * @returns {{args: object, used: object|null, error: string|null}}
 */
export function resolveDeicticArgs(
  name,
  args,
  {
    pointer = null,
    referents = null,
    place = null,
    locate = null,
    imageFrame = null,
    cameraKey = null,
  } = {},
) {
  let input = args && typeof args === 'object' ? args : {};
  if (name === 'annotate_map') {
    const pixels = resolveCropPixels(input, { imageFrame, cameraKey });
    if (pixels?.error) return { args: input, used: null, error: pixels.error };
    if (pixels) input = pixels.args;
  }
  const resolver = RESOLVERS[name];
  if (!resolver) return { args: input, used: null, error: null };
  const resolved = resolver(input, { pointer, referents, place, locate });
  if (!resolved) return { args: input, used: null, error: null };
  if (resolved.error) return { args: input, used: null, error: resolved.error };
  return { args: resolved.args, used: resolved.used || null, error: null };
}
