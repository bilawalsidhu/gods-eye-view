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
 * Without a `googleTileset`, `loadPhotoreal()` (the scene's
 * `engine.loadPhotoreal` with its credentials) loads Google 3D when it is
 * first chosen, for a start that left it out (saver mode, `globeSaver.js`).
 */
export function createDefaultMapSources({
  googleTileset = null,
  loadPhotoreal = null,
  cesiumToken = '',
  googleApiKey = '',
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
      : (request) => engineOf().terrain.keyless(request),
  };
  const photorealReason = () => photorealUnavailableReason(hasIon || hasGoogle);
  const onDemand = !googleTileset && typeof loadPhotoreal === 'function';
  /**
   * Google 3D, loaded when it is first chosen. A load that brings no tileset
   * rejects, so the map shown stays and the next choice tries again; one
   * that ends after the map stack was destroyed is released.
   */
  async function createPhotoreal({ signal } = {}) {
    signal?.throwIfAborted();
    const { tileset = null, errors = [] } = (await loadPhotoreal()) ?? {};
    if (tileset && signal?.aborted) engineOf().release(tileset);
    signal?.throwIfAborted();
    if (!tileset) {
      const cause = errors.at(-1);
      if (cause) console.warn('[MapStack] Google 3D Tiles unavailable:', cause);
      throw new Error(photorealReason(), { cause });
    }
    // Hidden until the map stack shows it: a globe port draws it as soon as
    // it loads, which would cover a map chosen meanwhile.
    engineOf().showTileset(tileset, false);
    return tileset;
  }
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
          available: Boolean(googleTileset) || onDemand,
          unavailableReason: photorealReason,
          tileset: googleTileset,
          ...(onDemand ? { createTileset: createPhotoreal } : {}),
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
