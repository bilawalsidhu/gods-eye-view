/**
 * @module valhallaRoute
 * @description Routes from Valhalla (the FOSSGIS server behind `/api/route`),
 * in the shape the route proxy has always served.
 *
 * Valhalla takes one JSON request per route and answers with a trip: legs,
 * each an encoded line (polyline at 1e-6 degrees) and its maneuvers, lengths
 * in km and times in seconds. This module builds the request and turns the
 * trip into `{profile, distanceM, durationS, geometry}` plus steps in OSRM's
 * vocabulary (type / modifier / exit), so the Directions layer's translated
 * turn text and `instructionFor` read them unchanged. Pure: used by the Vite
 * proxy, a hosted proxy and node:test.
 */

import { ROUTE_STEPS_MAX, instructionFor, roadLabel } from './routeSteps.js';

/** Valhalla's costing for each of the proxy's travel modes. */
const COSTING = Object.freeze({
  car: 'auto',
  foot: 'pedestrian',
  bike: 'bicycle',
});

/**
 * What Avoid steers a drive away from, as Valhalla's auto costing options. Set
 * to 0 they avoid a road kind where there is a reasonable way round, not at
 * any cost: a ferry with no road alternative is still taken.
 */
export const ROUTE_AVOID = Object.freeze({
  motorways: 'use_highways',
  tolls: 'use_tolls',
  ferries: 'use_ferry',
});

/**
 * The JSON a `/route?json=` request takes.
 * @param {object} request
 * @param {'car'|'foot'|'bike'} request.profile
 * @param {Array<[number, number]>} request.points `[lon, lat]` in order.
 * @param {string[]} [request.avoid] Keys of `ROUTE_AVOID`; Drive only.
 * @param {boolean} [request.withSteps] Ask for maneuvers.
 * @returns {object}
 */
export function valhallaRequest({
  profile,
  points,
  avoid = [],
  withSteps = false,
}) {
  const body = {
    locations: points.map(([lon, lat]) => ({ lat, lon })),
    costing: costingOf(profile),
    directions_options: { units: 'kilometers' },
    // No narrative: the proxy words its own steps, so only maneuvers are asked for.
    directions_type: withSteps ? 'maneuvers' : 'none',
  };
  return { ...body, ...avoidOptions(profile, avoid) };
}

/** The costing a travel mode uses. */
export const costingOf = (profile) => COSTING[profile] ?? 'pedestrian';

/** `avoid` as a request's `costing_options`; empty unless it is a drive's. */
export function avoidOptions(profile, avoid = []) {
  const options = {};
  if (profile === 'car')
    for (const key of avoid)
      if (ROUTE_AVOID[key]) options[ROUTE_AVOID[key]] = 0;
  return Object.keys(options).length
    ? { costing_options: { auto: options } }
    : {};
}

/**
 * A Valhalla shape as `[lon, lat]` points.
 * @param {string} encoded Google's polyline encoding at a precision of 1e6.
 * @returns {Array<[number, number]>}
 */
export function decodePolyline6(encoded) {
  const points = [];
  const text = typeof encoded === 'string' ? encoded : '';
  let index = 0;
  let lat = 0;
  let lon = 0;
  const next = () => {
    let result = 0;
    let shift = 0;
    let byte;
    do {
      byte = text.charCodeAt(index++) - 63;
      result |= (byte & 0x1f) << shift;
      shift += 5;
    } while (byte >= 0x20 && index < text.length);
    return result & 1 ? ~(result >> 1) : result >> 1;
  };
  while (index < text.length) {
    lat += next();
    lon += next();
    points.push([lon / 1e6, lat / 1e6]);
  }
  return points;
}

/**
 * A trip as the route proxy's answer, or null without a line.
 * @param {{summary?: {length?: number, time?: number}, legs?: Array<{shape?: string}>}} trip
 * @param {string} profile
 * @returns {?{ok: true, profile: string, distanceM: number, durationS: number,
 *   geometry: Array<[number, number]>}}
 */
export function projectValhallaTrip(trip, profile) {
  const geometry = [];
  for (const leg of trip?.legs ?? []) {
    const line = decodePolyline6(leg?.shape);
    // Each leg starts where the one before it ended.
    geometry.push(...(geometry.length ? line.slice(1) : line));
  }
  if (geometry.length < 2) return null;
  return {
    ok: true,
    profile,
    distanceM: Math.round((Number(trip?.summary?.length) || 0) * 1000),
    durationS: Math.round(Number(trip?.summary?.time) || 0),
    geometry,
  };
}

