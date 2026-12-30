import {
  AIRLINE_CALLSIGN,
  classifyAircraft,
  isGroundTransmitter,
  wrongAircraftType,
} from '../../data/aircraftClass.js';
import { stickyText } from '../../data/aircraftMeta.js';
import { FOOT_M, KNOT_MPS } from '../../data/units.js';
import { createEnrichmentQueue } from '../flights/enrichmentQueue.js';

const ICAO = /^[0-9a-f]{6}$/i;
/** Bound on the per-session metadata map. */
const META_LIMIT = 2_000;

/**
 * Class of a locally heard aircraft: the adsbdb ICAO type when known, else
 * the emitter category it broadcasts. A ground transmitter on the ground (a
 * TXLU callsign, a test transmitter, a receiver's C0 non-transponder row) is a
 * station whatever its type, as on the Flights layer; one reported airborne
 * classes as any other. `evidence` is false when none of these is known, so
 * the card never presents the classifier's default as fact.
 * @param {{category?:string|null, callsign?:string|null, onGround?:boolean,
 *   transmitter?:boolean}} record
 * @param {{typeCode?:string|null, wrongType?:string|null}} [meta]
 * @returns {{klass:string, evidence:boolean}}
 */
export function localAdsbClass(record, meta = null) {
  const typeCode = meta?.typeCode || null;
  const category = record?.category || null;
  const onGround = record?.onGround === true;
  const contact = {
    // Beside a wrong type an airline's callsign still says airliner.
    callsign: onGround || meta?.wrongType ? record?.callsign || null : null,
    onGround,
    transmitter: onGround && record?.transmitter === true,
  };
  return {
    klass: classifyAircraft({
      typeCode,
      category,
      wrongType: meta?.wrongType,
      ...contact,
    }),
    evidence:
      Boolean(typeCode) ||
      /^(?:A[1-7]|B1|C[1-5])$/.test(category || '') ||
      isGroundTransmitter(contact),
  };
}

/**
 * Local ADS-B runs its own instance of the Flights enrichment queue
 * (enrichmentQueue.js), with its own in-flight budget, over the same cached
 * proxy. Only the selected aircraft (type + route) and aircraft that are about
 * to render as 3D models (type) are ever looked up — never one request per
 * contact per tick.
 * @param {object} options
 * @param {{getEnrichment?: Function}|null} options.source Flights source.
 * @param {() => void} options.onChange Called when metadata arrives.
 * @param {() => number} [options.now]
 * @returns {object}
 */
export function createLocalAdsbEnrichment({ source, onChange, now }) {
  const meta = new Map();
  let lifetime = new AbortController();
  const queue = createEnrichmentQueue({
    source: () => source,
    signal: () => lifetime.signal,
    now,
  });

  function entry(icao) {
    let value = meta.get(icao);
    if (!value) {
      value = {};
      meta.set(icao, value);
      if (meta.size > META_LIMIT) meta.delete(meta.keys().next().value);
    }
    return value;
  }

  function enqueue(key, query, apply, priority) {
    if (typeof source?.getEnrichment !== 'function') return;
    queue.enqueue(
      key,
      query,
      (data) => {
        apply(data);
        onChange?.();
      },
      priority,
    );
  }

  return {
    /** @param {string} icao @returns {object|null} */
    get(icao) {
      return meta.get(String(icao || '').toLowerCase()) || null;
    },

    /**
     * Drop, for good, a looked-up type the aircraft's speed and height prove
     * wrong ({@link wrongAircraftType}), and the name that came with it.
     * @param {object} record Local ADS-B record.
     */
    dropWrongType(record) {
      const value = this.get(record.icao);
      if (!value?.typeCode) return;
      const wrongType = wrongAircraftType(
        value.typeCode,
        record.groundSpeedKt * KNOT_MPS,
        record.altitudeFt * FOOT_M,
      );
      if (wrongType === null) return;
      value.wrongType = wrongType;
      value.typeCode = null;
      value.typeName = null;
    },

    /**
     * Ask for the aircraft's type (and, when selected, its route).
     * @param {object} record Local ADS-B record.
     * @param {{selected?: boolean}} [options]
     */
    request(record, { selected = false } = {}) {
      const icao = String(record?.icao || '').toLowerCase();
      if (!ICAO.test(icao)) return;
      enqueue(
        `t:${icao}`,
        { kind: 'type', id: icao },
        (data) => {
          const value = entry(icao);
          if (!data.typeCode || data.typeCode !== value.wrongType) {
            value.typeCode = stickyText(data.typeCode, value.typeCode) || null;
            value.typeName = stickyText(data.typeName, value.typeName) || null;
          }
          value.registration =
            stickyText(data.registration, value.registration) || null;
        },
        selected,
      );
      const callsign = String(record.callsign || '')
        .trim()
        .toUpperCase();
      if (!selected || !AIRLINE_CALLSIGN.test(callsign)) return;
      enqueue(
        `r:${callsign}`,
        { kind: 'route', id: callsign },
        (data) => {
          const value = entry(icao);
          value.airline = stickyText(data.airline, value.airline) || null;
          if (data.origin && data.destination)
            value.route = {
              callsign,
              origin: data.origin,
              destination: data.destination,
            };
        },
        true,
      );
    },

    destroy() {
      lifetime.abort();
      lifetime = new AbortController();
      queue.reset();
    },
  };
}
