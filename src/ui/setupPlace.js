/**
 * A Setup place field's suggestions as you type: the same keyless place
 * search the search box uses (Photon; PHOTON_URL set empty turns it off).
 * Provided under PLACE_SUGGESTER, so a test can give its own.
 */
import { createPlaceSuggester } from '../search/placeSuggestions.js';
import { PHOTON_SETTING } from '../search/photonSetting.js';

export const PLACE_SUGGESTER = Symbol('gev-place-suggester');

let shared = null;
/** The app's suggester, made once. */
export function defaultPlaceSuggester() {
  shared ??= createPlaceSuggester(
    PHOTON_SETTING === undefined ? {} : { endpoint: PHOTON_SETTING || null },
  );
  return shared;
}

/** A suggestion as a place field's value. */
export function placeOfSuggestion(found) {
  return { label: found.name, lat: found.latitude, lon: found.longitude };
}
