import { isTrackingClickGesture } from '../../data/trackingClickGesture.js';
import { cockpitHoldsCamera } from '../../data/inputOwnership.js';
import {
  SELECTED_CARD_REFRESH_MS,
  TRANSIT_SELECTED_OVERLAY_SOURCE_ID,
  TRANSIT_SELECTED_OVERLAY_SOURCE_OPTIONS,
  buildTransitSelectionCopy,
  createTransitSelectedOverlayEntry,
} from './policy.js';
import { getRegisteredTransitFeed } from '../../data/transitFeeds.js';
import { inputFor } from '../../input/dispatcher.js';
import { isUnderOtherCard } from '../../data/pickRegistry.js';
import {
  centerOnClick,
  claimSelection,
  followOnSecondClick,
  releaseSelection,
  yieldSelectionToOthers,
} from '../../data/clickSelect.js';
import { createVehicleFollow } from '../../data/followed.js';
import { FOLLOW_MIN_RANGE_M } from '../../data/trackedCamera.js';
import { VEHICLE_FOLLOW_RANGE_M } from '../../data/transitPolicy.js';
import { t } from '../../i18n/index.js';

/**
 * Click-to-select one vehicle and a card that follows it. A click selects
 * and centres the vehicle once (src/data/clickSelect.js); following it is
 * asked for explicitly, as for a vessel: a second click on it, its card's
 * Follow or `trackById`. The camera then follows it where it is drawn, its
 * trail shown, until it is deselected or leaves its feed.
 * @param {object} context
 * @returns {object}
 */
