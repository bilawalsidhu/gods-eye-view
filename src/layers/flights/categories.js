import { t } from '../../i18n/index.js';
import {
  AIRCRAFT_CATEGORIES,
  aircraftCategory,
} from '../../data/aircraftClass.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { isSimulated } from './recordPolicy.js';

/** Default visibility: every category on. */
export const DEFAULT_FLIGHT_CATEGORIES = Object.freeze(
  Object.fromEntries(AIRCRAFT_CATEGORIES.map((category) => [category, true])),
);

/** The colour key on a shown category's chip: the fleet's white. */
const CATEGORY_SWATCH = '#FFFFFF';

/**
 * A category's chip words: plural category names, in a context of their own,
 * so a generic word ("Regional", "Light", "Ground") is not another use's: the
 * library browser's coverage "Regional" is not an aircraft category
 * (ru «Регионально»).
 * @param {string} category
 * @returns {string}
 */
function categoryLabel(category) {
  switch (category) {
    case 'airliners':
      return t('Airliners', { context: 'aircraft category' });
    case 'regional':
      return t('Regional', { context: 'aircraft category' });
    case 'bizjets':
      return t('Business', { context: 'aircraft category' });
    case 'light':
      return t('Light', { context: 'aircraft category' });
    case 'helicopters':
      return t('Helicopters', { context: 'aircraft category' });
    case 'ground':
      return t('Ground', { context: 'aircraft category' });
    default:
      return t('Other', { context: 'aircraft category' });
  }
}

/**
 * Normalise requested category toggles against the current ones. Unknown keys
 * are ignored and non-boolean values keep the current setting, so a malformed
 * share link can hide nothing it did not name.
 * @param {Record<string, unknown>} params
 * @param {Record<string, boolean>} [current]
 * @returns {Record<string, boolean>}
 */
export function normalizeFlightCategories(
  params,
  current = DEFAULT_FLIGHT_CATEGORIES,
) {
  const next = {};
  for (const category of AIRCRAFT_CATEGORIES) {
    next[category] =
      typeof params?.[category] === 'boolean'
        ? params[category]
        : current[category] !== false;
  }
  return next;
}

/** Whether a contact is tracked or pending restoration from a share link. */
export function keptForTracking(flightState, icao24) {
  return (
    icao24 === flightState._trackedIcao ||
    icao24 === flightState._pendingTrackingRestore?.id ||
    icao24 === flightState._restoreCandidate
  );
}

/** The most airlines or types one filter names. */
export const MAX_FLIGHT_FILTER_CODES = 20;

/** No airline or type filter: every airline and type is drawn. */
export const NO_FLIGHT_FILTER = Object.freeze({
  airlines: Object.freeze([]),
  types: Object.freeze([]),
});

const AIRLINE_CODE = /^[A-Z]{3}$/;
const TYPE_CODE = /^[A-Z0-9]{2,4}$/;

/**
 * Normalise a list of codes: trimmed, upper case, each once, in the order
 * given. Takes the list or the `-`-joined string saved layer state and share
 * links keep (`DAL-UAL`, '' for none). Null when the value is not a list of
 * valid codes, or names more than MAX_FLIGHT_FILTER_CODES different codes,
 * so a malformed request changes nothing.
 * @param {unknown} value
 * @param {RegExp} pattern
 * @returns {string[] | null}
 */
function normalizeCodes(value, pattern) {
  const list =
    typeof value === 'string'
      ? value === ''
        ? []
        : value.split('-')
      : Array.isArray(value)
        ? value
        : null;
  if (!list) return null;
  const codes = [];
  for (const item of list) {
    if (typeof item !== 'string') return null;
    const code = item.trim().toUpperCase();
    if (!pattern.test(code)) return null;
    if (!codes.includes(code)) codes.push(code);
  }
  return codes.length > MAX_FLIGHT_FILTER_CODES ? null : codes;
}

