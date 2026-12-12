import { MAP_STACKS } from './catalog.js';
import { photorealUnavailableReason } from './availability.js';
import { keySetupRequirementEnvVars } from '../keySetupCore.mjs';
import { t } from '../i18n/index.js';
import { mapEngine } from './engine.js';

/**
 * Select sources and setup guidance without putting provider branches in the
 * controller. Each source builds its imagery and terrain through the
 * `engine` given (the scene's map engine, `engine.js`), else the one the
 * adapter provided for viewers with no renderer, when it is first shown.
 *
 * `basemapUrl` (GEV_BASEMAP_URL, validated by the build) replaces Esri World
 * Imagery in its slot, and `terrainUrl` (GEV_TERRAIN_URL) the keyless terrain:
 * a quantized-mesh URL, or null for the flat ellipsoid. Neither falls back to
 * a public host.
 */
export function createDefaultMapSources({
  googleTileset = null,
  cesiumToken = '',
  googleApiKey = '',
  basemapUrl,
  basemapAttribution = '',
  terrainUrl,
  engine = null,
} = {}) {
  const engineOf = () => engine ?? mapEngine();
  const ionToken = String(cesiumToken || '').trim();
  const hasIon = Boolean(ionToken);
  const hasGoogle = Boolean(String(googleApiKey || '').trim());
  const terrain = {
    id: hasIon ? 'world' : 'keyless',
    create: hasIon
      ? (request) => engineOf().terrain.world(ionToken, request)
      : (request) =>
          engineOf().terrain.keyless({ ...request, url: terrainUrl }),
  };
  return {
    defaultId: googleTileset ? 'photoreal' : 'esri-imagery',
    unknownId: 'photoreal',
    recoveryId: googleTileset ? 'photoreal' : null,
    state: { hasCesiumIonToken: hasIon },
    sources: MAP_STACKS.map((descriptor) => {
      const common = {
        descriptor,
        available: !descriptor.requiresIon || hasIon,
        // Read when shown, so it follows the locale.
        unavailableReason: descriptor.requiresIon
          ? () =>
              t('Needs {envVars} — add it in Provider Settings', {
                envVars: keySetupRequirementEnvVars('cesium-ion'),
              })
          : null,
      };
      if (descriptor.kind === 'photoreal')
        return {
          ...common,
          available: Boolean(googleTileset),
          unavailableReason: () =>
            photorealUnavailableReason(hasIon || hasGoogle),
          tileset: googleTileset,
        };
      if (descriptor.id === 'esri-imagery' && basemapUrl)
        // The operator's basemap takes Esri's place, with no OSM fallback:
        // that would reach the public host the operator chose to avoid.
        return {
          ...common,
          descriptor: {
            ...descriptor,
            label: 'Basemap', // i18n-ignore: map source name, as the others
            shortLabel: 'MAP',
          },
          imagery: () =>
            engineOf().imagery.template(basemapUrl, basemapAttribution),
          terrain,
        };
      const imagery =
        descriptor.kind === 'ion'
          ? () => engineOf().imagery.ion(descriptor.style, ionToken)
          : descriptor.id === 'osm'
            ? () => engineOf().imagery.osm()
            : () => engineOf().imagery.esri();
      return {
        ...common,
        imagery,
        terrain,
        ...(descriptor.id === 'esri-imagery'
          ? {
              // Esri is credited by its imagery layer, "Powered by Esri —
              // Source: …", in Data attribution while it is shown.
              constructionFallback: {
                id: 'osm',
                message: 'Esri Satellite is unavailable; using OSM',
              },
              tileFailureFallback: {
                id: 'osm',
                threshold: 2,
                message: 'Esri Satellite tile requests failed; using OSM',
              },
            }
          : {}),
      };
    }),
  };
}
