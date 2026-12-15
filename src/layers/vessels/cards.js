import {
  NON_VESSEL_STYLES,
  accentForVesselType,
  displayVesselType,
  normalizeVesselType,
} from '../../data/vesselLabels.js';
import { nonVesselKind, typeTextFitsMark } from '../../data/vesselTypes.js';
import { formatNumber, t } from '../../i18n/index.js';
import { roundHeadingDegrees } from '../../data/headingDegrees.js';
import { markLabel, vesselFacts } from '../../data/vesselFacts.js';
import { vesselRecordFixAgeSec } from './cockpitSubject.js';
import { dataAgeText, updatedAgoText } from '../../ui/dataAge.js';

/**
 * Whether a vessel has a name of its own: not the placeholder, nor the MMSI
 * or id a source names it by when it has none.
 */
export function hasRealName(record) {
  const name = String(record.name || '').trim();
  return (
    Boolean(name) &&
    name !== 'VESSEL' &&
    name !== record.mmsi &&
    name !== record.id
  );
}

/** The vessel id an overlay entry id names (see vesselOverlayEntryId), '' for another. */
export function vesselIdFromEntry(entryId) {
  const text = String(entryId || '');
  return text.startsWith('vessel:') ? text.slice('vessel:'.length) : '';
}

/**
 * How a vessel missing from recent refreshes says how old its fix is: "3 min
 * ago", Cached when not known.
 * @param {object} record
 * @param {number} [nowMs]
 * @returns {string}
 */
export function vesselFixAgeText(record, nowMs = Date.now()) {
  const ageSec = vesselRecordFixAgeSec(record, nowMs);
  return ageSec === null ? t('Cached') : dataAgeText(ageSec * 1000);
}

/**
 * A vessel's fix age as a card line of its own: "Updated 3 min ago", Cached
 * when not known.
 * @param {object} record
 * @param {number} [nowMs]
 * @returns {string}
 */
export function vesselFixAgeLine(record, nowMs = Date.now()) {
  const ageSec = vesselRecordFixAgeSec(record, nowMs);
  return ageSec === null ? t('Cached') : updatedAgoText(ageSec * 1000);
}

