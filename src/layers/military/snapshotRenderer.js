import { findCamera } from '../../render/rendererOf.js';
import { fromDegrees } from '../../geo/ellipsoid.js';
import { clone } from '../../geo/vector.js';
import {
  turnRateFromFixHistory,
  liftRepeatedGroundFix,
  staleHoldsForFix,
  synthesizeForwardKinematicsFix,
} from '../../data/motionModel.js';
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
import { POSITION_HISTORY_LIMIT } from '../flights/recordPolicy.js';
import { followsClock, writeTimelineState } from './policy.js';
import { newestReport, pushReport } from '../../data/aircraftMotionRegime.js';
import * as ownPlaced from '../flights/placed.js';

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
 * Apply military record changes to the layer's drawing and existing follow
 * operations.
 * @param {object} options
 * @param {object} [options.placed] Where the layer's aircraft are placed: the
 *   module whose functions this renderer calls (../flights/placed.js's, by
 *   default), for a caller that keeps its own placement state.
 */
export function createMilitarySnapshotRenderer({
  flightState,
  placement = null,
  placed = ownPlaced,
  records,
  groundFloor,
  militaryRegistry,
  rendering,
  tracking,
  motion,
  icons,
  queries,
  timelineRecords = null,
}) {
  const { askTrackedGround, observeLiveAircraft } = placed;
  const { warmGroundFloor, cachedGroundFloor } = groundFloor;
  const { registerMilitaryIcaos } = militaryRegistry;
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
    const receiptNowMs = snapshot.observedAtMs;
    // Following the clock, fixes are taken as reported: no quadrant check.
    records.beginSnapshot(
      snapshot.observedAtMs,
      followsClock(flightState) ? null : snapshot.records,
    );
    // Live, the display delay follows how late this delivery's reports are.
    if (!replace && !followsClock(flightState))
      noteDelivery(flightState, snapshot);
    // Coarse floor cells to warm for the below-ground clamp — collected during
    // the loop (low airborne contacts only), batch-resolved once after it.
    // Never a fetch inside the loop.
    const _floorWarmPoints = [];
    // Where the camera is: only floors near it, its height counted, are asked
    // for (floorNearEye); from a whole-globe view none is.
    const pose = findCamera(flightState._viewer)?.pose() ?? null;
    const hasSubpoint =
      Number.isFinite(pose?.lat) && Number.isFinite(pose?.lon);
    const viewerHeightKm = Number.isFinite(pose?.height)
      ? pose.height / 1000
      : 0;

    for (const aircraft of snapshot.records) {
      const icao24 = aircraft.id;

      currentIcaos.add(icao24);
      const shownOnGround = unsettleTimelineRecord(flightState, icao24);
      const ownFloor =
        followsClock(flightState) &&
        Boolean(aircraft.fixes) &&
        timelineRecords?.floors(icao24) === true;
      const { prevMeta, meta, fixEpochMs } = records.receive(aircraft, {
        observedAtMs: receiptNowMs,
        floorWarmPoints: _floorWarmPoints,
        viewerLatDeg: hasSubpoint ? pose.lat : null,
        viewerLonDeg: hasSubpoint ? pose.lon : null,
        viewerHeightKm,
        modelOwnsVisual: aircraft.onGround
          ? rendering._modelOwnsVisual(icao24)
          : false,
        followsClock: followsClock(flightState),
        ownFloor,
      });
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
            aircraft,
            meta,
            meta.speedMps,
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
          _floorWarmPoints.push(
            ...fixesToFloor(timelineHistory, flightState.now()),
          );
        }
        settleTimelineRecord(flightState, icao24, writeTimelineState);
      }
      const groundFlipped =
        shownOnGround !== null && shownOnGround !== (meta.onGround === true);
      if (groundFlipped) flightState._groundSnap.forget(icao24);
      // A host-supplied placement, if any, is told every fix as taken.
      observeLiveAircraft(
        flightState,
        placement,
        icao24,
        fixEpochMs,
        meta,
        meta.speedMps,
        meta.track,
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
              aircraft,
              meta,
              meta.speedMps,
              {
                geoidHeight: recordsGeoid(records),
                groundFloor,
                // As the trace keeps a point's altitude (tracking.js
                // `_backfillTrail`): any.
                hasAltitude: Number.isFinite,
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
        // Append to position history stamped with the FEED's fix epoch.
        // adsb.lol's seen_pos is the AGE in seconds of the last position
        // report, so the fix epoch is receipt time minus that age. Only
        // append when the fix actually advances, so stale repeats don't
        // create zero-dt segments.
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
                meta.speedMps,
                meta.track,
              ),
              // Drawn at an invented height: a trail seeded from history keeps no
              // position for it.
              inventedHeight: meta.renderAltitudeInvented === true,
              // Whether this report was on the ground: a trail backfill joins
              // it only across a landing or take-off it saw.
              onGround: meta.onGround === true,
            },
            POSITION_HISTORY_LIMIT,
          );
          // Turn rate from the fix-track history — computed once per new fix
          // (≤5 samples), consumed by the extrapolation paths at tick rate.
          meta.turnRateDps = turnRateFromFixHistory(history.slice(-5));
          // Trail accumulation is separate from the 5-fix DR history so the
          // visible trail keeps growing while tracked. Grounded contacts append
          // too. _appendTrailFix stands their positions on the floor (left out
          // until it is known) so the ground leg drapes.
          if (isTracked && fixEpochMs > carriedThroughMs)
            tracking._appendTrailFix(clone(position), fixEpochMs, {
              nullAltitude: meta.renderAltitudeInvented === true,
              // On the ground: the trail stands it on the floor there.
              onGround: meta.onGround === true,
              track: meta.track,
              // A confirmed position jump: the pen lifts, however near.
              breakBefore: meta.positionJumped === true,
            });
        } else {
          const modelOwnsGroundVisual = rendering._modelOwnsVisual(icao24);
          if (!modelOwnsGroundVisual) {
            liftRepeatedGroundFix(newest, position, meta.onGround);
          }
          // A forward synthetic fix follows the stale rules (none while the
          // contact holds at its report, a coast capped from the real report,
          // never below the ground) and is a motion aid, never a trail report.
          const kinematicsChanged =
            newest.velocity !== meta.speedMps || newest.track !== meta.track;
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
              velocity: meta.speedMps,
              track: meta.track,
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
        // Per-type fleet models: a type or category change can mean a
        // different model OR scale — resync the live model, any in-flight
        // load, and the tracked standalone (mirror of flights.js).
        if (
          prevMeta?.klass !== meta.klass ||
          prevMeta?.type !== meta.type ||
          prevMeta?.category !== meta.category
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
          lat: hasSubpoint ? pose.lat : null,
          lon: hasSubpoint ? pose.lon : null,
          heightKm: viewerHeightKm,
        });
      if (isTracked && flightState._trackedEntity) {
        tracking._updateTrackedLabelModel(icao24);
      }
    }

    // Warm the low-airborne floor cells in one fire-and-forget, single-flight
    // batch. The next poll reads them synchronously. The tracked trail adds its
    // cells: cold ones to the DEM warm, and ones the mesh can lift to the
    // sampler, a few ahead of the contacts'. It is floored again on what they
    // found.
    const viewerLat = hasSubpoint ? pose.lat : undefined;
    const viewerLon = hasSubpoint ? pose.lon : undefined;
    const floorBatch = tracking._floorBatch(
      _floorWarmPoints,
      viewerLat,
      viewerLon,
    ) ?? { warm: _floorWarmPoints, mesh: _floorWarmPoints };
    warmGroundFloor(floorBatch.warm);
    // Re-floor stale grounded contacts. The motion part owns their positions.
    motion._refloorStaleGroundedContacts(currentIcaos);
    // Sample the RENDERED mesh for those cells (a few probes per
    // cell, budget-capped, viewer-proximate, google-3d regime only), excluding
    // this layer's own icons/models from the probe. The probes are spread
    // over the frames after this poll; what they miss or the gate refuses
    // reaches the trail's cells through the batch's reports, and readings
    // they take are drawn on the next poll.
    motion._sampleMeshFloor(floorBatch.mesh, viewerLat, viewerLon, floorBatch);
    tracking._refloorTrail();

    // Remove aircraft only after MISSING_POLL_LIMIT consecutive absences.
    // adsb.lol routinely drops aircraft for a single poll; immediate removal
    // made icons blink and yanked the camera off actively tracked flights.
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
      const absence = replace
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
          // in _missingPolls, _buildTrackedLabel appends the STALE cue so
          // last-known altitude/speed aren't presented as live.
          tracking._updateTrackedLabelModel(icao24);
        }
        continue;
      }

      // If the tracked flight is truly gone, clear tracking BEFORE deleting its
      // state: teardown reads the maps this loop is about to delete (icon
      // restore, DR cache reset), and we must never leave the camera mid-follow
      // with stale tracking state. The camera is then RELEASED IN PLACE — it
      // stays where the follow left it, fully free, with no overview flyTo.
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

    // Feed the shared registry so the flights layer can classify these contacts
    // as military.
    registerMilitaryIcaos(currentIcaos);

    return { count: flightState._icons.count, ids: currentIcaos };
  };
}
