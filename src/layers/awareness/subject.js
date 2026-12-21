import { followedOf } from '../../data/followed.js';
import {
  AWARENESS_RADIUS_M,
  AWARENESS_RELATIONSHIP,
} from '../../data/militaryAwarenessEngine.js';
import { layerFeedState } from '../../data/feedState.js';
import { layerDataTime } from '../../time/ageUnit.js';
import { msg, t } from '../../i18n/index.js';
import { clone, distance, fromDegrees } from '../../geo/index.js';
import {
  AWARENESS_QUERY_LIMIT,
  SOURCE_LABEL,
  SUBJECT_PRESENCE,
  AWARENESS_PAGE_SIZE,
} from './policy.js';
import { awarenessRefreshRequired } from './model.js';
import {
  isFlightLayer,
  summarizeAwarenessCohortForNavigation,
} from './navigation.js';
import { summarizeInstallationViewport } from './queries.js';
import { historySubjectSnapshot } from './history.js';

// coverageLabel is machine-composed English from installations/controls.js
// (pinned by src/data/militaryInstallations.test.mjs); translate the known
// forms here, pass anything else through.
const WITHIN_KM_RE = /^WITHIN (\d+) KM$/;

function localizeCoverageLabel(label) {
  if (typeof label !== 'string' || !label) return label;
  if (label === 'CURRENT VIEWPORT ONLY') return t('CURRENT VIEWPORT ONLY');
  const within = WITHIN_KM_RE.exec(label);
  if (within) return t('WITHIN {km} KM', { km: within[1] });
  return label;
}

/** @typedef {import('../../render/contract/common').Ecef} Ecef */

/**
 * Decide whether a source-scoped context clear belongs to the current subject.
 * @param {{layerId?: string}|null} subject Current awareness subject.
 * @param {{layerId?: string}|null} cleared Cleared source detail.
 * @returns {boolean} Whether the current subject should be cleared.
 */

export function awarenessClearMatchesSubject(subject, cleared) {
  return Boolean(subject?.layerId && cleared?.layerId === subject.layerId);
}