/**
 * Normalise a requested airline and type filter against the current one.
 * `airlines` are ICAO airline designators, the three letters an airline's
 * callsigns start with (DAL for Delta); `types` are ICAO aircraft type
 * designators (A320, B738), as lists or their saved `-`-joined strings. An
 * empty list (or '') drops that part of the filter; a key left out, or a
 * value that is not a list of valid codes, keeps it.
 * @param {Record<string, unknown>} params
 * @param {{airlines: readonly string[], types: readonly string[]}} [current]
 * @returns {{airlines: string[], types: string[]}}
 */
export function normalizeFlightFilter(params, current = NO_FLIGHT_FILTER) {
  return {
    airlines: normalizeCodes(params?.airlines, AIRLINE_CODE) ?? [
      ...current.airlines,
    ],
    types: normalizeCodes(params?.types, TYPE_CODE) ?? [...current.types],
  };
}

const airlineSets = new WeakMap();
/** A filter's airline codes as a set, made once per list. */
function airlineCodes(airlines) {
  let codes = airlineSets.get(airlines);
  if (!codes) {
    codes = new Set(airlines);
    airlineSets.set(airlines, codes);
  }
  return codes;
}

/**
 * Whether a contact's record passes an airline and type filter: an airline
 * matches a callsign made of its designator and a flight number (DAL123),
 * a type the record's type designator. A record without a callsign or type
 * passes no filter that asks for one.
 * @param {{callsign?: string|null, typeCode?: string|null}|null|undefined} meta
 * @param {{airlines: readonly string[], types: readonly string[]}} filter
 * @returns {boolean}
 */
export function matchesFlightFilter(meta, filter) {
  if (filter.airlines.length) {
    const callsign = String(meta?.callsign ?? '')
      .trim()
      .toUpperCase();
    // Airline codes are three letters: one set lookup per record, as whole
    // scans ask for every flight.
    if (
      !airlineCodes(filter.airlines).has(callsign.slice(0, 3)) ||
      !/^\d/.test(callsign.slice(3))
    )
      return false;
  }
  if (filter.types.length) {
    const type = String(meta?.typeCode ?? '')
      .trim()
      .toUpperCase();
    if (!filter.types.includes(type)) return false;
  }
  return true;
}

const sameCodes = (a, b) =>
  a.length === b.length && a.every((code, index) => code === b[index]);

/**
 * The Flights layer's category toggles (Airliners, Regional, Business,
 * Light, Helicopters, Ground, Other), and its airline and type filter. A
 * contact in a hidden category, or one the filter leaves out, is not drawn:
 * no icon, no model, nothing to pick or count. The tracked contact, and one
 * a share link is about to track, stay drawn.
 */
