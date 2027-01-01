import { findCamera } from '../../render/rendererOf.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { clone } from '../../geo/vector.js';
import {
  turnRateFromFixHistory,
  liftRepeatedGroundFix,
  staleHoldsForFix,
  synthesizeForwardKinematicsFix,
} from '../../data/motionModel.js';
import { POSITION_HISTORY_LIMIT, isSimulated } from './recordPolicy.js';
import { followsClock, noteGrounded, writeTimelineState } from './policy.js';
import { newestReport, pushReport } from '../../data/aircraftMotionRegime.js';
import * as ownPlaced from './placed.js';
import { aircraftCategory } from '../../data/aircraftClass.js';
import {
  historyAfterTrail,
  liveFixesAfterTrail,
  mergeAircraftTimelineFixes,
  recordsGeoid,
} from '../../data/timelineHistory.js';
import {
  fixesToFloor,
  settleTimelineRecord,
  unsettleTimelineRecord,
} from '../../data/timelineRecord.js';

/**
 * Note how late each report in a live snapshot is, and aim the display delay
 * again, before any contact is planned with it: a layer drawing nothing yet
 * takes the new delay at once.
 */
function noteDelivery(flightState, snapshot) {
  const delay = flightState._displayDelay;
  if (!delay) return;
  const receiptMs = Date.now();
  for (const observation of snapshot.records) {
    const reportMs = observation.positionTimeMs;
    if (!(Number.isFinite(reportMs) && reportMs > 0)) continue;
    const history = flightState._positionHistory.get(observation.id);
    const previous = history && newestReport(history);
    delay.noteReport(
      receiptMs,
      reportMs,
      previous ? Math.trunc(previous.epochMs) : undefined,
    );
  }
  delay.settle(receiptMs, { jump: !flightState._icons.count });
}

/**
 * Apply reconciled aircraft records to the layer's drawing and follow state.
 * @param {object} options
 * @param {object} [options.placed] Where the layer's aircraft are placed: the
 *   module whose functions this renderer calls (./placed.js's, by default),
 *   for a caller that keeps its own placement state.
 */