export function createSubject({ state: layerState, services, parts }) {
  const aisLiveVesselsLayer = services.vessels;
  const militaryInstallationsLayer = services.installations;
  const flightsLayer = services.flights;
  const militaryFlightsLayer = services.military;

  function evaluateSubject(
    subject,
    sourceStates = parts.queries.collectSourceStates(),
  ) {
    const position = subject?.position;
    if (!position) return null;
    const flightsState = sourceStates.flights;
    const militaryState = sourceStates.military;
    const vesselsState = sourceStates['ais-live-vessels'];
    const installationsState = sourceStates['military-installations'];
    const evaluatedAt = Date.now();
    // A poll in flight keeps FALLBACK or STALE: the revision key ignores loading.
    // Before the first answer there is no snapshot, so loading stays.
    const sourceStatus = (sourceState) => {
      const feedState = layerFeedState(
        sourceState.available
          ? { ...sourceState.stats, loading: false }
          : sourceState.stats,
      );
      return feedState === 'fallback' || feedState === 'stale'
        ? feedState
        : null;
    };
    const retainedProvenance = (id, label, sourceState, fallbackSource) => {
      const retainedSource = sourceState.stats.source || fallbackSource;
      return {
        id,
        name: label,
        enabled: sourceState.enabled,
        source: retainedSource,
        stats: { ...sourceState.stats, source: retainedSource },
      };
    };
    const cohort = (id, label, sourceState, summary, extra = {}) => ({
      id,
      label: t(label),
      source: sourceState.stats.source || SOURCE_LABEL[id],
      sourceStatus: sourceStatus(sourceState),
      // When the snapshot's data is from and the time it is read at, so a
      // snapshot that stopped updating shows its age by the shared rule.
      sourceDataAt: layerDataTime(sourceState.stats),
      sourceAtMs: Number.isFinite(sourceState.stats.atMs)
        ? sourceState.stats.atMs
        : null,
      provenance: retainedProvenance(id, label, sourceState, SOURCE_LABEL[id]),
      ...extra,
      summary,
    });
    // Same engine the voice analyst calls — see collectAircraftProximityWindow.
    const aircraftWindow = parts.queries.collectAircraftProximityWindow(
      position,
      { subject },
    );
    const { flights, military, completeByLayer } = aircraftWindow;
    const vessels = aisLiveVesselsLayer
      .getNearby(position, AWARENESS_RADIUS_M, AWARENESS_QUERY_LIMIT)
      .filter(
        (item) =>
          !parts.queries.isSame(subject, item, 'ais-live-vessels', 'id'),
      );
    const coverage = installationsState.stats?.coverage;
    const installationRadius =
      coverage?.kind === 'subject' && Number.isFinite(coverage.radiusM)
        ? coverage.radiusM
        : AWARENESS_RADIUS_M;
    const installations = militaryInstallationsLayer
      .getNearby(position, installationRadius, AWARENESS_QUERY_LIMIT)
      .filter(
        (item) =>
          !parts.queries.isSame(subject, item, 'military-installations', 'id'),
      );
    return {
      subject,
      evaluatedAt,
      radiusM: AWARENESS_RADIUS_M,
      cohorts: [
        cohort(
          'flights',
          msg('Flights'),
          flightsState,
          summarizeAwarenessCohortForNavigation(flights, flightsState, {
            navigationLimit: AWARENESS_QUERY_LIMIT,
            complete: completeByLayer.flights,
          }),
        ),
        cohort(
          'military',
          msg('Military flights'),
          militaryState,
          summarizeAwarenessCohortForNavigation(military, militaryState, {
            navigationLimit: AWARENESS_QUERY_LIMIT,
            complete: completeByLayer.military,
          }),
        ),
        cohort(
          'ais-live-vessels',
          msg('AIS vessels'),
          vesselsState,
          summarizeAwarenessCohortForNavigation(vessels, vesselsState),
        ),
        cohort(
          'military-installations',
          msg('Mapped installations'),
          installationsState,
          summarizeInstallationViewport(installations, installationsState),
          {
            coverage:
              localizeCoverageLabel(installationsState.stats.coverageLabel) ||
              t('CURRENT VIEWPORT ONLY'),
          },
        ),
      ],
    };
  }

  function subjectKey(subject) {
    return subject ? `${subject.layerId}:${subject.id}` : '';
  }

  function normalizeContextId(value) {
    return String(value || '')
      .trim()
      .toLowerCase();
  }

  function normalizedSubjectKey(subject) {
    if (!subject) return '';
    return `${normalizeContextId(subject.layerId)}:${normalizeContextId(subject.id)}`;
  }

  /**
   * Resolve the source-owned aircraft that currently owns the follow camera.
   * Both flight layers may briefly retain local state during a cross-layer
   * handoff, so the viewer's normalized tracked identity is the tie-breaker.
   * @returns {{layerId: string, id: string, label: string, position: Ecef}|null}
   *   Detached awareness subject, or null when no flight owns the follow camera.
   */

  function currentTrackedFlightSubject() {
    const trackedKey = normalizeContextId(followedOf(layerState.viewer)?.key);
    if (!trackedKey) return null;
    const subjects = [
      flightsLayer.getTrackedSubject(),
      militaryFlightsLayer.getTrackedSubject(),
    ];
    return (
      subjects.find(
        (subject) => normalizedSubjectKey(subject) === trackedKey,
      ) || null
    );
  }

  function subjectCohortFeedUnknown() {
    const cohort = layerState.results?.cohorts?.find(
      (item) => item.id === layerState.subject?.layerId,
    );
    return (
      cohort?.summary?.relationship === AWARENESS_RELATIONSHIP.UNKNOWN &&
      cohort.summary.count === null
    );
  }

  function selectSubject(subject) {
    if (!layerState.enabled || !subject?.position) return;
    parts.panel.startAwarenessPageRotation();
    const key = subjectKey(subject);
    layerState.navigationVisited.add(key);
    const suppressHistory = layerState.suppressedHistoryKey === key;
    layerState.pendingSelectionKey = null;
    layerState.suppressedHistoryKey = null;
    if (!suppressHistory) {
      const current = layerState.navigationHistory[layerState.navigationIndex];
      if (subjectKey(current) !== key) {
        layerState.navigationHistory.splice(layerState.navigationIndex + 1);
        layerState.navigationHistory.push({
          ...historySubjectSnapshot(
            subject,
            parts.history.historySourceItem(subject),
          ),
          position: clone(subject.position),
        });
        layerState.navigationIndex = layerState.navigationHistory.length - 1;
      }
    }
    layerState.subject = subject;
    // A newly chosen contact starts present; the next refresh re-decides.
    layerState.subjectMissing = false;
    refreshSelectedSubject(true);
  }

  /**
   * Resolve the currently displayed position for a selected live subject. Flight
   * tracking owns the motion callback, so awareness consumes its cached display
   * position instead of creating a second tracker or extrapolation path.
   * @param {{layerId: string, id: string, position: Ecef}} subject Current subject.
   * @param {object} [options] Position materialization controls.
   * @param {boolean} [options.allowCollectionMaterialization=true] Whether a layer-wide fallback may run.
   * @returns {Ecef|null} A cloned live position when one is available.
   */

  const drawnQuery = { drawnFor: null };
  const drawnRefreshScratch = { x: 0, y: 0, z: 0 };

  function resolveSubjectPosition(
    subject,
    { allowCollectionMaterialization = true } = {},
  ) {
    if (!subject?.position) return null;
    if (subject.layerId === 'flights' || subject.layerId === 'military') {
      const layer =
        subject.layerId === 'flights' ? flightsLayer : militaryFlightsLayer;
      drawnQuery.drawnFor = subject.id;
      const drawn = layer?.getTrackedDrawnPosition?.(
        drawnRefreshScratch,
        drawnQuery,
      );
      if (drawn) {
        const contactPresent = layer?.hasContact?.(subject.id);
        return {
          position: clone(drawn),
          presence:
            contactPresent === false
              ? SUBJECT_PRESENCE.MISSING
              : contactPresent === true
                ? SUBJECT_PRESENCE.LIVE
                : SUBJECT_PRESENCE.UNCHECKED,
        };
      }
      const followed = followedOf(layerState.viewer);
      const sameFollowed = String(followed?.key || '') === subjectKey(subject);
      const trackedPosition =
        (sameFollowed ? followed?.visualPosition?.() : null) ??
        followed?.displayPosition?.();
      if (trackedPosition) {
        return {
          position: clone(trackedPosition),
          // Only the follow camera's own contact proves presence this way; a
          // different tracked entity says nothing about this subject.
          presence: sameFollowed
            ? SUBJECT_PRESENCE.LIVE
            : SUBJECT_PRESENCE.UNCHECKED,
        };
      }
      // Cockpit already materializes its tracked position every rendered frame.
      // If that frame-owned cache is temporarily unavailable, keep the last
      // awareness position instead of allocating/scanning up to 1,000 contacts.
      if (!allowCollectionMaterialization) {
        return {
          position: clone(subject.position),
          presence: SUBJECT_PRESENCE.UNCHECKED,
        };
      }
      return collectionSubjectPosition(
        subject,
        layer.getAllPositions(1000),
        layer,
      );
    }
    if (subject.layerId === 'ais-live-vessels') {
      if (!allowCollectionMaterialization) {
        return {
          position: clone(subject.position),
          presence: SUBJECT_PRESENCE.UNCHECKED,
        };
      }
      return collectionSubjectPosition(
        subject,
        aisLiveVesselsLayer.getAllPositions(12000),
        aisLiveVesselsLayer,
      );
    }
    // Mapped installations come from static geometry, not a live feed: there is
    // nothing to be culled from.
    return {
      position: clone(subject.position),
      presence: SUBJECT_PRESENCE.LIVE,
    };
  }

  /**
   * Read a moving aircraft subject's per-frame drawn ECEF position without
   * scanning collections or running a second dead-reckoning pass.
   * @param {{layerId?: string, id?: string}|null} subject Current subject.
   * @param {{x: number, y: number, z: number}} [out] Optional scratch output.
   * @returns {{x: number, y: number, z: number}|null} Drawn ECEF position, or
   *   null when the subject is not an active aircraft or has no drawn cache.
   */
  function resolveDrawnAircraftPosition(subject, out) {
    if (
      !subject ||
      (subject.layerId !== 'flights' && subject.layerId !== 'military')
    )
      return null;
    const layer =
      subject.layerId === 'flights' ? flightsLayer : militaryFlightsLayer;
    drawnQuery.drawnFor = subject.id;
    const drawn = layer?.getTrackedDrawnPosition?.(out, drawnQuery);
    if (drawn) return drawn;
    const followed = followedOf(layerState.viewer);
    if (String(followed?.key || '') !== subjectKey(subject)) return null;
    const tracked =
      followed?.visualPosition?.() ?? followed?.displayPosition?.() ?? null;
    if (!tracked) return null;
    if (!out) return tracked;
    out.x = tracked.x;
    out.y = tracked.y;
    out.z = tracked.z;
    return out;
  }

  /**
   * Locate a subject inside its layer's live collection, keeping the last known
   * position when it is gone.
   *
   * Presence comes from the layer's O(1) `hasContact`, never from the rows:
   * `getAllPositions` stops at its cap and the flights layer routinely carries
   * ~11k contacts against a 1,000-row cap, so "not in the rows" is not "gone".
   * The rows are only consulted for a fresher position — a contact past the cap
   * keeps its last known position while still reading as present.
   * @param {{id: string, position: Ecef}} subject Current subject.
   * @param {Array<{id: string, position: Ecef}>} rows Live collection rows.
   * @param {{hasContact?: function}} layer The owning source layer.
   * @returns {{position: Ecef, presence: string}} Position plus presence verdict.
   */

  function collectionSubjectPosition(subject, rows, layer) {
    const collection = Array.isArray(rows) ? rows : [];
    const current = collection.find(
      (item) => String(item.id) === String(subject.id),
    );
    // null/undefined means the layer cannot answer (disabled or not yet loaded).
    const known = layer?.hasContact?.(subject.id);
    const presence =
      known === true
        ? SUBJECT_PRESENCE.LIVE
        : known === false
          ? SUBJECT_PRESENCE.MISSING
          : SUBJECT_PRESENCE.UNCHECKED;
    return {
      position: current?.position
        ? clone(current.position)
        : clone(subject.position),
      presence,
    };
  }

  /**
   * Re-resolve a live subject's DISPLAY label from the layer that owns it.
   *
   * The subject snapshot is captured once at selection time, but a contact's
   * label INPUTS can arrive later: adsbdb enrichment supplies a registration
   * seconds after a callsign-less aircraft is selected, so every other surface
   * swapped `ae1fa4` → `N123AB` while the cached Context subject kept the hex.
   * The owning layer's tracked-subject accessor already applies the layer's
   * label convention (callsign → registration → icao24), so ask it rather than
   * re-deriving the chain here.
   *
   * Identity (`subject.id`) is NEVER re-derived — only the rendered string.
   * @param {{layerId: string, id: string, label: string}} subject Current subject.
   * @param {?object} [tracked] The subject's tracked descriptor, when the
   *   caller already has it (see trackedSubjectOf).
   * @returns {string} The current label, or the cached one when the owning layer
   *   has no tracked subject (e.g. a cross-layer handoff is in flight).
   */

  function resolveSubjectLabel(subject, tracked = trackedSubjectOf(subject)) {
    return tracked?.label || subject?.label;
  }

  /**
   * The owning flight layer's tracked-subject descriptor when it describes
   * this subject, else null. Built once per refresh and shared by the label
   * and the photo.
   * @param {{layerId: string, id: string}|null} subject Current subject.
   * @returns {?{id: string, label: string, photo?: ?object}}
   */
  function trackedSubjectOf(subject) {
    if (!isFlightLayer(subject?.layerId)) return null;
    const layer =
      subject.layerId === 'flights' ? flightsLayer : militaryFlightsLayer;
    const tracked = layer.getTrackedSubject();
    return tracked && String(tracked.id) === String(subject.id)
      ? tracked
      : null;
  }

  /**
   * The subject's photo, for the Contacts panel: the tracked airliner's
   * Planespotters photo, or the selected vessel's Wikimedia Commons photo.
   *
   * The flights layer looks photos up only for the plane it tracks, the
   * vessel layer only for the vessel selected; an installation, a military
   * aircraft or an untracked flight has none.
   * @param {{layerId: string, id: string}|null} subject Current subject.
   * @param {?object} [tracked] The subject's tracked descriptor, when the
   *   caller already has it.
   * @returns {?{src: string, width: ?number, height: ?number, photographer: string, link: string, licence?: string}}
   */
  function resolveSubjectPhoto(subject, tracked = trackedSubjectOf(subject)) {
    if (subject?.layerId === 'ais-live-vessels')
      return aisLiveVesselsLayer.getVesselPhoto(subject.id) ?? null;
    return subject?.layerId === 'flights' && tracked?.photo
      ? tracked.photo
      : null;
  }

  /** Refresh proximity counts/distances against the subject's current live position. */

  function refreshSelectedSubject(force = false) {
    if (!layerState.enabled || !layerState.subject) return;
    const sources = parts.queries.collectSourceStates();
    const nextSourceRevision = parts.queries.sourceRevision(sources);
    const sourceRevisionChanged =
      nextSourceRevision !== layerState.sourceRevision;
    const resolved = resolveSubjectPosition(layerState.subject, {
      allowCollectionMaterialization:
        !document.body?.classList?.contains('cockpit-mode') ||
        sourceRevisionChanged,
    });
    if (!resolved) return;
    const { position, presence } = resolved;
    // Mapped installations load around the subject, not the (follow/Cockpit)
    // camera view. The installation layer moves its window only after the
    // subject travels far enough, so this per-refresh call is cheap.
    if (!layerState.passive)
      militaryInstallationsLayer.setContextAnchor(position);
    // UNCHECKED leaves the verdict alone: this tick simply did not look.
    if (presence === SUBJECT_PRESENCE.LIVE) layerState.subjectMissing = false;
    else if (presence === SUBJECT_PRESENCE.MISSING)
      layerState.subjectMissing = true;
    const tracked = trackedSubjectOf(layerState.subject);
    const nextLabel = resolveSubjectLabel(layerState.subject, tracked);
    const labelChanged = nextLabel !== layerState.subject.label;
    // The panel reads the photo from here, with the subject it belongs to.
    const photo = resolveSubjectPhoto(layerState.subject, tracked);
    layerState.subjectPhoto = photo
      ? {
          layerId: layerState.subject.layerId,
          id: layerState.subject.id,
          photo,
        }
      : null;
    // A photo arriving after selection is render-worthy on its own, as a label.
    const photoChanged =
      (photo?.src ?? null) !== (layerState.panelView?.photo?.src ?? null);
    layerState.subject = { ...layerState.subject, position, label: nextLabel };
    const movementM = layerState.lastEvaluatedPosition
      ? distance(layerState.lastEvaluatedPosition, position)
      : Infinity;
    if (
      !awarenessRefreshRequired({
        force,
        hasResults: Boolean(layerState.results),
        movementM,
        sourceRevisionChanged,
      })
    ) {
      layerState.results.subject = layerState.subject;
      parts.rendering.renderVisual(layerState.subject);
      // The panel markup embeds `subject.label`, so a label that changed while
      // the contact was stationary (async enrichment answering after selection)
      // is render-worthy ON ITS OWN. Without this the standalone Context panel
      // kept the ICAO hex until unrelated movement, a source-revision bump, or
      // page rotation happened to repaint it. Gated on an ACTUAL change so the
      // common no-op refresh (every 750 ms) still costs no repaint.
      if (labelChanged || photoChanged) parts.panel.renderResults();
      parts.rendering.scheduleDirectionOverlayUpdate(force);
      return;
    }
    layerState.results = evaluateSubject(layerState.subject, sources);
    layerState.sourceRevision = nextSourceRevision;
    layerState.lastEvaluatedPosition = clone(position);
    for (const cohort of layerState.results.cohorts) {
      const maxPage = Math.max(
        0,
        Math.floor(
          Math.max(0, cohort.summary.nearest.length - 1) / AWARENESS_PAGE_SIZE,
        ) * AWARENESS_PAGE_SIZE,
      );
      layerState.cohortPages.set(
        cohort.id,
        Math.min(layerState.cohortPages.get(cohort.id) || 0, maxPage),
      );
    }
    parts.rendering.renderVisual(layerState.subject);
    parts.panel.renderResults();
    parts.rendering.scheduleDirectionOverlayUpdate(force);
  }

  function subjectFromContext(record) {
    if (
      !record ||
      !['ais-live-vessels', 'military-installations'].includes(record.layerId)
    )
      return null;
    const latitude = Number(record.latitude);
    const longitude = Number(record.longitude);
    if (!Number.isFinite(latitude) || !Number.isFinite(longitude)) return null;
    // A vessel reads as its name and MMSI; a vessel named by its MMSI alone
    // already carries it.
    const label = String(record.label || record.id);
    const mmsi = String(record.properties?.mmsi || '');
    return {
      layerId: record.layerId,
      id: record.properties?.vesselId || record.id,
      // i18n-ignore: MMSI is a radio identity code, as on the vessel card
      label: mmsi && !label.includes(mmsi) ? `${label} · MMSI ${mmsi}` : label,
      memberNames: record.properties?.memberNames || [],
      // A mapped site's names, for its heading; `label` stays the data name.
      localNames: record.properties?.localNames,
      originalName: record.properties?.originalName,
      position: fromDegrees(longitude, latitude, 0),
    };
  }

  /**
   * The AIS vessel the user has selected, as a subject. Contacts turned on
   * after the selection never heard its `gev:entity-selected`, so activation
   * asks the vessel layer and shapes its answer as that event's record.
   * @returns {object|null} Detached subject, or null when no vessel is selected.
   */

  function currentSelectedVesselSubject() {
    const info = aisLiveVesselsLayer.getSelectedInfo();
    if (!info?.id) return null;
    return subjectFromContext({
      layerId: 'ais-live-vessels',
      id: info.id,
      label: info.name || info.mmsi || info.id,
      latitude: info.latitude,
      longitude: info.longitude,
      properties: { vesselId: info.id, mmsi: info.mmsi },
    });
  }

  /**
   * Record that the current subject left its feed on its own.
   *
   * The subject, its cohort results and its navigation history all survive: the
   * Contact panel keeps rendering them behind a CONTACT LOST cue, and PREVIOUS /
   * NEXT stay operable so the operator can step off. Nulling the subject here
   * instead would take the panel — and those controls — off screen.
   */

  function markSubjectEvicted() {
    if (!layerState.subject) return;
    layerState.subjectMissing = true;
  }

  function clearAwarenessSubject() {
    militaryInstallationsLayer.setContextAnchor(null);
    layerState.autoFocusRetryPending = false;
    layerState.subject = null;
    layerState.subjectPhoto = null;
    layerState.subjectMissing = false;
    layerState.results = null;
    layerState.navigationHistory = [];
    layerState.navigationVisited.clear();
    layerState.navigationIndex = -1;
    layerState.suppressedHistoryKey = null;
    layerState.pendingSelectionKey = null;
    layerState.lastEvaluatedPosition = null;
    layerState.sourceRevision = '';
    layerState.cohortPages.clear();
    parts.panel.stopAwarenessPageRotation();
    parts.rendering.clearVisual();
    parts.panel.hidePanel();
  }
  return {
    evaluateSubject,
    subjectKey,
    currentTrackedFlightSubject,
    subjectCohortFeedUnknown,
    selectSubject,
    resolveDrawnAircraftPosition,
    resolveSubjectPhoto,
    refreshSelectedSubject,
    subjectFromContext,
    currentSelectedVesselSubject,
    markSubjectEvicted,
    clearAwarenessSubject,
  };
}