export function createCategories({ flightState, services, parts, layer }) {
  flightState._categories = { ...DEFAULT_FLIGHT_CATEGORIES };
  /** The airline and type filter; empty lists filter nothing. */
  flightState._flightFilter = normalizeFlightFilter({});
  // Whether the poll a widened filter brought forward drew the layer.
  let refilling = Promise.resolve(true);
  /** Contacts per category in the last snapshot, drawn or not. */
  flightState._categoryCounts = new Map();
  /**
   * Where each untyped contact hidden in the last snapshot was, so the
   * ambient lookup can still ask for its type.
   */
  flightState._hiddenFixes = new Map();
  // A harness without presentation services draws every class as itself.
  const tr3bClass =
    services?.aircraftPresentation?.tr3bAircraftClass ?? ((id, klass) => klass);

  /** The class used to draw the contact, including a conversion to a TR-3B. */
  function classOf(icao24, meta) {
    return tr3bClass(icao24, meta?.klass);
  }

  /**
   * The category a contact is shown under: a converted TR-3B's, not its
   * airframe's.
   * @param {string} icao24
   * @param {{klass?: string}|null|undefined} meta
   * @returns {string}
   */
  function categoryOf(icao24, meta) {
    return aircraftCategory(classOf(icao24, meta));
  }

  /**
   * Whether the layer draws a contact of this record.
   * @param {string} icao24
   * @param {{klass?: string}|null|undefined} meta
   * @returns {boolean}
   */
  function drawn(icao24, meta) {
    if (
      flightState._categories[categoryOf(icao24, meta)] !== false &&
      matchesFlightFilter(meta, flightState._flightFilter)
    )
      return true;
    return keptForTracking(flightState, icao24);
  }

  /**
   * Stop drawing a contact: it goes with its icon and model, as an absent one
   * does, but what its airframe is stays known, so it classes the same when
   * its category is shown again.
   * @param {string} icao24
   */
  function hideContact(icao24) {
    const meta = flightState.records.data.get(icao24);
    const facts = flightState.records.airframeOf(icao24);
    parts.icons._forgetContact(icao24);
    flightState.records.keepAirframe(icao24, facts);
    if (
      meta &&
      !meta.typeCode &&
      meta.onGround !== true &&
      Number.isFinite(meta.rawLat) &&
      Number.isFinite(meta.rawLon) &&
      Number.isFinite(meta.renderAltitudeM)
    )
      flightState._hiddenFixes.set(
        icao24,
        fromDegrees(meta.rawLon, meta.rawLat, meta.renderAltitudeM),
      );
  }

  /** Start a snapshot: only its own hidden contacts are looked up. */
  function beginSnapshot() {
    flightState._hiddenFixes.clear();
  }

  /** Forget the tallies and hidden contacts, as when the layer is cleared. */
  function clear() {
    setCounts(new Map());
    flightState._hiddenFixes.clear();
  }

  /** Drop a drawn contact its category now hides; whether it went. */
  function refilter(icao24) {
    const icons = flightState._icons;
    if (
      !icons?.has(icao24) ||
      drawn(icao24, flightState.records.data.get(icao24))
    )
      return false;
    hideContact(icao24);
    flightState.feed._count = icons.count;
    flightState._panel?.invalidate();
    return true;
  }

  /**
   * A lookup changed a drawn contact's class: move it between the tallies,
   * and drop it when its new category is hidden. Whether it is still drawn.
   * @param {string} icao24
   * @param {{klass?: string}} meta
   * @param {string} previousKlass
   * @returns {boolean}
   */
  function reclassified(icao24, meta, previousKlass) {
    const from = categoryOf(icao24, { klass: previousKlass });
    const to = categoryOf(icao24, meta);
    const counts = flightState._categoryCounts;
    // A simulated contact is in no tally.
    if (from !== to && !isSimulated(meta) && counts.get(from) > 0) {
      const next = new Map(counts);
      if (next.get(from) === 1) next.delete(from);
      else next.set(from, next.get(from) - 1);
      next.set(to, (next.get(to) || 0) + 1);
      setCounts(next);
    }
    if (drawn(icao24, meta)) return true;
    hideContact(icao24);
    flightState.feed._count = flightState._icons?.count ?? 0;
    flightState._panel?.invalidate();
    return false;
  }

  /**
   * Take the category tally of a snapshot; the row is painted again when it
   * changed.
   * @param {Map<string, number>} counts
   */
  function setCounts(counts) {
    const previous = flightState._categoryCounts;
    flightState._categoryCounts = counts;
    if (
      previous.size !== counts.size ||
      [...counts].some(([category, count]) => previous.get(category) !== count)
    )
      flightState._panel?.invalidate();
  }

  /**
   * Show or hide categories, and set the airline and type filter. Unknown
   * keys and malformed values change nothing. A contact now left out goes at
   * once; when something is shown again the next poll comes forward, since
   * the records of what was hidden went with it.
   * @param {Record<string, unknown>} params
   */
  function setCategories(params) {
    const current = flightState._categories;
    const next = normalizeFlightCategories(params, current);
    const filter = flightState._flightFilter;
    const nextFilter = normalizeFlightFilter(params, filter);
    const categoriesSame = AIRCRAFT_CATEGORIES.every(
      (key) => next[key] === current[key],
    );
    const filterSame =
      sameCodes(nextFilter.airlines, filter.airlines) &&
      sameCodes(nextFilter.types, filter.types);
    if (categoriesSame && filterSame) return;
    flightState._categories = next;
    flightState._flightFilter = nextFilter;
    flightState._thinningDirty = true;
    flightState._lastFleetTickMs = 0;
    const icons = flightState._icons;
    if (icons) {
      const hidden = [];
      for (const icao24 of icons.ids())
        if (!drawn(icao24, flightState.records.data.get(icao24)))
          hidden.push(icao24);
      for (const icao24 of hidden) hideContact(icao24);
      flightState.feed._count = icons.count;
    }
    // A filter that goes, or gains a code, lets in what it left out.
    const widens = (from, to) =>
      from.length > 0 &&
      (to.length === 0 || to.some((code) => !from.includes(code)));
    const shownAgain =
      AIRCRAFT_CATEGORIES.some((key) => next[key] && !current[key]) ||
      widens(filter.airlines, nextFilter.airlines) ||
      widens(filter.types, nextFilter.types);
    if (shownAgain && icons?.show && flightState._viewer) {
      // At another time the snapshot shown is loaded again; live, the next
      // poll comes forward. Either says whether it drew the layer.
      const poll = flightState.timeline?.active()
        ? flightState.timeline.reload()
        : typeof layer.refill === 'function'
          ? layer.refill(flightState._viewer)
          : layer.update(flightState._viewer).then(() => true);
      refilling = Promise.resolve(poll)
        .then((drew) => drew === true)
        .catch(() => false)
        .finally(() => flightState._panel?.invalidate());
    }
    flightState._panel?.invalidate();
  }

  /**
   * Whether the poll or load the last widening brought forward drew what it
   * let back in: true once it is applied (at once when nothing was brought
   * forward), false when it failed, was dropped or never ran (the feed was
   * backing off).
   * @returns {Promise<boolean>}
   */
  function refilled() {
    return refilling;
  }

  /**
   * One chip per category; a shown category carries the colour key and its
   * count from the last snapshot.
   * @returns {{chips: object[]}}
   */
  function rowControls() {
    const counts = flightState._categoryCounts;
    const chips = AIRCRAFT_CATEGORIES.map((category) => {
      const on = flightState._categories[category] !== false;
      const label = categoryLabel(category);
      const chip = {
        id: `flights-${category}`,
        label: label.toUpperCase(),
        title: on
          ? t('Hide {category}', { category: label })
          : t('Show {category}', { category: label }),
        active: on,
        busy: false,
        disabled: false,
        state: on ? 'active' : 'idle',
        params: { [category]: !on },
      };
      if (!on) return chip;
      chip.swatch = CATEGORY_SWATCH;
      if (counts.get(category) > 0) chip.count = counts.get(category);
      return chip;
    });
    const { airlines, types } = flightState._flightFilter;
    if (!airlines.length && !types.length) return { chips };
    // The airline and type filter: named on the info line, cleared by a chip.
    const label = t('All airlines and types');
    chips.push({
      id: 'flights-filter-clear',
      label: label.toUpperCase(),
      title: label,
      active: false,
      busy: false,
      disabled: false,
      state: 'idle',
      params: { airlines: [], types: [] },
    });
    return {
      chips,
      info: t('Only {codes}', { codes: [...airlines, ...types].join(', ') }),
    };
  }

  return {
    classOf,
    categoryOf,
    drawn,
    hideContact,
    beginSnapshot,
    clear,
    refilter,
    reclassified,
    setCounts,
    setCategories,
    refilled,
    rowControls,
  };
}
