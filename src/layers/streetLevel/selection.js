import {
  CLICK_PICK_WINDOW_PX,
  POSITION_PICK_ID,
  STREET_LEVEL_LAYER_ID,
  STREET_LEVEL_SET_PREFIX,
} from './policy.js';
import { CITY_PICK_PREFIX } from './cityMarkers.js';
import { inputFor } from '../../input/dispatcher.js';
import { toLonLatH } from '../../geo/index.js';

/** One click handler for every provider's lines and cones, and the marker. */
export function createSelection({ state, parts }) {
  const { picking } = state.services;

  /**
   * The provider whose prefix a picked id carries (the registry keeps
   * prefixes apart), `instance: null` for the core's position marker; null
   * when the id is not ours.
   */
  function resolve(id) {
    if (typeof id !== 'string' || !id) return null;
    if (id === POSITION_PICK_ID) return { instance: null, id };
    if (id.startsWith(CITY_PICK_PREFIX))
      return { instance: null, id, city: true };
    for (const entry of state.providers.values())
      if (id.startsWith(entry.def.pickPrefix))
        return { instance: entry.instance, id };
    return null;
  }
  const ownsPick = (id) => resolve(id) !== null;

  /**
   * The pick id a click hit: a line part of ours answers for its sequence
   * (`meta.pick`); anything else by its own id.
   */
  function pickIdOf({ drawHit, id }) {
    if (drawHit?.set.startsWith(STREET_LEVEL_SET_PREFIX))
      return drawHit.meta?.pick ?? drawHit.id;
    return id;
  }

  /** The id carries a provider's prefix: that provider handles the pick. */
  function onClick(event) {
    if (!state.viewer || !state.enabled) return;
    // Another layer's card or label painted on top takes the click, read once
    // per click so every layer agrees: no image, sequence or ground under it
    // opens. Street Level paints no cards of its own.
    if (picking?.isUnderOtherCard?.(event)) return;
    const hit = event.windowHit(CLICK_PICK_WINDOW_PX, CLICK_PICK_WINDOW_PX);
    const windowId = pickIdOf(hit);
    // A coarse tap's touch contact (event.hit) reaches farther than this
    // window: an item of ours there is still ours.
    const contact = event.hit;
    const contactId =
      contact && !contact.surface
        ? pickIdOf({ drawHit: contact.set ? contact : null, id: event.id })
        : null;
    const windowRoute = resolve(windowId);
    const route = windowRoute ?? resolve(contactId);
    // Not ours: the ground handler decides whether it is the map itself, but
    // only when nothing else was touched either. A coarse touch reaches farther
    // than our window: another layer's item under it is that layer's click.
    if (!route) {
      parts.openAtGround?.({
        surface: hit.surface && !(contact && !contact.surface),
        ground: groundOf(event),
      });
      return;
    }
    if (route.city) {
      parts.cityMarkers?.handlePick(route.id);
      return;
    }
    // The position marker is the core's own: nothing to select.
    if (!route.instance) return;
    route.instance.handlePick(route.id, {
      groundPoint: () => groundPointOf(event),
      linePart: (windowRoute ? hit.drawHit : contact)?.meta?.coordinates,
    });
  }

  /** The world position under a click, measured when first asked; null over the sky. */
  const groundOf = (event) => () => event.ground();

  /** Lon/lat of the ground under a click, or null (sky). */
  function groundPointOf(event) {
    const position = event.ground();
    const ground = position && toLonLatH(position);
    return ground ? { lon: ground.lon, lat: ground.lat } : null;
  }

  /**
   * Esc clears the selected sequence, but only once nothing closer to the
   * user wants it: an expanded viewer, an open panel or a text field.
   */
  function onKeyDown(event) {
    if (event.key !== 'Escape' || event.defaultPrevented) return;
    // A text field keeps its Esc, rich-text editors (contenteditable) included.
    const target = event.target;
    if (
      target?.isContentEditable === true ||
      target?.closest?.(
        '.panel-collapsible, [role="dialog"], input, textarea, select',
      )
    )
      return;
    if (!parts.hasSelectedSequence()) return;
    event.preventDefault();
    parts.clearSequences();
  }

  function install(viewer) {
    if (state.clickSubscription) return;
    state.clickSubscription = inputFor(viewer).onClick(onClick);
    document.addEventListener('keydown', onKeyDown);
    picking?.registerPickOwner?.(STREET_LEVEL_LAYER_ID, ownsPick);
  }

  function uninstall() {
    // Nothing to undo for a layer that was never enabled.
    if (!state.clickSubscription) return;
    state.clickSubscription();
    state.clickSubscription = null;
    document.removeEventListener('keydown', onKeyDown);
    picking?.unregisterPickOwner?.(STREET_LEVEL_LAYER_ID);
  }

  return { install, uninstall };
}
