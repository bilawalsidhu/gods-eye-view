import { normalizeMilitaryInstallations } from '../data/militaryInstallationData.js';

/** Balad Air Base as OpenStreetMap maps it: an Arabic name, with English and Russian names beside it. */
export const BALAD_TAGS = Object.freeze({
  military: 'airfield',
  name: 'قاعدة بلد الجوية',
  'name:en': 'Balad Air Base',
  'name:ru': 'Авиабаза Балад',
});

/** The site as the layer keeps it, normalized from its Overpass element. */
export function baladSite({ lat = 33.94, lon = 44.36 } = {}) {
  return normalizeMilitaryInstallations({
    elements: [
      { type: 'way', id: 1, center: { lat, lon }, tags: { ...BALAD_TAGS } },
    ],
  }).records[0];
}