export function createSelection({ state, services, parts }) {
  const { governorRequestRender } = services.render;
  /** Off for the one-selection rule's listener, while clicks are heard. */
  let offSelectionYield = null;
  let offActivityClick;
  /** The viewer clicks are heard on, while they are. */
  let boundViewer = null;

  /** The follow camera on the selected vehicle, at its marker. */
  const tracking = createVehicleFollow({
    layerId: 'transit',
    viewerOf: () => state._viewer || boundViewer,
    // Where the marker is drawn, as its model is, moved every frame along
    // the vehicle's playback.
    positionOf: (key) => state._vehicles.get(key)?.marker?.position ?? null,
    nameOf: (key) => {
      const record = state._vehicles.get(key)?.record;
      return String(record?.label || record?.id || key);
    },
    rangeM: VEHICLE_FOLLOW_RANGE_M,
    minRange: FOLLOW_MIN_RANGE_M,
  });

  /**
   * The card's anchor: the selected marker's CURRENT position, read by the
   * overlay host on every paint. A getter, not a clone — the host accepts one
   * (the tracked-aircraft readout uses the same), so the anchor moves with the
   * sprite at frame rate, through poll arrivals, settling, a late floor and a
   * reset alike, with no per-frame work here. Null when there is nothing to
   * anchor to: a hidden or removed marker draws no card, unless the vehicle's
   * 3D model is drawing it in the marker's place.
   * @param {object} entry
   * @returns {() => {x: number, y: number, z: number}|null} ECEF
   */
  function anchorFor(entry) {
    return () => {
      const marker = entry.marker;
      const drawn = marker?.show !== false || entry.modelOwnsVisual === true;
      const p = drawn ? marker?.position : null;
      return p &&
        Number.isFinite(p.x) &&
        Number.isFinite(p.y) &&
        Number.isFinite(p.z)
        ? p
        : null;
    };
  }

  function refreshSelectedCard(force) {
    const entry = state._selectedKey
      ? state._vehicles.get(state._selectedKey)
      : null;
    if (!entry) return;
    // A vehicle a first-person view rides shows no card.
    if (entry.key === state._cockpitSubjectKey) {
      state._selectedCardText = null;
      state._overlayHost.clearSource(TRANSIT_SELECTED_OVERLAY_SOURCE_ID);
      return;
    }
    const now = Date.now();
    if (!force && now - state._selectedCardAt < SELECTED_CARD_REFRESH_MS)
      return;
    state._selectedCardAt = now;
    const feed =
      state._activeFeeds.get(entry.feedId) ||
      getRegisteredTransitFeed(entry.feedId);
    if (!feed) return;
    const copy = buildTransitSelectionCopy(
      feed,
      entry.record,
      entry.mode,
      now,
      entry.fetchedAt,
      entry,
      t,
    );
    // The TEXT is what the throttle is for, and it is republished only when
    // it has changed: the anchor is live through its getter, so re-sending
    // an identical card would only make the host re-solve its layout.
    const text = `${entry.key}\u0000${copy.title}\u0000${copy.details.join('\u0000')}`;
    if (!force && text === state._selectedCardText) return;
    const card = createTransitSelectedOverlayEntry(
      entry.key,
      anchorFor(entry),
      copy,
      entry.mode,
    );
    if (card) {
      state._selectedCardText = text;
      state._overlayHost.setEntries(
        TRANSIT_SELECTED_OVERLAY_SOURCE_ID,
        [card],
        TRANSIT_SELECTED_OVERLAY_SOURCE_OPTIONS,
      );
      state._cardPublications = (state._cardPublications || 0) + 1;
    }
  }

  /**
   * @param {{keepFollow?: boolean}} [options] `keepFollow`: the vehicle is
   *   selected again at once, and a follow of it goes on.
   */
  function clearSelection({ keepFollow = false } = {}) {
    const entry = state._selectedKey
      ? state._vehicles.get(state._selectedKey)
      : null;
    // The vehicle let go is no longer followed.
    if (!keepFollow) tracking.release();
    parts.trails.clear();
    if (state._selectedKey) releaseSelection('transit', state._selectedKey);
    state._selectedKey = null;
    state._selectedAtMs = null;
    state._selectedCardText = null;
    state._detectRevision += 1;
    // Cleared first: the styling path reads the selection from state.
    if (entry) parts.rendering.paintSelected(entry);
    state._overlayHost.clearSource(TRANSIT_SELECTED_OVERLAY_SOURCE_ID);
  }

  /**
   * Select a vehicle. `byUser` marks a selection the user made (a click, or
   * focusVehicle), even of the selected vehicle again: its time is the
   * snapshot's `selectedAtMs` (cockpitSubject.js). A first-person view's hold
   * selects without it.
   */
  function selectVehicle(key, { byUser = false } = {}) {
    // Selected again (a pick, a hold): a follow of it goes on.
    clearSelection({
      keepFollow: key === state._selectedKey && tracking.isFollowed(),
    });
    const entry = state._vehicles.get(key);
    if (!entry?.marker) {
      tracking.release();
      return;
    }
    state._selectedKey = key;
    // The one selection: any other layer's selected thing lets go.
    claimSelection('transit', key);
    if (byUser) state._selectedAtMs = Date.now();
    state._detectRevision += 1;
    parts.rendering.paintSelected(entry);
    parts.trails.select(entry);
    refreshSelectedCard(true);
    governorRequestRender('transit-select');
  }

  /** Whether the camera follows the selected vehicle now. */
  function isSelectedFollowed() {
    return Boolean(state._selectedKey) && tracking.isFollowed();
  }

  /**
   * Have the camera follow the selected vehicle where it is drawn (an
   * explicit follow: its card's Follow, a second click, `trackById`).
   * @returns {boolean} Whether the camera follows it.
   */
  function followSelected() {
    if (!state._selectedKey || state._cockpitSubjectKey) return false;
    return tracking.follow(state._selectedKey);
  }

  /**
   * Select the vehicle a card names and follow it (its card's Follow); the
   * one already followed stays followed.
   * @returns {boolean} Whether the camera follows it.
   */
  function trackVehicle(id) {
    if (!state._enabled || state._cockpitSubjectKey) return false;
    const key = vehicleKeyFor(id);
    if (!key || !state._vehicles.get(key)?.marker) return false;
    if (key !== state._selectedKey) selectVehicle(key, { byUser: true });
    return followSelected();
  }

  function onKeyDown(event) {
    // While a first-person view rides the vehicle, Escape is the view's.
    if (state._cockpitSubjectKey) return;
    if (event.key === 'Escape' && state._selectedKey) clearSelection();
  }

  function watchActivityClick(viewer) {
    return inputFor(viewer).onOverlayClick(
      (event) =>
        !state._cockpitSubjectKey &&
        !cockpitHoldsCamera() &&
        isTrackingClickGesture(event.gesture) &&
        !isUnderOtherCard(event) &&
        parts.activity.click(event.screenPosition),
    );
  }

  function installClickHandler(viewer) {
    if (state._clickSubscription) return;
    // The dispatcher maps a sensor-style click back into the pick buffer
    // (src/input/sensorPick.js) and skips it while a tool holds the pointer.
    const input = inputFor(viewer);
    if (parts.activity) offActivityClick = watchActivityClick(viewer);
    state._clickSubscription = input.onClick((event) => {
      if (event.overlay) return;
      // A held vehicle keeps the selection until its view lets it go.
      if (state._cockpitSubjectKey || cockpitHoldsCamera()) return;
      const position = event.position;
      // A marker is an item of one of this layer's two sets, by its key.
      const hit = event.drawHit;
      const set = parts.rendering.setNameOf(hit?.set);
      const key = set && state._vehicles.has(hit.id) ? hit.id : null;
      state._lastPickForTest = {
        id: key,
        set: hit?.set ?? null,
        x: position.x,
        y: position.y,
        collection:
          set === 'moving' ? 'animated' : set === 'still' ? 'stationary' : null,
      };
      // Another layer's card or label painted on top takes the click: the item
      // under it does not act, and the click is not empty space either.
      if (isUnderOtherCard(event)) return;
      // A covered feed's marker: fly down over it.
      if (state._coverage?.click(hit)) return;
      if (key && key === state._selectedKey) {
        // A click on the selected vehicle follows it, as the card's Follow
        // does; one on the followed vehicle keeps the follow
        // (src/data/clickSelect.js). Picked again by the user
        // (cockpitSubject.js).
        state._selectedAtMs = Date.now();
        followOnSecondClick('transit', key, {
          isFollowed: isSelectedFollowed,
          follow: followSelected,
        });
        return;
      }
      if (key) {
        selectVehicle(key, { byUser: true });
        const entry = state._vehicles.get(key);
        // Its marker is where the vehicle is drawn; a bus or a tram barely
        // moves in the second the camera takes.
        centerOnClick(viewer, () => anchorFor(entry)(), { clockId: 'transit' });
        return;
      }
      if (state._selectedKey) clearSelection();
    });
    boundViewer = viewer;
    document.addEventListener('keydown', onKeyDown);
    // Another layer selected something: let our vehicle go, unless a
    // first-person view holds it.
    offSelectionYield ??= yieldSelectionToOthers(
      'transit',
      () => Boolean(state._selectedKey) && !state._cockpitSubjectKey,
      () => clearSelection(),
    );
  }

  function removeClickHandler() {
    boundViewer = null;
    offSelectionYield?.();
    offSelectionYield = null;
    offActivityClick?.();
    offActivityClick = null;
    state._clickSubscription?.();
    state._clickSubscription = null;
    document.removeEventListener('keydown', onKeyDown);
  }

  /**
   * The key of the vehicle a card names: its key, or its label or feed id
   * when exactly one vehicle has it (a route's buses can share a label).
   * @param {string|number} id
   * @returns {string|null}
   */
  function vehicleKeyFor(id) {
    if (id === null || id === undefined) return null;
    const name = String(id);
    if (state._vehicles.has(name)) return name;
    let found = null;
    for (const entry of state._vehicles.values()) {
      const record = entry.record || {};
      if (record.label !== name && String(record.id ?? '') !== name) continue;
      if (found !== null) return null;
      found = entry.key;
    }
    return found;
  }

  /**
   * Select the vehicle a card names, as a click on it does; `center: false`
   * leaves the camera to the caller (a pick from a list frames it).
   * @returns {boolean} Whether it was selected.
   */
  function pickVehicle(id, { center = true } = {}) {
    const key = vehicleKeyFor(id);
    const entry = key ? state._vehicles.get(key) : null;
    if (!entry?.marker) return false;
    selectVehicle(key, { byUser: true });
    if (center && state._viewer)
      centerOnClick(state._viewer, () => anchorFor(entry)(), {
        clockId: 'transit',
      });
    governorRequestRender('transit-selection');
    return true;
  }

  return {
    refreshSelectedCard,
    clearSelection,
    selectVehicle,
    vehicleKeyFor,
    pickVehicle,
    followSelected,
    isSelectedFollowed,
    trackVehicle,
    onKeyDown,
    watchActivityClick,
    installClickHandler,
    removeClickHandler,
  };
}