export function createFlightSnapshotRenderer({
  flightState,
  placement = null,
  placed = ownPlaced,
  records,
  militaryRegistry,
  groundFloor,
  rendering,
  tracking,
  motion,
  icons,
  enrichment,
  queries,
  categories = null,
  timelineRecords = null,
}) {
  const { askTrackedGround, observeLiveAircraft } = placed;
  const { refreshMilitaryRegistryIfStale, isMilitaryIcao } = militaryRegistry;
  const { warmGroundFloor, cachedGroundFloor } = groundFloor;
  /**
   * `replace`: the snapshot is the world at another time (the world clock
   * jumped), so it stands in for every contact: one it lacks is gone at once.
   * `handover`: the first live snapshot after the clock came back to live: it
   * stands in for every contact too, and those it has keep their icon and
   * model and ease on from where they are drawn; of those it lacks, only
   * those absence keeps (judged by their newest fix) stay.
   */
  return function applySnapshot(
    snapshot,
    viewer,
    { replace = false, handover = false } = {},
  ) {
    // Before init (or after destroy) there is no icon set to draw into.
    if (!flightState._icons) return { count: 0, ids: new Set() };
    const currentIcaos = new Set();
    const acceptedSnapshotIcaos = new Set();
    // Field-test round 3 (2026-07-06, Austin fleet-underground): viewer
    // subpoint + collected floor cells for the viewer-proximate low-contact
    // clamp below — one carto read per poll, one batch warm after the loop.
    const pose = findCamera(viewer || flightState._viewer)?.pose() ?? null;
    const hasSubpoint =
      Number.isFinite(pose?.lat) && Number.isFinite(pose?.lon);
    const viewerLatDeg = hasSubpoint ? pose.lat : null;
    const viewerLonDeg = hasSubpoint ? pose.lon : null;
    // The camera's height: from a whole-globe view no floor is near enough
    // to be seen, so none is asked for (floorNearEye).
    const viewerHeightKm = Number.isFinite(pose?.height)
      ? pose.height / 1000
      : 0;
    const floorWarmPoints = [];
    // Following the clock, fixes are taken as reported: no quadrant check.
    records.beginSnapshot(
      snapshot.observedAtMs,
      followsClock(flightState) ? null : snapshot.records,
    );
    // Live, the display delay follows how late this delivery's reports are.
    if (!replace && !followsClock(flightState))
      noteDelivery(flightState, snapshot);

    // Classification and display policy consume source-independent observations.
    refreshMilitaryRegistryIfStale();
    // Contacts per category, drawn or not, for the layer row; a simulated
    // one is drawn but never counted. The simulated ids follow each
    // contact's own record, not the snapshot: one this snapshot leaves out
    // may still be drawn (its grace, or tracked).
    const categoryCounts = new Map();
    categories?.beginSnapshot();
    for (const observation of snapshot.records) {
      const icao24 = observation.id;
      acceptedSnapshotIcaos.add(icao24);

      // Known-military aircraft: the dedicated military layer wins
      // (icon + track + click) while it is enabled — suppress the
      // OpenSky duplicate entirely (except a currently tracked one,
      // which hands off on untrack).
      const isMil = isMilitaryIcao(icao24);
      if (isMil && tracking._militaryLayerSuppresses(icao24)) {
        // Military-suppression: drop the duplicate with any 3D model too.
        if (flightState._icons.has(icao24)) icons._forgetContact(icao24);
        continue;
      }

      currentIcaos.add(icao24);
      const shownOnGround = unsettleTimelineRecord(flightState, icao24);
      const ownFloor =
        followsClock(flightState) &&
        Boolean(observation.fixes) &&
        timelineRecords?.floors(icao24) === true;
      const { prevMeta, meta, fixEpochMs } = records.receive(observation, {
        viewerLatDeg,
        viewerLonDeg,
        viewerHeightKm,
        trackedId: flightState._trackedIcao,
        floorWarmPoints,
        followsClock: followsClock(flightState),
        ownFloor,
      });
      const category = categories
        ? categories.categoryOf(icao24, meta)
        : aircraftCategory(meta.klass);
      if (isSimulated(meta)) flightState._simulatedIds.add(icao24);
      else {
        flightState._simulatedIds.delete(icao24);
        categoryCounts.set(category, (categoryCounts.get(category) || 0) + 1);
      }
      // A hidden category's contact is not drawn: it goes, icon and model.
      if (categories && !categories.drawn(icao24, meta)) {
        currentIcaos.delete(icao24);
        categories.hideContact(icao24);
        continue;
      }
      const position = fromDegrees(
        meta.rawLon,
        meta.rawLat,
        meta.renderAltitudeM,
      );
      const isTracked = icao24 === flightState._trackedIcao;

      // Following the clock, a record may carry its own track around the
      // time: the contact is placed on it, so the clock can move within it,
      // back as well as on, without another snapshot.
      const timelineHistory = followsClock(flightState)
        ? mergeAircraftTimelineFixes(
            flightState._positionHistory.get(icao24),
            observation,
            meta,
            meta.velocity,
            snapshot.observedAtMs ?? fixEpochMs,
            { geoidHeight: recordsGeoid(records) },
          )
        : null;
      // The record is the snapshot's moment; it is shown at the clock's.
      if (timelineHistory) {
        flightState._positionHistory.set(icao24, timelineHistory);
        // Drawn close, it stands on the ground under each of its fixes.
        if (ownFloor) {
          timelineRecords.floor(icao24);
          floorWarmPoints.push(
            ...fixesToFloor(timelineHistory, flightState.now()),
          );
        }
        settleTimelineRecord(flightState, icao24, writeTimelineState);
      }
      const groundFlipped =
        shownOnGround !== null && shownOnGround !== (meta.onGround === true);
      // Either flip retires the previous one-shot ground sample.
      if (groundFlipped) flightState._groundSnap.forget(icao24);
      noteGrounded(flightState, motion, icao24, meta.onGround);
      // A host-supplied placement, if any, is told every fix as taken.
      observeLiveAircraft(
        flightState,
        placement,
        icao24,
        fixEpochMs,
        meta,
        meta.velocity,
        meta.true_track,
      );
      if (timelineHistory) {
        if (isTracked)
          for (const entry of historyAfterTrail(
            timelineHistory,
            flightState._trailFixes,
            snapshot.observedAtMs ?? fixEpochMs,
          ))
            tracking._appendTrailFix(clone(entry.position), entry.epochMs, {
              nullAltitude: entry.inventedHeight,
              // The fix's own ground state, never the record's now.
              onGround: entry.onGround,
              track: entry.track,
            });
        meta.turnRateDps = 0;
      } else {
        // A tracked aircraft's live record may carry its recent fixes: its
        // trail runs through each of them, the newest included, and the
        // record's own report joins the trail only past them.
        const carried = isTracked
          ? liveFixesAfterTrail(
              flightState._trailFixes,
              observation,
              meta,
              meta.velocity,
              {
                geoidHeight: recordsGeoid(records),
                groundFloor,
                // As the track keeps a waypoint's altitude (tracking.js
                // `_backfillTrail`): above zero.
                hasAltitude: (altitudeM) => altitudeM > 0,
              },
            )
          : null;
        for (const entry of carried?.entries ?? [])
          tracking._appendTrailFix(clone(entry.position), entry.epochMs, {
            nullAltitude: entry.inventedHeight,
            onGround: entry.onGround,
            track: entry.track,
          });
        // Every fix it carries, held already or not: a report no newer than
        // them would step back along the trail.
        const carriedThroughMs = carried?.throughMs ?? -Infinity;
        // Append to position history stamped with the FEED's fix epoch
        // (time_position), not client receipt time — OpenSky positions arrive
        // 5-15s stale and receipt-time stamping is what caused the
        // back/forward oscillation. Only append when the fix actually
        // advances, so stale repeats don't create zero-dt segments.
        if (!flightState._positionHistory.has(icao24)) {
          flightState._positionHistory.set(icao24, []);
        }
        const history = flightState._positionHistory.get(icao24);
        const newest = history[history.length - 1];
        const report = newestReport(history);
        // Whole milliseconds, as the fix times are kept. A report newer than
        // the last report goes in, past any synthetic fix after it.
        if (
          !report ||
          Math.trunc(fixEpochMs) > Math.trunc(motion._fixEpochMs(report))
        ) {
          // Per-fix kinematics: the fix's own velocity/track ride along so the
          // extrapolation paths use the values that BELONG to the fix they
          // extend, not whatever the latest poll reported.
          pushReport(
            history,
            {
              ...motion._historyFix(
                fixEpochMs,
                position,
                meta.velocity,
                meta.true_track,
              ),
              // Drawn at an invented height: a trail seeded from history keeps no
              // position for it.
              inventedHeight: meta.renderAltitudeInvented === true,
              // Whether this report was on the ground: a trail backfill joins it
              // only across a landing or take-off it saw.
              onGround: meta.onGround === true,
            },
            POSITION_HISTORY_LIMIT,
          );
          // Turn rate from the fix-track history — computed once per new fix
          // (≤5 samples), consumed by the extrapolation paths at tick rate.
          meta.turnRateDps = turnRateFromFixHistory(history.slice(-5));
          // Trail accumulation is separate from the 5-fix DR history so the visible trail
          // keeps growing while tracked. Grounded contacts append too: a report on the
          // ground stands on its own cell's floor in the trail, never at the record's
          // height (a geoid stand-in or a neighbouring cell's floor), and is left out
          // until that floor is known.
          if (isTracked && fixEpochMs > carriedThroughMs)
            tracking._appendTrailFix(clone(position), fixEpochMs, {
              nullAltitude: meta.renderAltitudeInvented === true,
              onGround: meta.onGround === true,
              track: meta.true_track,
              estimated: meta.estimated === true,
              // A confirmed position jump: the pen lifts, however near.
              breakBefore: meta.positionJumped === true,
            });
        } else {
          const modelOwnsGroundVisual = rendering._modelOwnsVisual(icao24);
          if (!modelOwnsGroundVisual) {
            liftRepeatedGroundFix(newest, position, meta.onGround);
          }
          // Apply fresh kinematics only from a forward synthetic fix. Mutating
          // the historical fix reprojects the entire stale interval and snaps
          // the rendered aircraft when course or speed changes late. The stale
          // rules apply: none for a contact that holds at its report, a coast
          // capped from the real report, never below the ground. It is a motion
          // aid, not a report, so it never joins the trail.
          const kinematicsChanged =
            newest.velocity !== meta.velocity ||
            newest.track !== meta.true_track;
          const holds = staleHoldsForFix(newest, {
            onGround: meta.onGround,
            cachedGroundFloor,
          });
          // A held jump's report is not believed: it adds nothing.
          if (kinematicsChanged && !holds && !meta.positionCandidate) {
            const synthetic = synthesizeForwardKinematicsFix(newest, {
              // Following the clock, the snapshot's time is the moment it moves on from.
              epochMs: followsClock(flightState)
                ? snapshot.observedAtMs
                : Date.now(),
              velocity: meta.velocity,
              track: meta.true_track,
              turnRateDps: meta.turnRateDps,
              cachedGroundFloor,
            });
            if (synthetic) {
              history.push(synthetic);
              if (history.length > POSITION_HISTORY_LIMIT) history.shift();
              meta.turnRateDps = turnRateFromFixHistory(history.slice(-5));
            }
          }
        }
      }

      if (flightState._icons.has(icao24)) {
        // Reclassification, a ground flip (a restyle, never a removal), a
        // freshness change and the cockpit contract all land on the row's
        // style; motion re-plans from the updated history.
        icons._applyIconPresentation(icao24);
        icons._planIcon(icao24, handover ? { handover } : undefined);
        // Poll-path type, category or own-model change: same model resync
        // rule as the enrichment path — the fleet model or its scale, or the
        // model the contact brings of its own, may have changed.
        if (
          prevMeta?.klass !== meta.klass ||
          prevMeta?.category !== meta.category ||
          prevMeta?.typeCode !== meta.typeCode ||
          prevMeta?.model !== meta.model
        )
          rendering._syncModelToClass(icao24);
      } else {
        // Hidden while tracked: the tracked entity replaces it.
        icons._addIcon(icao24);
      }

      // Takeoff while TRACKED: ground traffic drew no trail, so start one
      // from the fresh airborne history (touchdown needs no action — the
      // append gate above simply freezes the existing trail).
      if (isTracked && groundFlipped && !meta.onGround)
        tracking._startTrail(icao24);

      // If this is the tracked aircraft, update label text
      // (position updates automatically via dead-reckoning CallbackProperty)
      // The ground under the tracked aircraft's new report is asked for on
      // its own, not behind every other contact's cells in this poll's batch:
      // until it is known, only the ground last known under it keeps it up.
      if (isTracked)
        askTrackedGround(flightState, groundFloor, meta, {
          lat: viewerLatDeg,
          lon: viewerLonDeg,
          heightKm: viewerHeightKm,
        });
      if (isTracked && flightState._trackedEntity) {
        tracking._updateTrackedLabelModel(icao24);
        // Re-ask the tracked plane's lookups each poll. Answered and queued
        // keys return at once; a lookup whose source failed runs again once
        // its cool-down has passed, and the route uses the callsign this
        // snapshot just recorded.
        enrichment._requestTypeEnrichment(icao24, true);
        enrichment._requestRouteEnrichment(icao24);
        enrichment._requestPhotoEnrichment(icao24);
      }
    }

    // Remove aircraft only after MISSING_POLL_LIMIT consecutive absences.
    // OpenSky routinely drops aircraft for a single poll; immediate removal
    // made planes blink and yanked the camera off actively tracked flights.
    // EXCEPTION: likely-landed planes (last fix low + slow) get only
    // LANDED_MISSING_POLL_LIMIT — their disappearance means "landed", not a
    // feed gap, and the full grace left phantom planes parked at airports.
    // Back at live, a contact it lacks is from the time the clock left: it
    // goes at once, unless absence keeps it as any poll would (a partial or
    // retaining snapshot, the tracked aircraft), judged by its newest fix.
    // No missed-poll grace, and a landed tracked aircraft is not kept.
    const absenceAtHandover = (icao24) => {
      const likelyLanded = queries._likelyLanded(icao24);
      const judged = records.absence(icao24, {
        complete: snapshot.complete,
        retainIds: snapshot.retainIds,
        likelyLanded,
        tracked: icao24 === flightState._trackedIcao && !likelyLanded,
        nowMs: flightState.now?.(),
      });
      return judged === 'stale' && icao24 !== flightState._trackedIcao
        ? 'remove'
        : judged;
    };
    const polls = followsClock(flightState)
      ? (flightState.timeline?.stepsApplied?.() ?? 1)
      : 1;
    const keepMissingMs = followsClock(flightState)
      ? flightState.timeline?.keepMissingMs?.()
      : undefined;
    const absentIds = [];
    for (const icao24 of flightState._icons.ids()) {
      if (!currentIcaos.has(icao24)) absentIds.push(icao24);
    }
    for (const icao24 of absentIds) {
      // A simulated contact's absence is deliberate, not a reception gap:
      // it goes at once, with no grace, retention or tracked hold.
      const absence =
        replace || isSimulated(flightState.records.data.get(icao24))
          ? 'remove'
          : handover
            ? absenceAtHandover(icao24)
            : records.absence(icao24, {
                complete: snapshot.complete,
                retainIds: snapshot.retainIds,
                likelyLanded: queries._likelyLanded(icao24),
                tracked: icao24 === flightState._trackedIcao,
                nowMs: flightState.now?.(),
                polls,
                keepMissingMs,
              });
      if (absence === 'retain') continue;
      if (absence === 'stale') {
        icons._applyIconPresentation(icao24); // the faded freshness alpha
        if (icao24 === flightState._trackedIcao && flightState._trackedEntity) {
          // Honest readout: the tracked plane has no faded icon (its
          // entity owns the visual), so refresh the label — with icao24 now
          // in _missingPolls, _trackedLabelText appends the STALE cue so
          // last-known velocity/altitude aren't presented as live.
          tracking._updateTrackedLabelModel(icao24);
        }
        continue;
      }

      // If the tracked flight is truly gone, clear tracking BEFORE deleting
      // its state: teardown reads the maps this loop
      // is about to delete (billboard restore, DR cache reset), and we must
      // never leave the camera mid-follow with stale tracking state. The
      // camera is then RELEASED IN PLACE — it stays where the follow left
      // it, fully free, with no overview flyTo.
      if (icao24 === flightState._trackedIcao) {
        tracking._clearTracking(false, { evicted: true });
      }

      icons._forgetContact(icao24); // aged out: its 3D model goes too (no orphan / cap leak)
    }

    // The tracked contact at the new time: its trail starts there. Back at
    // live its trail goes on.
    if (
      replace &&
      flightState._trackedIcao &&
      currentIcaos.has(flightState._trackedIcao)
    )
      tracking._startTrail(flightState._trackedIcao);

    // Ambient type enrichment: give ON-SCREEN planes real types (bounded
    // sweep — see _sweepAmbientEnrichment; internally fail-silent).
    enrichment._sweepAmbientEnrichment();

    // 2026-08-19: the loop above only ever collects FIX cells, but a grounded
    // contact renders across every cell its dead-reckoned position drifts
    // through. Add those too, so the display clamp has data where the contact
    // actually is instead of silently passing.
    motion._collectDisplayCorridorCells(
      floorWarmPoints,
      viewerLatDeg,
      viewerLonDeg,
      viewerHeightKm,
    );

    // Warm the viewer-proximate low-contact floor cells in one fire-and-forget,
    // single-flight batch. The next poll reads them synchronously. The tracked
    // history adds its cells: cold ones to the DEM warm, and ones the mesh can
    // lift to the sampler, a few ahead of the contacts'. It is floored again on
    // what they found.
    const floorBatch = tracking._floorBatch(
      floorWarmPoints,
      viewerLatDeg,
      viewerLonDeg,
    ) ?? { warm: floorWarmPoints, mesh: floorWarmPoints };
    warmGroundFloor(floorBatch.warm);
    // Sample the RENDERED mesh for those same cells (a few probes
    // per cell, budget-capped, viewer-proximate, google-3d regime only). Own
    // billboards/models are excluded so a vertical probe can't land on an
    // aircraft instead of the pavement.
    // The probes are spread over the frames after this poll; what they
    // miss or the gate refuses reaches the history's cells through the
    // batch's reports, and readings they take are drawn on the next poll.
    rendering._sampleMeshFloor(
      floorBatch.mesh,
      viewerLatDeg,
      viewerLonDeg,
      floorBatch,
    );
    tracking._refloorTrail();

    // Re-floor stale grounded contacts when a floor warms after their last fix. A parked
    // contact does not move, so lifting its stored fix in place is safe.
    motion._refloorStaleGroundedContacts(currentIcaos);
    categories?.setCounts(categoryCounts);
    flightState._thinningDirty = true;
    icons._applyAltitudeThinning?.(icons._displayMs(), Date.now(), null, true);

    return { count: flightState._icons.count, ids: acceptedSnapshotIcaos };
  };
}
