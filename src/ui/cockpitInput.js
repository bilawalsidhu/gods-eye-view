/** Route Cockpit keys while preserving the active disclosure and form-control owner. */
import { followedOf } from '../data/followed.js';
import { fromDegrees } from '../geo/ellipsoid.js';
import { lookKeyStep } from '../cockpitLook.js';
import { isPointerFree } from '../data/inputOwnership.js';
import { inputFor } from '../input/dispatcher.js';
import { findInput, findQuery } from '../render/rendererOf.js';
import { trackedPositionNow } from './cockpitCamera.js';

/** How far from the followed track a press may land on it, CSS pixels. */
export const SUBJECT_DOUBLE_CLICK_RADIUS_PX = 32;

/**
 * Whether a press landed on the followed track's mark.
 * @param {{x: number, y: number}|null} click Canvas position of the click.
 * @param {{x: number, y: number}|null|undefined} subject Canvas position of
 *   the track, or nothing when it is off screen.
 * @param {number} [radiusPx]
 */
export function doubleClickHitsSubject(
  click,
  subject,
  radiusPx = SUBJECT_DOUBLE_CLICK_RADIUS_PX,
) {
  if (!click || !subject) return false;
  const distance = Math.hypot(click.x - subject.x, click.y - subject.y);
  return Number.isFinite(distance) && distance <= radiusPx;
}

/** Where the track `kind` would ride is drawn now, as a world position. */
function subjectWorldPosition(kind) {
  if (kind === 'aircraft')
    return trackedPositionNow(this.viewer, followedOf(this.viewer));
  if (kind === 'satellite')
    return this.services.satellitesLayer?.getCockpitPosition?.() ?? null;
  // An application's subject has no position before its view is entered:
  // the selected vessel's sprite must not stand in for it.
  if (kind !== 'vessel') return null;
  const info = this.readVesselInfo();
  if (!Number.isFinite(info?.latitude) || !Number.isFinite(info?.longitude))
    return null;
  // The sprite floats on the geoid, not on the ellipsoid (tens of metres
  // apart): project the height it is drawn at.
  const heightM = Number.isFinite(info.markHeightM)
    ? info.markHeightM
    : Number.isFinite(info.seaSurfaceHeightM)
      ? info.seaSurfaceHeightM
      : 0;
  return fromDegrees(info.longitude, info.latitude, heightM);
}

/** The followed track's canvas position now, or null off screen. */
function subjectCanvasPosition() {
  const kind = this.resolveEntryKind();
  const world = kind ? subjectWorldPosition.call(this, kind) : null;
  if (!world) return null;
  return findQuery(this.viewer)?.project(world) ?? null;
}

/** Hold the renderer's own double-click follow off; returns the release. */
const holdStockFollow = (viewer) =>
  findInput(viewer)?.behaviours?.dblclickFollow?.suppress?.() ?? null;

/**
 * How long a press on the followed track keeps the stock follow off, and
 * how soon after a press the next one may end a double-click with it.
 */
const SUBJECT_PRESS_HOLD_MS = 700;

/** How far apart, CSS pixels, two presses of one double-click may land. */
const DOUBLE_CLICK_SLOP_PX = 8;

/**
 * Keep the scene's double-click on the followed track from letting go of
 * it. A double-click never enters first person: it is two clicks, and a
 * second click on the selected track follows it (src/data/clickSelect.js).
 * The renderer's own double-click follow lets go of whatever is followed
 * when the double-click does not land on something it can follow itself:
 * on a followed aircraft's model it would drop the very track. It runs
 * before any subscriber and cannot be refused from one, so a press on the
 * followed track holds it off for that press (`behaviours.dblclickFollow`,
 * a hold a `down` subscriber takes covers its press). A double-click
 * anywhere else is the renderer's, as before. The renderer decides a
 * double-click's stock follow from its second press, as the hold stood
 * when that press went down, so a press that cannot end a double-click on
 * the track (no press on the track came just before it, at about the same
 * spot) gives its hold back at its release: a second press off the track
 * then finds the follow free. In orbit a press on a mapped ground point
 * holds it off the same way, and the double-click it ends in is a focus.
 * `this.holdStockFollow`, when set, takes the hold in place of the
 * renderer's input port (tests).
 * @returns {() => void} Stops listening and lets any hold go.
 */
export function routeSceneDoubleClick() {
  let input;
  try {
    input = inputFor(this.viewer);
  } catch {
    // A viewer with no input to take (headless tools, partial stubs) has no
    // double-click to route.
    return () => {};
  }
  let release = null;
  let timer = null;
  // The last left press (when, where, and whether it was on the track),
  // and whether the held press could end a double-click on the track.
  let last = null;
  let endsDouble = false;
  const drop = () => {
    globalThis.clearTimeout(timer);
    timer = null;
    release?.();
    release = null;
  };
  // Ambient `down`/`up` are the unmodified left button's, while the
  // pointer is free.
  const offDown = input.onPointer('down', ({ position }) => {
    drop();
    const at = Date.now();
    const onSubject =
      !this.destroyed &&
      isPointerFree() &&
      (this.active
        ? Boolean(this.orbitalSiteUnder?.(position))
        : doubleClickHitsSubject(position, subjectCanvasPosition.call(this)));
    endsDouble =
      !!last?.onSubject &&
      at - last.at <= SUBJECT_PRESS_HOLD_MS &&
      Math.hypot(position?.x - last.x, position?.y - last.y) <=
        DOUBLE_CLICK_SLOP_PX;
    last = { at, x: position?.x, y: position?.y, onSubject };
    if (!onSubject) return;
    release = this.holdStockFollow
      ? this.holdStockFollow()
      : holdStockFollow(this.viewer);
    // A press that ends in no double-click gives the follow back by itself.
    timer = globalThis.setTimeout(drop, SUBJECT_PRESS_HOLD_MS);
  });
  const offUp = input.onPointer('up', () => {
    if (!endsDouble) drop();
  });
  const offDouble = input.onPointer('dblclick', ({ position }) => {
    // In orbit, a double-click on a mapped ground point is a focus, never a
    // retarget that would end the view.
    this.onOrbitalDoubleClick?.(position);
    // The hold covers the whole double-click: it is given back once the
    // dispatch is over.
    queueMicrotask(drop);
  });
  return () => {
    offDown();
    offUp();
    offDouble();
    drop();
  };
}

