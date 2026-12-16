import { followKeyItem, followedOf, onFollowChanged } from './followed.js';
import { currentSelection, onSelectionChanged } from './clickSelect.js';
import { clickCard, setClickCardPassThrough } from './pickRegistry.js';
import { slidingSelectionAt } from './selectionSlide.js';
import { isTrackingClickGesture } from './trackingClickGesture.js';
import { inputFor } from '../input/dispatcher.js';
import {
  clearOverlaySource,
  setOverlayEntries,
  setOverlaySourceVisible,
} from '../overlays/worldOverlay.js';
import { WORLD_OVERLAY_STYLE } from '../overlays/worldOverlayTokens.js';
import { readEntityRecord } from './entityRecords.js';
import { onLocaleChange, t } from '../i18n/index.js';

/**
 * @module trackedReadout
 * @description Presentation-model bridge for the protected tracked-target
 * entry in the shared world-overlay host. This module owns no canvas,
 * projection, frame listener, layout, fade, or paint path.
 */

export const TRACKED_OVERLAY_SOURCE_ID = 'tracked';
export const TRACKED_OVERLAY_SOURCE_OPTIONS = Object.freeze({
  cohortLimit: 1,
  collisionCapacity: 0,
  moving: true,
  solveIntervalMs: 0,
  hideInCockpit: true,
});
const TRACKED_BILLBOARD_SCALE = Object.freeze({
  near: 1000,
  nearValue: 2,
  far: 8_000_000,
  farValue: 0.5,
});

const DEFAULT_TRACKED_OVERLAY_HOST = Object.freeze({
  setEntries: setOverlayEntries,
  setVisible: setOverlaySourceVisible,
  clearSource: clearOverlaySource,
});

let _viewer = null;
let _trackedEntityChangedRemove = null;
let _selectionChangedRemove = null;
let _selectedContext = null;
let _contextSelectedHandler = null;
let _contextClearedHandler = null;
let _aircraftSelectedHandler = null;
let _activeEntryId = null;
/** Whether the published box is a click target (`withActivation`). */
let _activeInteractive = false;
let _bodyClassObserver = null;
let _overlayHost = DEFAULT_TRACKED_OVERLAY_HOST;
let _localeChangeRemove = null;
let _clickRemove = null;
/**
 * What a click on the tracked box does (`setTrackedReadoutActivation`), or
 * null: the box is then no click target.
 * @type {{canShow: (identity: {layerId: string, id: string}) => boolean,
 *   show: (identity: {layerId: string, id: string}) => boolean}|null}
 */
let _activation = null;

/**
 * Convert the former newline/inline label text into the explicit presentation
 * model used by the host.
 * @param {string} text Raw source-formatted label text.
 * @param {string} accent Source-owned accent color.
 * @returns {{title:string,details:string[],accent:string}}
 */
export function trackedLabelModelFromText(
  text,
  accent = WORLD_OVERLAY_STYLE.accent,
) {
  const raw = String(text || '').trim();
  if (!raw) return { title: '', details: [], accent };
  let lines;
  if (raw.includes('\n')) {
    lines = raw
      .split('\n')
      .map((line) => line.trim())
      .filter(Boolean);
  } else {
    const parts = raw.split(' · ');
    lines =
      parts.length > 1
        ? [parts[0].trim(), parts.slice(1).join(' · ').trim()]
        : [raw];
  }
  return { title: lines[0] || '', details: lines.slice(1), accent };
}

/**
 * Read only the layer-owned display cache. There is deliberately no fallback
 * to `entity.position.getValue()`: doing so in the host's post-render phase
 * would recompute dead reckoning after the follow camera settled and jitter.
 * @param {Object|null} entity Tracked or selected presentation entity.
 * @returns {Object|null}
 */
export function cachedTrackedDisplayPosition(entity) {
  const displayPosition = readEntityRecord(entity)?.displayPosition;
  if (typeof displayPosition !== 'function') return null;
  try {
    return displayPosition() || null;
  } catch {
    return null;
  }
}

