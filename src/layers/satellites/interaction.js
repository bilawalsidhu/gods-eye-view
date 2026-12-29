import { cockpitHoldsCamera } from '../../data/inputOwnership.js';
import { inputFor } from '../../input/dispatcher.js';
import { modelHitNorad } from './stationModels.js';
import { onFollowChanged } from '../../data/followed.js';
import {
  followOnSecondClick,
  yieldSelectionToOthers,
} from '../../data/clickSelect.js';
import { WGS84 } from '../../geo/ellipsoid.js';
import { isOnSlidingSelection } from '../../data/selectionSlide.js';
import {
  isTrackingClickGesture,
  isTrackingSelectionGesture,
} from '../../data/trackingClickGesture.js';
import { hypot3 } from '../../geo/vector.js';

// On a surface miss, give tiny dots above low Earth orbit the same reach as a touch pick.
const DOT_PICK_WINDOW_PX = 14;
const LEO_OUTER_RADIUS_M = WGS84.radii.x + 2_000_000;

export function createInteraction({
  state: layerState,
  services,
  parts,
  source,
}) {
  const { resolvePickId, isOwnedByOtherLayer, isUnderOtherCard } =
    services.picking;

  function _onKeyDown(e) {
    // The active cockpit owns Escape.
    if (parts.cockpit._cockpitHeld() || cockpitHoldsCamera()) return;
    if (layerState._enabled && e.key === 'Escape' && layerState._trackedNorad) {
      parts.tracking._cancelPendingTrackingRestore();
      parts.tracking._clearTracking(false, { origin: 'user', globeView: true });
    }
  }

  function _installClickHandler(viewer) {
    if (layerState._clickSubscription) return; // already installed

    // Cross-layer untrack (H2, mirror of flights): if ANOTHER layer (flights,
    // military, …) grabs the follow-camera, drop our tracking so the orbit ring /
    // tracked dot don't orphan — without touching viewer.trackedEntity (the
    // new owner controls it). Guarded so our OWN switch (viewer.trackedEntity
    // briefly undefined mid-_trackSatellite) doesn't self-clear.
    if (!layerState._trackedEntityChangedRemove) {
      const canYield = () =>
        Boolean(layerState._trackedNorad) && !parts.cockpit._cockpitHeld();
      const offFollow = onFollowChanged(viewer, (followed) => {
        if (!layerState._enabled) return;
        if (
          canYield() &&
          layerState._viewer &&
          followed &&
          followed !== layerState._followTarget
        ) {
          parts.tracking._clearTracking(true, {
            origin: followed.selectionOrigin || 'programmatic',
          });
        }
      });
      // Another layer selected something (a click selects without
      // following): let our satellite go, and the camera with it only if it
      // follows our satellite.
      const offSelection = yieldSelectionToOthers(
        'satellites',
        canYield,
        (selection) =>
          parts.tracking._clearTracking(!parts.tracking._trackedIsFollowed(), {
            origin: selection.origin,
          }),
      );
      layerState._trackedEntityChangedRemove = () => {
        offFollow();
        offSelection();
      };
    }

    layerState._clickSubscription = inputFor(viewer).onClick((event) => {
      if (!layerState._enabled) return;
      // A drag never selects or deselects, wherever it ends (a drag round the
      // followed satellite may end over another's dot).
      if (!isTrackingSelectionGesture(event.gesture)) return;
      // The Cockpit camera rides the tracked satellite: a click on the
      // picture below must not untrack it or switch satellites.
      if (parts.cockpit._cockpitHeld() || cockpitHoldsCamera()) return;
      // Another layer's card or label painted on top takes the click: the item
      // under it does not act, and the click is not empty space either.
      if (isUnderOtherCard?.(event)) return;
      const picked = event.topHit;
      // `hit`, as the aircraft layers read it: on a touch screen the dot
      // under the finger's reach, where the exact pick found only the map.
      const exact = event.hit;
      const nearby =
        !exact && !picked && layerState._catalog.size
          ? event.windowHit(DOT_PICK_WINDOW_PX, DOT_PICK_WINDOW_PX).drawHit
          : null;
      const hit = exact ?? nearby;

      // A second click on the selected satellite (its tracked dot, or its
      // station's model) follows it, as the card's Follow does; a click on
      // the followed satellite keeps the follow (src/data/clickSelect.js).
      const followSelected = () => {
        followOnSecondClick('satellites', layerState._trackedNorad, {
          at: event.position,
          isFollowed: parts.tracking._trackedIsFollowed,
          follow: () => {
            parts.tracking._cancelPendingTrackingRestore();
            return parts.tracking._followTracked();
          },
        });
      };
      if (parts.rendering._hitIsTracked(hit)) return followSelected();

      // The dot can still be in the pick buffer when its selected sprite or station takes over.
      const noradId =
        parts.viewSprites?._hitSpriteId?.(hit) ??
        parts.rendering._hitPointId(hit) ??
        modelHitNorad(parts, hit);
      if (noradId !== null && layerState._catalog.has(noradId)) {
        if (noradId === layerState._trackedNorad) return followSelected();
        const pos = nearby && parts.rendering._pointPosition(noradId);
        if (
          !nearby ||
          (pos && hypot3(pos.x, pos.y, pos.z) > LEO_OUTER_RADIUS_M)
        ) {
          parts.tracking._cancelPendingTrackingRestore();
          parts.tracking._trackSatellite(noradId, {
            origin: 'user',
            follow: false,
          });
          return;
        }
      }

      // A pick that belongs to a sibling layer (plane, vessel, station, CCTV
      // camera…) is not "empty space" — leave OUR tracking (and crucially
      // viewer.trackedEntity, which that sibling may have JUST set) alone.
      if (picked) {
        const pickedId = resolvePickId(picked);
        if (pickedId && isOwnedByOtherLayer('satellites', pickedId)) return;
      }

      // Clicked empty space — deselect, back to the globe view when the
      // camera was following it, only for a clean, short click. Where its
      // slide began, a second click on it.
      if (layerState._trackedNorad) {
        if (
          isOnSlidingSelection(
            'satellites',
            layerState._trackedNorad,
            event.position,
          )
        )
          return followSelected();
        if (!isTrackingClickGesture(event.gesture)) return;
        parts.tracking._cancelPendingTrackingRestore();
        parts.tracking._clearTracking(false, {
          origin: 'user',
          globeView: true,
        });
      }
    });

    document.addEventListener('keydown', _onKeyDown);
  }
  return { _onKeyDown, _installClickHandler };
}
