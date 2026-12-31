import { KNOT_MPS } from '../../data/units.js';
import { isStationaryMarkKind, nonVesselKind } from '../../data/vesselTypes.js';

const finiteOrNaN = (value) =>
  typeof value === 'number' && Number.isFinite(value) ? value : NaN;

/**
 * A vessel record's fix as a host-supplied placement takes it: its own time
 * (when it was received, if the row gives none), position, speed in m/s
 * (rows give knots), course and heading.
 */
function placementFix(record) {
  const epoch = record.lastPositionEpoch;
  return {
    timeMs: Number.isFinite(epoch) ? epoch * 1000 : record.receivedAtMs,
    lat: record.lat,
    lon: record.lon,
    altitudeM: NaN,
    speedMps: Number.isFinite(record.speed) ? record.speed * KNOT_MPS : NaN,
    courseDeg: finiteOrNaN(record.course),
    headingDeg: finiteOrNaN(record.heading),
  };
}

/**
 * Connect portable vessel reconciliation to scene and selection operations.
 * `placement`, a host-supplied placement, is told each live fix.
 */
export function createVesselSnapshotRenderer({
  state,
  placement,
  rendering,
  tracking,
  selection,
  cards,
  photos,
  followsClock,
  keepMissingMs = () => undefined,
}) {
  /**
   * `replace`: the rows are the world at another time (see VesselRecords).
   * `handover`: the first live rows after the clock came back to live (see
   * VesselRecords); they are live fixes.
   */
  function reconcileVessels(
    viewer,
    rows,
    { complete = true, replace = false, handover = false } = {},
  ) {
    rendering.ensureCollections(viewer);
    // A poll: each ground cell may be asked for once more.
    rendering.newGroundPoll?.();
    const occluder = rendering.makeOccluder();
    const follow = followsClock();
    // Live fixes only: following the clock, the layer places every vessel.
    const observe =
      placement && !follow && !replace
        ? (record) => {
            if (record.id) placement.observe(record.id, placementFix(record));
          }
        : () => {};
    state.records.reconcile(
      rows,
      {
        complete,
        selectedRecord: state.selectedRecord,
        cap: rendering.renderRowLimit(),
        ...(replace && { replace }),
        ...(handover && { handover }),
        ...(follow && {
          follow,
          keepMissingMs: keepMissingMs(),
        }),
      },
      {
        add(record) {
          observe(record);
          rendering.prepareRecordVisual(record);
          rendering.addRecordPrimitives(record, occluder);
        },
        updated(record) {
          observe(record);
          const selected = record === state.selectedRecord;
          rendering.prepareRecordVisual(record);
          rendering.syncRecordIcon(record);
          if (record.id === state.trailId)
            tracking.appendSelectedVesselTrailFix(record);
          if (selected) {
            // Found to be what never moves (a station, an aid, a platform):
            // nothing to follow, so the camera lets it go; it stays selected.
            if (isStationaryMarkKind(nonVesselKind(record)))
              selection.releaseCameraOwnership();
            photos?.requestVesselPhoto(record);
            cards.updateSelectedVesselHud(record);
            selection.registerSelectedContext(record);
          }
        },
        remove(record, evicted) {
          if (evicted) selection.clearVesselInspection({ evicted: true });
          rendering.removeRecordPrimitives(record);
        },
        removed(id) {
          placement?.forget(id);
          if (state.trailId === id) tracking.clearSelectedVesselTrail();
        },
        staleSelected(record) {
          cards.updateSelectedVesselHud(record);
        },
      },
    );
    // The selected vessel at the new time: its trail is drawn to it.
    if (replace && state.selectedRecord && state.trailId)
      tracking.retimeSelectedVesselTrail(state.selectedRecord);
    // Once a poll: the drawn tiles are asked for the stations' ground.
    rendering.sampleStationGround?.();
    state.lastVisibilityUpdate = 0;
    rendering.updateVisibility(true);
  }
  return { reconcileVessels };
}
