import { createLocalGeoJsonLayer } from './localGeojsonCore.js';
import { INFRASTRUCTURE_DATA_URLS } from '../sources/infrastructureData.js';

/**
 * Create fresh datacenter and dam layers without starting or loading them.
 * Open Core defaults to neutral pin markers and standard tactical cards while
 * exposing clean presentation hooks (`markerStyle`, `badgeGlyph`, `cardStyle`,
 * `stemConfig`, `stemStyle: 'solid' | 'gossamer'`, `atlasTiers`) for
 * commercial/hosted products to supply custom styling.
 *
 * @param {object} services Caller-owned context, overlay and render operations.
 * @param {object} [presentation] Optional per-layer visual overrides (e.g.
 *   Hosted commercial styling for `datacenters` and `dams`).
 * @returns {object[]} Datacenters then dams, with stable standalone identities.
 */
export function createInfrastructureLayers(services, presentation = {}) {
  const datacentersUrl = INFRASTRUCTURE_DATA_URLS['local-datacenters'];
  const damsUrl = INFRASTRUCTURE_DATA_URLS['local-dams'];
  const dcStyle = presentation?.datacenters || {};
  const damStyle = presentation?.dams || {};
  const datacenters = createLocalGeoJsonLayer(
    {
      id: 'local-datacenters',
      url: datacentersUrl,
      name: 'Datacenters',
      color: dcStyle.color ?? '#00d4ff',
      icon: '▣',
      source: 'Local',
      labels: true,
      labelMax: 700,
      labelGridPx: 138,
      markerStyle: dcStyle.markerStyle ?? 'pin',
      badgeGlyph: dcStyle.badgeGlyph ?? 'datacenter',
      badgeGlyphColor: dcStyle.badgeGlyphColor ?? '#ecd9b4',
      badgeDiscFill: dcStyle.badgeDiscFill ?? '#0a0e12',
      cardStyle: dcStyle.cardStyle ?? 'tactical',
      overlayOptions: dcStyle.overlayOptions ?? null,
      stemConfig: dcStyle.stemConfig ?? null,
      stemStyle: dcStyle.stemStyle ?? 'solid',
      atlasTiers: dcStyle.atlasTiers ?? null,
      globeDotsLimit: dcStyle.globeDotsLimit ?? 0,
      globeDotColor: dcStyle.globeDotColor ?? null,
      globeDotSizePx: dcStyle.globeDotSizePx ?? 3.5,
      globeDotAlpha: dcStyle.globeDotAlpha ?? 0.85,
      globeDotMinHeightM: dcStyle.globeDotMinHeightM ?? 1_500_000,
    },
    services,
  );

  const dams = createLocalGeoJsonLayer(
    {
      id: 'local-dams',
      url: damsUrl,
      name: 'Dams',
      color: damStyle.color ?? '#22b8ff',
      icon: '▰',
      source: 'OpenStreetMap / OpenInfraMap',
      labels: true,
      labelMax: 900,
      labelGridPx: 132,
      markerStyle: damStyle.markerStyle ?? 'pin',
      badgeGlyph: damStyle.badgeGlyph ?? 'dam',
      badgeGlyphColor: damStyle.badgeGlyphColor ?? '#b9d3e8',
      badgeDiscFill: damStyle.badgeDiscFill ?? '#0a0e12',
      cardStyle: damStyle.cardStyle ?? 'tactical',
      overlayOptions: damStyle.overlayOptions ?? null,
      stemConfig: damStyle.stemConfig ?? null,
      stemStyle: damStyle.stemStyle ?? 'solid',
      atlasTiers: damStyle.atlasTiers ?? null,
      globeDotsLimit: damStyle.globeDotsLimit ?? 0,
      globeDotColor: damStyle.globeDotColor ?? null,
      globeDotSizePx: damStyle.globeDotSizePx ?? 3.5,
      globeDotAlpha: damStyle.globeDotAlpha ?? 0.85,
      globeDotMinHeightM: damStyle.globeDotMinHeightM ?? 1_500_000,
    },
    services,
  );

  return [datacenters, dams];
}