/**
 * Anchor for the tracked CARD: the position the target is visually at.
 *
 * A layer that renders its tracked contact as a 3D model publishes
 * the entity record's `visualPosition`, which returns the translation that model is actually rendering
 * with. For a grounded aircraft that differs from the display position by the full
 * ground-snap offset (~100 m at an inland airport), so a card anchored to the display
 * position sits below the aircraft and climbs slowly as the coarse floor cell warms.
 *
 * Falls back to the display position, so layers without a 3D visual (and any layer
 * before its model is ready) are unchanged. This deliberately does NOT repurpose
 * the entity record's `displayPosition`: that accessor carries the follow-camera anti-jitter contract
 * and must keep returning the value the camera settled on.
 * @param {Object|null} entity Tracked or selected presentation entity.
 * @returns {Object|null}
 */
export function cachedTrackedVisualPosition(entity) {
  const visualPosition = readEntityRecord(entity)?.visualPosition;
  if (typeof visualPosition === 'function') {
    try {
      const visual = visualPosition();
      if (visual) return visual;
    } catch {
      /* fall through to the display position */
    }
  }
  return cachedTrackedDisplayPosition(entity);
}

function entryIdFor(entity) {
  const explicit = String(readEntityRecord(entity)?.trackedId || '').trim();
  if (explicit) return explicit;
  const fallback = String(entity?.id || '').trim();
  return fallback ? `entity:${fallback}` : null;
}

/**
 * The card's thing: what the camera follows, else what a click selected
 * (src/data/clickSelect.js: a click selects without following), else a
 * static layer's selection.
 */
function activeEntity() {
  return (
    followedOf(_viewer)?.entity ||
    currentSelection()?.subject?.entity ||
    _selectedContext?.entity ||
    null
  );
}

/**
 * Build the host entry from a layer-owned tracked presentation model.
 * @param {Object|null} entity Tracked or selected presentation entity.
 * @returns {Object|null}
 */
export function createTrackedOverlayEntry(entity) {
  const record = readEntityRecord(entity);
  const model = record?.labelModel;
  const id = entryIdFor(entity);
  if (!id || !model || typeof record.displayPosition !== 'function') {
    return null;
  }
  const title = String(model.title || '').trim();
  if (!title) return null;
  return {
    id,
    position: () => cachedTrackedVisualPosition(entity),
    variant: 'tracked',
    tracked: true,
    protected: true,
    paintLane: 'tracked',
    collisionGroup: 'ambient-card',
    priority: Number.MAX_SAFE_INTEGER,
    title,
    micro: model.micro,
    meta: model.meta,
    status: model.status,
    statusSizer: model.statusSizer,
    emphasis: model.emphasis,
    details: Array.isArray(model.details)
      ? model.details.map((line) => String(line))
      : [],
    accent: model.accent || WORLD_OVERLAY_STYLE.accent,
    cardStyle: model.cardStyle,
    selected: model.selected === true,
    leaderStyle: model.leaderStyle,
    leaderAnimationMs: model.leaderAnimationMs,
    leaderAnimationStartedAt: model.leaderAnimationStartedAt,
    leaderDrawRatio: model.leaderDrawRatio,
    anchorRadiusPx: Number.isFinite(Number(model.anchorRadiusPx))
      ? Math.max(0, Number(model.anchorRadiusPx))
      : 10,
    anchorRadiusScale: Object.prototype.hasOwnProperty.call(
      model,
      'anchorRadiusScale',
    )
      ? model.anchorRadiusScale
      : TRACKED_BILLBOARD_SCALE,
    minAnchorGapPx: 10,
    anchorGapPaddingPx: 10,
    verticalOnly: true,
    viewportMargin: 6,
    edgeFade: 'keyhole',
    horizonCull: true,
    terrainOcclusion: false,
    interactive: false,
  };
}

/**
 * The item the box shows, as the Context card names it: the selection it is
 * the subject of, the static layer's selected record, else what the camera
 * follows (its key is `layer:id`).
 * @param {Object|null} entity
 * @returns {{layerId: string, id: string}|null}
 */
function identityOf(entity) {
  if (!entity) return null;
  const selection = currentSelection();
  if (selection?.id && selection.subject?.entity === entity)
    return { layerId: selection.layerId, id: selection.id };
  if (_selectedContext?.entity === entity && _selectedContext.layerId) {
    const id =
      _selectedContext.id ?? readEntityRecord(entity)?.trackedId ?? null;
    return id === null || id === ''
      ? null
      : { layerId: String(_selectedContext.layerId), id: String(id) };
  }
  const followed = followedOf(_viewer);
  return followed?.entity === entity ? followKeyItem(followed.key) : null;
}