/**
 * Focus inside one of these keeps its arrows (and Home): text entry, sliders,
 * tabs, radio groups, lists and menus all move with them.
 */
const LOOK_KEY_OWNERS = [
  'input',
  'textarea',
  'select',
  '[contenteditable]',
  '[role=combobox]',
  '[role=grid]',
  '[role=menubar]',
  '[role=menuitemcheckbox]',
  '[role=menuitemradio]',
  '[role=scrollbar]',
  '[role=searchbox]',
  '[role=slider]',
  '[role=spinbutton]',
  '[role=textbox]',
  '[role=tree]',
  '[role=treeitem]',
  '[role=tab]',
  '[role=tablist]',
  '[role=radio]',
  '[role=radiogroup]',
  '[role=listbox]',
  '[role=menu]',
  '[role=menuitem]',
  '[role=option]',
].join(', ');

/**
 * Turn the bridge view with the arrow keys (Shift for 45° steps) and bring
 * it back over the bow with Home or 0. Only a bridge looks around, and only
 * while focus is on the scene or a plain HUD button.
 * @returns {boolean} True when the key was taken.
 */
function handleLookKey(event) {
  if (!this.looksAround) return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const step = lookKeyStep(event.key, event.shiftKey);
  const reset = !event.repeat && (event.key === 'Home' || event.key === '0');
  if (!step && !reset) return false;
  if (event.target?.closest?.(LOOK_KEY_OWNERS)) return false;
  if (this.isUtilityDisclosureOpen?.()) return false;
  event.preventDefault();
  if (step) this.turnLook(step);
  else this.lookAhead();
  return true;
}

/** Zoom keys in orbit: `+` (or `=`, unshifted) in and `-` (or `_`) out. */
const ORBITAL_ZOOM_KEYS = Object.freeze({ '+': 1, '=': 1, '-': -1, _: -1 });

/**
 * In an orbital view: tilt off nadir with the arrows (single 5° steps; Shift
 * does not take the bridge's 45° step), return to nadir with Home or 0, and
 * step the zoom with + and −. The bridge's focus guards apply.
 * @returns {boolean} True when the key was taken.
 */
function handleOrbitalKey(event) {
  if (!this.active || this.subjectKind !== 'satellite') return false;
  if (event.metaKey || event.ctrlKey || event.altKey) return false;
  const step = lookKeyStep(event.key);
  const reset = !event.repeat && (event.key === 'Home' || event.key === '0');
  const zoom = event.repeat ? 0 : ORBITAL_ZOOM_KEYS[event.key] || 0;
  if (!step && !reset && !zoom) return false;
  if (event.target?.closest?.(LOOK_KEY_OWNERS)) return false;
  if (this.isUtilityDisclosureOpen?.()) return false;
  event.preventDefault();
  if (step) this.turnOrbitalLook(step);
  else if (reset) this.orbitalNadir();
  else this.stepOrbitalZoom(zoom);
  return true;
}

/**
 * The Cockpit's capture-phase keydown: Escape, on a bridge the look-around
 * keys and in orbit the tilt and zoom keys. C is left to the app-wide CCTV
 * shortcut; entry is by the entry buttons (Contacts, the card) or
 * voice.
 * @param {KeyboardEvent} event
 */
export function onKeyDown(event) {
  if (this.destroyed) return false;
  if (event.isComposing) return;
  // Held arrows turn a bridge view smoothly; every other key acts once.
  if (event.repeat && !lookKeyStep(event.key)) return;
  if (event.key === 'Escape' && this.active) {
    // The credit lightbox owns Escape while its Close control or links hold
    // focus. Its target handler closes the overlay and restores attribution
    // focus; Cockpit must stay active behind it.
    if (event.target?.closest?.('.cesium-credit-lightbox')) return;
    // An open Display or Radio popover takes Escape itself.
    if (this.isUtilityDisclosureOpen?.()) return;
    // So do the Data Layers search field and filter menu.
    if (event.target?.closest?.('.layer-finder__field, .layer-finder__menu'))
      return;
    if (this.context?.contains(event.target) && !this.contextCollapsed) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.setContextCollapsed(true);
      if (
        event.target === this.contextToggle ||
        this.contextToggle?.contains?.(event.target)
      ) {
        this.contextToggle?.blur?.();
      } else {
        this.contextToggle?.focus({ preventScroll: true });
      }
      return;
    }
    if (this.signalStream?.contains(event.target) && !this.signalCollapsed) {
      event.preventDefault();
      event.stopImmediatePropagation();
      this.setSignalCollapsed(true, { user: true });
      if (
        event.target === this.signalToggle ||
        this.signalToggle?.contains?.(event.target)
      ) {
        this.signalToggle?.blur?.();
      } else {
        this.signalToggle?.focus({ preventScroll: true });
      }
      return;
    }
    event.preventDefault();
    event.stopImmediatePropagation();
    this.exit();
    return;
  }
  if (event.target?.closest?.('input, textarea, select, [contenteditable]'))
    return;
  if (handleLookKey.call(this, event)) return;
  handleOrbitalKey.call(this, event);
}