// Valhalla's maneuver types (valhalla/odin) as OSRM's type and modifier.
const MANEUVERS = Object.freeze({
  1: ['depart', null],
  2: ['depart', null],
  3: ['depart', null],
  4: ['arrive', null],
  5: ['arrive', 'right'],
  6: ['arrive', 'left'],
  7: ['new name', null],
  8: ['continue', 'straight'],
  9: ['turn', 'slight right'],
  10: ['turn', 'right'],
  11: ['turn', 'sharp right'],
  12: ['turn', 'uturn'],
  13: ['turn', 'uturn'],
  14: ['turn', 'sharp left'],
  15: ['turn', 'left'],
  16: ['turn', 'slight left'],
  17: ['on ramp', 'straight'],
  18: ['on ramp', 'right'],
  19: ['on ramp', 'left'],
  20: ['off ramp', 'right'],
  21: ['off ramp', 'left'],
  22: ['fork', 'straight'],
  23: ['fork', 'slight right'],
  24: ['fork', 'slight left'],
  25: ['merge', null],
  26: ['roundabout', null],
  27: ['exit roundabout', null],
  37: ['merge', 'slight right'],
  38: ['merge', 'slight left'],
});

// A road number rather than a name: "I 80", "US 395 BUS", "A1", "M25", "CA-89".
const REF = /^[A-Z]{1,4}[- ]?\d+[A-Z]?(?: [A-Z]{2,4})?$/;

/** A maneuver's road: its first name that is not a number, and its numbers. */
function roadOf(names) {
  const list = (Array.isArray(names) ? names : [])
    .map((value) => (typeof value === 'string' ? value.trim() : ''))
    .filter(Boolean);
  const refs = list.filter((value) => REF.test(value));
  return {
    name: list.find((value) => !REF.test(value)) ?? '',
    ref: refs.length ? refs.join('; ') : null,
  };
}

/**
 * A trip's maneuvers as the proxy's steps, in OSRM's vocabulary: a
 * roundabout takes in its exit (one decision, onto the road after it), and a
 * trip with more than `ROUTE_STEPS_MAX` steps is cut off and says so.
 * @param {{legs?: Array<{shape?: string, maneuvers?: object[]}>}} trip
 * @returns {{steps: Array<{index:number, type:string, modifier:string|null, exit:number|null,
 *   name:string, ref:string|null, distanceM:number, durationS:number, lon:number, lat:number,
 *   instruction:string}>, truncated: boolean}}
 */
export function valhallaSteps(trip) {
  const out = [];
  for (const leg of trip?.legs ?? []) {
    const line = decodePolyline6(leg?.shape);
    for (const raw of leg?.maneuvers ?? []) {
      const at = line[raw?.begin_shape_index];
      if (!at) continue;
      const [type, modifier] = MANEUVERS[raw.type] ?? ['continue', null];
      const exit = Number.isInteger(raw.roundabout_exit_count)
        ? raw.roundabout_exit_count
        : null;
      const step = {
        index: out.length,
        type,
        modifier,
        exit: type === 'roundabout' ? exit : null,
        ...roadOf(raw.street_names),
        distanceM: Math.max(0, Math.round((Number(raw.length) || 0) * 1000)),
        durationS: Math.max(0, Math.round(Number(raw.time) || 0)),
        lon: Number(at[0].toFixed(6)),
        lat: Number(at[1].toFixed(6)),
        instruction: '',
      };
      const previous = out[out.length - 1];
      if (type === 'exit roundabout' && previous?.type === 'roundabout') {
        previous.distanceM += step.distanceM;
        previous.durationS += step.durationS;
        // The entry carries the roundabout's own name; the step reads onto
        // the road it is left by, when the exit names one.
        if (roadLabel(step)) {
          previous.name = step.name;
          previous.ref = step.ref;
        }
        previous.instruction = instructionFor(previous);
        continue;
      }
      if (out.length >= ROUTE_STEPS_MAX) return { steps: out, truncated: true };
      step.instruction = instructionFor(step);
      out.push(step);
    }
  }
  return { steps: out, truncated: false };
}
