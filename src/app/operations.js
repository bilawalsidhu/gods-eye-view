import { requireFeatureSource } from '../sources/featureSource.js';
import { createOverpassFeatureSource } from '../sources/overpassFeatures.js';
import { createSurfaceServices } from './surfaceServices.js';
import { createAnnotationResolver } from '../annotations/resolver.js';
import { createOutlineRungs } from '../annotations/outlineRungs.js';
import { searchAndFlyTo } from '../locations.js';

/**
 * Assemble application operations from the caller's request services.
 * Optional `surfaceServices` (`{ createTerrainHeights, createGroundFloor }`)
 * overrides the terrain-cache or ground-floor factory passed to
 * `createSurfaceServices`.
 */
export function createApplicationOperations({
  requests,
  signal,
  eventTarget,
  surfaceServices = null,
}) {
  for (const [name, method] of Object.entries({
    terrain: 'getHeights',
    regional: 'getBrief',
    weather: 'getConditions',
    summary: 'summarize',
  })) {
    if (typeof requests?.[name]?.[method] !== 'function')
      throw new TypeError(`Missing application request service: ${name}`);
  }
  const features = requireFeatureSource(
    requests.features ??
      createOverpassFeatureSource({
        boundarySource: requests.boundaries,
        signal,
      }),
  );
  const surface = createSurfaceServices({
    terrainSource: requests.terrain,
    signal,
    eventTarget,
    ...(surfaceServices?.createTerrainHeights
      ? { createTerrainHeights: surfaceServices.createTerrainHeights }
      : {}),
    ...(surfaceServices?.createGroundFloor
      ? { createGroundFloor: surfaceServices.createGroundFloor }
      : {}),
  });
  // An application whose routes need its own signed requests supplies the
  // outline client (createNominatimOutlineClient with its fetch); otherwise
  // the default client asks with the page's plain fetch.
  if (
    requests.outlines != null &&
    typeof requests.outlines.lookup !== 'function'
  )
    throw new TypeError('The outlines request service needs lookup()');
  const annotationResolver = createAnnotationResolver({
    featureSource: features,
    signal,
    ...(requests.outlines
      ? { outlineRungs: createOutlineRungs({ nominatim: requests.outlines }) }
      : {}),
  });
  return Object.freeze({
    requests,
    surface,
    annotationResolver,
    searchAndFlyTo: (viewer, query, options = {}) =>
      searchAndFlyTo(viewer, query, {
        ...options,
        features,
        ground: surface.groundFloor,
        signal:
          signal && options.signal
            ? AbortSignal.any([signal, options.signal])
            : signal || options.signal,
        recoverNearView: annotationResolver.placesNearViewRecovery,
      }),
  });
}
