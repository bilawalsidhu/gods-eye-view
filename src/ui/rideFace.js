import { msg, t } from '../i18n/index.js';
import { cardNonVesselKind } from '../data/vesselFacts.js';

// The face of a card's lead entry button: the view it enters. An aircraft's
// cockpit, a satellite's orbital view and a vessel's bridge are built in; a
// Cockpit subject provider's item (cockpitSubjectProviders.js) shows the
// provider's own `entryFace` while entry would ride that very item; anything
// else that can be entered (a train, a bus) shows the cab view. A
// search-and-rescue aircraft on the vessels layer has a cockpit, not a
// bridge. The built-in faces are worded here, in the page's language; a
// provider's face already is.
const RIDE_FACES = {
  flights: { icon: 'flight', label: msg('Enter Cockpit') },
  military: { icon: 'flight', label: msg('Enter Cockpit') },
  satellites: { icon: 'satellite_alt', label: msg('Orbital view') },
  'ais-live-vessels': { icon: 'directions_boat', label: msg('Bridge view') },
};
const CAB_VIEW = { icon: 'train', label: msg('Cab view') };

/**
 * @param {?{layerId?: string, identity?: {id?: *}}} card The open card.
 * @param {?object} presence The Cockpit's published presence (its entry
 *   fields: entryAvailable, entryLayerId, entryId, entryFace).
 * @returns {{icon: string, label: string}}
 */
export function rideFaceFor(card, presence) {
  const builtIn =
    card?.layerId === 'ais-live-vessels' &&
    cardNonVesselKind(card) === 'aircraft'
      ? RIDE_FACES.flights
      : RIDE_FACES[card?.layerId];
  const face = presence?.entryAvailable ? presence.entryFace : null;
  const sameItem =
    !builtIn &&
    face &&
    presence.entryLayerId === card?.layerId &&
    presence.entryId != null &&
    card?.identity?.id != null &&
    String(presence.entryId) === String(card.identity.id);
  if (sameItem) return face;
  const { icon, label } = builtIn ?? CAB_VIEW;
  return { icon, label: t(label) };
}