/** Whether Context can show the controls of the item `entity` stands for now. */
function canShowOf(entity) {
  const identity = _activation && identityOf(entity);
  return Boolean(identity && _activation.canShow(identity));
}

/** Show the controls of the item `entity` stands for; false when none. */
function showControlsOf(entity) {
  const identity = _activation && identityOf(entity);
  return Boolean(identity) && _activation.show(identity) !== false;
}

/** A click on the painted box shows its item's controls. */
function onBoxClick(event) {
  if (!isTrackingClickGesture(event.gesture)) return;
  const card = clickCard(event);
  if (
    card?.sourceId === TRACKED_OVERLAY_SOURCE_ID &&
    card.entryId === _activeEntryId
  )
    showControlsOf(activeEntity());
}

/**
 * Whether the box leaves a click to what is under it: where its item's
 * slide began, the click is a second click on the item
 * (src/data/selectionSlide.js), and while Context cannot show its item.
 */
function leavesClick(card, click) {
  // Context can no longer show its item (e.g. a mode that hides it began).
  if (_activeInteractive && !canShowOf(activeEntity())) return true;
  const sliding = slidingSelectionAt(click.position);
  return (
    Boolean(sliding) && card.entryId === `${sliding.layerId}:${sliding.id}`
  );
}

/**
 * Make the box a click target that leads to its item's controls, when the
 * Context panel can show them: an accessible name for the map's action list
 * and the activation it runs.
 */
function withActivation(entry, entity) {
  if (!canShowOf(entity)) return entry;
  entry.interactive = true;
  entry.accessibilityLabel = t('Open card for {name}', {
    name: entry.title,
  });
  entry.activationStatus = t('Opening card for {name}', {
    name: entry.title,
  });
  entry.activate = () => showControlsOf(entity);
  return entry;
}

function publishEntity(entity) {
  const created = createTrackedOverlayEntry(entity);
  const entry = created && withActivation(created, entity);
  if (!entry) {
    clearTrackedSource();
    return;
  }
  _activeEntryId = entry.id;
  _activeInteractive = entry.interactive === true;
  _overlayHost.setEntries(
    TRACKED_OVERLAY_SOURCE_ID,
    [entry],
    TRACKED_OVERLAY_SOURCE_OPTIONS,
  );
  _overlayHost.setVisible(TRACKED_OVERLAY_SOURCE_ID, true);
}

function clearTrackedSource() {
  _activeEntryId = null;
  _activeInteractive = false;
  _overlayHost.clearSource(TRACKED_OVERLAY_SOURCE_ID);
}

function syncActiveEntity() {
  publishEntity(activeEntity());
}

/**
 * A body mode that hides Context (recording, stories, scene playback)
 * starting or ending changes whether the box is a click target and is
 * listed in the map's action list: publish it again when it does.
 */
function onBodyClassChange() {
  if (
    _activeEntryId !== null &&
    canShowOf(activeEntity()) !== _activeInteractive
  )
    syncActiveEntity();
}

/**
 * Republish an entity record's newly assigned `labelModel` when that entity owns the
 * active tracked readout. Layers call this only when presentation text changes;
 * position remains the live frame-cache getter already registered with host.
 * @param {Object} entity Entity whose model changed.
 */
export function refreshTrackedReadout(entity) {
  if (entity && entity === activeEntity()) publishEntity(entity);
}

/** Current tracked host entry id, used to resolve its actual painted rectangle. */
export function getActiveTrackedReadoutId() {
  return _activeEntryId;
}

/**
 * Let a click on the tracked box lead to its item's controls. `show`
 * receives the item (`{layerId, id}`) when the box is clicked or activated
 * from the map's action list; `canShow` says whether Context can show its
 * card now, and without that the box is no click target. Neither may change
 * tracking or the selection. The Context panel connects it; null
 * disconnects.
 * @param {{canShow: Function, show: Function}|null} activation
 * @returns {() => void} Disconnects it.
 */
export function setTrackedReadoutActivation(activation) {
  _activation = activation ?? null;
  if (_viewer) syncActiveEntity();
  return () => setTrackedReadoutActivation(null);
}

/** Static-context layers whose click selection publishes the readout card. */
const READOUT_CONTEXT_LAYERS = new Set(['alpr-cameras', 'local-adsb']);