export function createCards({ services, vesselState, parts: components }) {
  /** The time a fix's age counts to: the world's while following the clock. */
  const fixAgeNow = () => vesselState?.recordsNow?.() ?? Date.now();

  /** A map callout points along the heading when known, else the course over ground. */
  function calloutDirection(record) {
    return roundHeadingDegrees(record.heading ?? record.course);
  }

  function updateSelectedVesselHud(record) {
    // Pinned vessels missing from recent refreshes say how old their fix is
    const stale = (record.missedRefreshes || 0) > 0;
    // A fixed mark (an aid, station, platform or beacon) has no speed or
    // heading to show; a search-and-rescue aircraft has both.
    const mark = nonVesselKind(record);
    // What is not a vessel reads as its own type text when that says what it
    // is (cut to fit), else its kind's word whole ("DISTRESS BEACON · AIS-SART").
    const own = mark ? markTypeText(record, mark) : '';
    const kind = own
      ? trimHudValue(own, 24)
      : mark
        ? markLabel({ mark, mmsi: record.mmsi }, t)
        : '';
    services.readouts?.presentSelectedVessel({
      text: [
        t('AIS: {name}', { name: trimHudValue(record.name, 32) }),
        isFixed(mark)
          ? aidKind(kind, record)
          : t('{type}  SPD: {speed}  HDG: {heading}', {
              type: kind || trimHudValue(record.type || t('VESSEL'), 24),
              speed: formatSpeed(record.speed),
              heading: formatHeading(calloutDirection(record)),
            }),
        `MMSI: ${record.mmsi || '--'}  ${formatPositionTime(vesselFacts(record).positionTime)}${stale ? `  · ${vesselFixAgeText(record, fixAgeNow())}` : ''}`,
      ].join('\n'),
    });
  }

  function resetSelectedVesselHud() {
    services.readouts?.presentSelectedVessel(null);
  }

  function trimHudValue(value, maxLength) {
    const text = String(value || '--').trim() || '--';
    return text.length > maxLength
      ? `${text.slice(0, maxLength - 3)}...`
      : text;
  }

  /**
   * Card model for an ambient (decluttered-in) vessel — name title plus one
   * compact type/speed/heading detail line, anchored at the record's current
   * rendered position (height-datum caveat: no datum work here). A fixed
   * mark's line (an aid, station, platform or beacon) is its kind alone.
   * Pure — exported for unit tests.
   * @param {Object} record - Vessel record.
   * @returns {Object} vesselLabels entry.
   */

  function buildVesselCard(record) {
    const parts = [];
    const mark = nonVesselKind(record);
    const fixed = isFixed(mark);
    // A station, platform, aircraft or beacon known only by its MMSI or
    // destination is named by its kind; an aid keeps a bare card, as a
    // harbour holds many.
    const type =
      vesselTypeShort(record, mark) ||
      (mark && mark !== 'aid' ? markLabel({ mark, mmsi: record.mmsi }, t) : '');
    if (type) parts.push(type);
    if (record.virtual === true) parts.push(t('VIRTUAL'));
    if (!fixed && record.speed !== null && record.speed !== undefined)
      parts.push(formatSpeed(record.speed));
    const direction = calloutDirection(record);
    if (!fixed && direction !== null) parts.push(`${direction}°`);
    return {
      id: vesselOverlayEntryId(record),
      actionable: Boolean(record?.id),
      position: components.rendering.iconPosition(record),
      gapPx: 10,
      accent: vesselAccent(record, mark),
      title: trimHudValue(displayVesselName(record), 26),
      details: parts.length ? [parts.join(' · ')] : [],
      selected: false,
      priority: components.rendering.labelPriority(record, null),
    };
  }

  /**
   * Card model for the click-selected vessel — the full-detail card, drawn last
   * (on top) and never distance-faded by the overlay. Pinned-but-vanished
   * vessels carry a STALE marker (mirrors the HUD readout). A fixed mark
   * (an aid, station, platform or beacon) shows its kind with no speed or
   * heading. Pure — exported for unit tests.
   * @param {Object} record - Selected vessel record.
   * @returns {Object} vesselLabels entry.
   */

  function buildSelectedVesselCard(record) {
    const facts = vesselFacts(record);
    const { mark } = facts;
    const details = [
      isFixed(mark)
        ? aidKind(
            vesselTypeShort(record, mark) ||
              markLabel({ mark, mmsi: record.mmsi }, t),
            record,
          )
        : [
            vesselTypeShort(record, mark) ||
              (mark ? markLabel({ mark, mmsi: record.mmsi }, t) : t('VESSEL')),
            formatSpeed(facts.speedKn),
            `${calloutDirection(record) ?? '--'}°`,
          ].join(' · '),
    ];
    if (facts.destination)
      details.push(`→ ${trimHudValue(facts.destination, 24)}`);
    const stale = (record.missedRefreshes || 0) > 0;
    details.push(
      `MMSI ${facts.mmsi || '--'} · ${formatPositionTime(facts.positionTime)}`,
    );
    // The fix's age on a line of its own, so the card's width never cuts it.
    if (stale) details.push(vesselFixAgeLine(record, fixAgeNow()));
    return {
      id: vesselOverlayEntryId(record),
      actionable: Boolean(record?.id),
      position: components.rendering.iconPosition(record),
      gapPx: 12,
      accent: vesselAccent(record, mark),
      title: trimHudValue(displayVesselName(record), 32),
      details,
      selected: true,
      priority: 100000,
    };
  }

  /** An aid's kind, marked virtual when nothing physical stands there. */

  function aidKind(kind, record) {
    return record.virtual === true ? `${kind} · ${t('VIRTUAL')}` : kind;
  }

  /** Whether a non-vessel kind is a fixed mark: all but an aircraft. */

  function isFixed(mark) {
    return mark !== null && mark !== 'aircraft';
  }

  /** A non-vessel's own type text when it says what it is, else ''. */

  function markTypeText(record, mark) {
    return typeTextFitsMark(record.type, mark)
      ? String(record.type).trim()
      : '';
  }

  /**
   * A card's accent: the colour of what it is when it is not a vessel (an
   * aid's disc colour), else its ship type's.
   */

  function vesselAccent(record, mark) {
    return mark
      ? NON_VESSEL_STYLES[mark].accent
      : accentForVesselType(record.type);
  }

  /** Stable overlay identity for keyed and source-retained unkeyed rows. */

  function vesselOverlayEntryId(record) {
    const id = String(record?.id || '').trim();
    if (id) return `vessel:${id}`;
    const name = String(record?.name || 'VESSEL').trim() || 'VESSEL';
    const lat = Number.isFinite(record?.lat) ? record.lat.toFixed(5) : 'x';
    const lon = Number.isFinite(record?.lon) ? record.lon.toFixed(5) : 'x';
    return `vessel:unkeyed:${name}:${lat}:${lon}`;
  }

  /**
   * Uppercased AIS type for the card (empty string when unknown). Free feed
   * text is bounded to the card width; a translated type token is a short
   * catalog word and shows whole, never cut mid-word ("AUXILIAR DE PUERTO").
   * What is not a vessel shows its own type text whole when that says what
   * it is ("MANNED VTS"): an aid's kind is the whole line, so it keeps the
   * room speed and heading would take ("CARDINAL MARK N", not "CARDINAL
   * MARK "). A numeric ship type, "unknown" or text that names a vessel or
   * another kind says nothing, so it shows nothing.
   */

  function vesselTypeShort(record, mark) {
    if (mark) {
      const own = markTypeText(record, mark);
      return own ? trimHudValue(own.toUpperCase(), 26) : '';
    }
    const feedType = normalizeVesselType(record.type);
    const shown = displayVesselType(record.type);
    return shown === feedType
      ? feedType.toUpperCase().slice(0, 14)
      : shown.toUpperCase();
  }

  /**
   * True when `screen` is at least `minSepPx` away from every accepted screen
   * position (greedy card-declutter accept test, mirroring the FIRMS pass).
   * Exported for unit tests.
   * @param {Array<{x: number, y: number}>} accepted - Accepted card positions.
   * @param {{x: number, y: number}} screen - Candidate window coordinates.
   * @param {number} minSepPx - Minimum separation in pixels.
   * @returns {boolean}
   */

  function cardScreenSeparated(accepted, screen, minSepPx) {
    const minSq = minSepPx * minSepPx;
    for (let i = 0; i < accepted.length; i += 1) {
      const dx = screen.x - accepted[i].x;
      const dy = screen.y - accepted[i].y;
      if (dx * dx + dy * dy < minSq) return false;
    }
    return true;
  }

  function displayVesselName(record) {
    if (hasRealName(record)) return String(record.name).trim();
    return record.mmsi ? `MMSI ${record.mmsi}` : t('VESSEL');
  }

  function formatSpeed(speed) {
    return t('{speed}KT', {
      speed:
        speed === null
          ? '--'
          : formatNumber(speed, {
              minimumFractionDigits: 1,
              maximumFractionDigits: 1,
              useGrouping: false,
            }),
    });
  }

  function formatHeading(heading) {
    return t('{heading}DEG', {
      heading: roundHeadingDegrees(heading) ?? '--',
    });
  }

  function formatPositionTime(time) {
    return time ? t('POS: {time}Z', { time }) : t('POS: LIVE');
  }
  return {
    updateSelectedVesselHud,
    resetSelectedVesselHud,
    buildVesselCard,
    buildSelectedVesselCard,
    vesselOverlayEntryId,
    cardScreenSeparated,
    displayVesselName,
  };
}
