import { createRecentImageryLayer } from '../../layers/recentImagery/index.js';
import { createRecentImageryRenderer } from '../../layers/recentImagery/rendering.js';
import { createSiteCloudLoader } from '../../layers/recentImagery/siteCloud.js';
import { createThumbnailLoader } from '../../layers/recentImagery/thumbnails.js';
import { governorRequestRender } from '../../renderGovernor.js';
import { worldTimeFor } from '../../time/worldClock.js';

const imageryTime = worldTimeFor('recent-imagery');

/** Construct imagery presentation over one explicitly supplied acquisition source. */
export function createApplicationRecentImagery({ source }) {
  const layer = createRecentImageryLayer({
    catalog: { search: (...args) => source.search(...args) },
    tenMetre: Boolean(source.cog),
    renderer: createRecentImageryRenderer({
      requestRender: governorRequestRender,
      tileTemplate: (...args) => source.getTileTemplate(...args),
      cog: source.cog,
      creditFor: (candidate) =>
        source.creditFor?.(candidate) ||
        source.credit ||
        source.label ||
        'Imagery',
    }),
    thumbnails: createThumbnailLoader({
      requestThumbnail: (...args) => source.getThumbnail(...args),
    }),
    ...(source.measureCloud && {
      siteCloud: createSiteCloudLoader({
        measure: (...args) => source.measureCloud(...args),
      }),
    }),
    now: () => new Date(imageryTime()),
  });
  // A kept run's panel fetches day pictures the way the layer does.
  layer.requestThumbnail = (...args) => source.getThumbnail(...args);
  const release = source.acquire?.();
  const destroy = layer.destroy.bind(layer);
  layer.destroy = (...args) => {
    try {
      return destroy(...args);
    } finally {
      release?.();
    }
  };
  return layer;
}