/**
 * Initialize the model bridge and selection listeners. No render listener is
 * installed; the already-initialized world-overlay host owns the frame lane.
 * @param {Object} viewer Active Cesium viewer.
 */
export function initTrackedReadout(viewer) {
  if (!viewer || _viewer === viewer) return;
  if (_viewer) destroyTrackedReadout();
  _viewer = viewer;
  _overlayHost.setVisible(TRACKED_OVERLAY_SOURCE_ID, true);
  _trackedEntityChangedRemove = onFollowChanged(viewer, (followed) => {
    if (followed) _selectedContext = null;
    syncActiveEntity();
  });
  _selectionChangedRemove = onSelectionChanged((selection) => {
    if (selection?.subject) _selectedContext = null;
    syncActiveEntity();
  });
  _contextSelectedHandler = (event) => {
    const record = event.detail;
    if (READOUT_CONTEXT_LAYERS.has(record?.layerId)) {
      _selectedContext = record;
      publishEntity(record.entity);
      return;
    }
    if (_selectedContext) {
      _selectedContext = null;
      syncActiveEntity();
    }
  };
  _contextClearedHandler = (event) => {
    if (
      !_selectedContext ||
      event.detail?.layerId === _selectedContext.layerId
    ) {
      _selectedContext = null;
      syncActiveEntity();
    }
  };
  _aircraftSelectedHandler = () => {
    _selectedContext = null;
    syncActiveEntity();
  };
  window.addEventListener('gev:entity-selected', _contextSelectedHandler);
  window.addEventListener(
    'gev:entity-selection-cleared',
    _contextClearedHandler,
  );
  window.addEventListener(
    'gev:awareness-subject-selected',
    _aircraftSelectedHandler,
  );
  // The box's accessible name follows the page's language.
  _localeChangeRemove = onLocaleChange(() => syncActiveEntity());
  // Attributes only, on body alone: a class watch, no per-frame cost.
  const body = globalThis.document?.body;
  if (typeof globalThis.MutationObserver === 'function' && body) {
    _bodyClassObserver = new globalThis.MutationObserver(onBodyClassChange);
    _bodyClassObserver.observe(body, {
      attributes: true,
      attributeFilter: ['class'],
    });
  }
  setClickCardPassThrough(TRACKED_OVERLAY_SOURCE_ID, leavesClick);
  // A click on the box shows its item's controls, as its entry in the
  // map's action list does.
  try {
    _clickRemove = inputFor(viewer).onClick(onBoxClick);
  } catch {
    // A viewer with no input to take (headless tools, partial stubs) has
    // no clicks.
  }
  syncActiveEntity();
  // Boot-verification contract: the track regression harness asserts this
  // exact line at init (dropped by the host migration; restored).
  console.log('[TrackedReadout] Initialized');
}

/** Tear down selection listeners and clear the host source. */
export function destroyTrackedReadout() {
  _trackedEntityChangedRemove?.();
  _trackedEntityChangedRemove = null;
  _selectionChangedRemove?.();
  _selectionChangedRemove = null;
  if (_contextSelectedHandler)
    window.removeEventListener('gev:entity-selected', _contextSelectedHandler);
  if (_contextClearedHandler)
    window.removeEventListener(
      'gev:entity-selection-cleared',
      _contextClearedHandler,
    );
  if (_aircraftSelectedHandler)
    window.removeEventListener(
      'gev:awareness-subject-selected',
      _aircraftSelectedHandler,
    );
  _contextSelectedHandler = null;
  _contextClearedHandler = null;
  _aircraftSelectedHandler = null;
  _localeChangeRemove?.();
  _localeChangeRemove = null;
  _bodyClassObserver?.disconnect();
  _bodyClassObserver = null;
  _clickRemove?.();
  _clickRemove = null;
  setClickCardPassThrough(TRACKED_OVERLAY_SOURCE_ID, null);
  _selectedContext = null;
  clearTrackedSource();
  _overlayHost.setVisible(TRACKED_OVERLAY_SOURCE_ID, false);
  _viewer = null;
}

/** Inject a host recorder for focused lifecycle tests; null restores production. */
export function _setTrackedOverlayHostForTest(host = null) {
  _overlayHost = host || DEFAULT_TRACKED_OVERLAY_HOST;
}
