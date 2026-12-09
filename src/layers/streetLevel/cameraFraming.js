import { plausibleSurfaceHeight, sampledSurfaceHeight } from './view.js';
import { fromDegrees, toRadians } from '../../geo/index.js';
import { cameraOf, findQuery } from '../../render/rendererOf.js';

/** Fly the globe camera once to frame a photo after it opens. */
export function createCameraFraming({ state }) {
  /**
   * The application's camera authority: `reassert(begin())` succeeds only if
   * nothing newer took the camera. Without it, framing flies directly.
   */
  let navigation = null;
  /** Our framing flight while it is current; Cesium calls `cancel` when another flight starts. */
  let flight = null;

  function attachNavigation(next) {
    navigation = next || null;
  }

  /** Ask for the camera as a photo starts opening: a ticket for `frame`, null when refused (cockpit). */
  function begin({ keepSelection = false } = {}) {
    if (!navigation?.begin || !navigation.reassert) return { generation: null };
    const generation = navigation.begin('photo', {
      cancelPendingSelection: !keepSelection,
    });
    return generation === false ? null : { generation };
  }

  /**
   * Ground under a photo. `sampleHeight` can return kilometres below the
   * ellipsoid before tiles load, so only a plausible height counts.
   */
  function groundHeightAt(lon, lat, fallback) {
    const viewer = state.viewer;
    const point = { lon, lat };
    let height = sampledSurfaceHeight(viewer, point);
    if (height === null && viewer)
      height =
        findQuery(viewer)?.sampleHeightNow(point, { against: 'terrain' }) ??
        null;
    if (!plausibleSurfaceHeight(height)) height = fallback;
    return plausibleSurfaceHeight(height) ? height : 0;
  }

  /**
   * Frame the open photo from a short distance behind it, unless another
   * action took the camera since `ticket` (from `begin`) was issued.
   */
  function frame(ticket) {
    const { position, bearing, altitude } = state.street;
    if (!ticket || !position || !state.viewer) return;
    // Detached (shell teardown) since the ticket was issued: nothing to frame for.
    if (ticket.generation !== null && !navigation?.reassert(ticket.generation))
      return;
    const ground = groundHeightAt(position.lon, position.lat, altitude);
    // Owned before the call: starting it cancels the previous flight (ours
    // included), and a zero-length one completes inside the call.
    const current = {};
    flight = current;
    const release = () => {
      if (flight === current) flight = null;
    };
    const started = cameraOf(state.viewer).flyToBounds(
      {
        center: fromDegrees(position.lon, position.lat, ground + 2),
        radius: 4,
      },
      {
        offset: {
          heading: toRadians(bearing || 0),
          pitch: toRadians(-32),
          range: 140,
        },
        durationS: 1.6,
        onComplete: release,
        onCancel: release,
      },
    );
    if (flight === current) current.handle = started;
  }

  /** Stop our framing flight if it is still in the air; another feature's flight is left alone. */
  function cancel() {
    if (!flight) return;
    const { handle } = flight;
    flight = null;
    handle?.cancel();
  }

  /** Release the current camera follow before flying if the shell accepts the action; whether it flew. */
  function runFlight(fly) {
    if (navigation?.begin && navigation.reassert) {
      const generation = navigation.begin('street level');
      if (generation === false || !navigation.reassert(generation))
        return false;
    }
    fly();
    return true;
  }

  return { attachNavigation, begin, frame, cancel, runFlight };
}
