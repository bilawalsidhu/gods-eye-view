import { bindRenderer } from '../render/rendererOf.js';
import { indexCities } from '../data/wikidataCities.js';
import { createCityMarkers } from '../layers/streetLevel/cityMarkers.js';

/** Paris and Lyon as city-pack rows: [name, lat, lon, population, country, wikidata]. */
export const CITY_ROWS = [
  ['Paris', 48.8566, 2.3522, 2_100_000, 'FR', 'Q90'],
  ['Lyon', 45.764, 4.8357, 520_000, 'FR', 'Q456'],
];

/**
 * City markers over a stand-in globe. `providers` are Street Level entries
 * ({on, def, instance}); the camera is `scene.camera.height` m up. Camera
 * flights are kept in `flights` (targets) and `flightOptions`.
 */
export function cityMarkerScene(
  t,
  {
    providers = [],
    own = null,
    rows = CITY_ROWS,
    height = 9_000_000,
    loadCityPack,
    linesHidden,
    groundHeight,
    flyTo,
    attach = true,
  } = {},
) {
  const camera = { height };
  const flights = [];
  const flightOptions = [];
  const sets = [];
  const makeSet = () => {
    const set = {
      show: false,
      items: null,
      set(items) {
        this.items = items;
      },
      dispose() {},
    };
    sets.push(set);
    return set;
  };
  const viewer = {};
  const unbind = bindRenderer(viewer, {
    camera: {
      pose: () => ({ height: camera.height }),
      on: () => () => {},
      flyTo: (target, options) => {
        flights.push(target);
        flightOptions.push(options);
      },
    },
    draw: { points: makeSet, icons: makeSet },
  });
  const cells = indexCities(rows);
  const state = {
    enabled: true,
    viewer: null,
    services: {},
    providers: new Map(
      providers.map((entry, i) => [entry.def?.id ?? String(i), entry]),
    ),
  };
  const markers = createCityMarkers({
    state,
    own,
    linesHidden,
    groundHeight,
    flyTo,
    loadCityPack: loadCityPack ?? (async () => ({ rows, cells })),
  });
  state.viewer = viewer;
  if (attach) markers.attach(viewer);
  t.after(() => {
    markers.destroy();
    unbind();
  });
  return {
    markers,
    state,
    viewer,
    camera,
    flights,
    flightOptions,
    sets,
    cells,
    points: () => sets.at(-1) ?? null,
    names: () => (markers.cities() ?? []).map((city) => city.name),
  };
}
