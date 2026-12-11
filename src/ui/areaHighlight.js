/**
 * The open imported area on the map (Context ▸ Areas): its fill and a thick
 * outline in the selection colour, through the renderer's draw port, in
 * sets of its own. One area at a time; `show(null)` clears it. A file's own
 * thin drawing stays beneath. Drawn shapes keep their own selection look
 * (the annotation engine's).
 */
import { fromDegrees } from '../geo/ellipsoid.js';
import { hexColor } from '../render/color.js';
import { drawOf, findFrame } from '../render/rendererOf.js';

const STROKE = hexColor('#00d4ff');
const FILL = hexColor('#00d4ff', 0.22);
const WIDTH_PX = 3;
const IDS = { shapes: 'areas:selected:shapes', lines: 'areas:selected:lines' };

/** A geometry's polygons and its lines (each polygon ring is a line too). */
function partsOf(geometry) {
  const polygons = [];
  const lines = [];
  const visit = (g) => {
    switch (g?.type) {
      case 'Polygon':
        polygons.push(g.coordinates);
        return;
      case 'MultiPolygon':
        polygons.push(...g.coordinates);
        return;
      case 'LineString':
        lines.push(g.coordinates);
        return;
      case 'MultiLineString':
        lines.push(...g.coordinates);
        return;
      case 'GeometryCollection':
        for (const part of g.geometries) visit(part);
        return;
      default:
    }
  };
  visit(geometry);
  for (const rings of polygons) lines.push(...rings);
  return { polygons, lines };
}

/**
 * @param {object} viewer The renderer host.
 * @returns {{show: (geometry: object|null) => void, destroy: () => void}}
 */
export function createAreaHighlight(viewer) {
  let sets = null;
  function ensure() {
    if (sets) return sets;
    const port = drawOf(viewer);
    if (!port) return null;
    sets = {
      // Not pickable: a click opens the feature underneath (featureAtHit).
      shapes: port.shapes({ id: IDS.shapes, show: true, pickable: false }),
      lines: port.lines({ id: IDS.lines, show: true, pickable: false }),
    };
    return sets;
  }
  function show(geometry) {
    if (!geometry && !sets) return;
    const live = ensure();
    if (!live) return;
    const { polygons, lines } = partsOf(geometry);
    live.shapes.set(
      polygons
        .filter((rings) => rings[0]?.length >= 3)
        .map((rings, i) => ({
          id: `fill${i}`,
          geometry: {
            kind: 'polygon',
            rings: rings.map((ring) =>
              ring.map(([lon, lat]) => ({ lon, lat })),
            ),
          },
          fill: FILL,
          height: 'clampGround',
        })),
    );
    live.lines.set(
      lines
        .filter((line) => line.length >= 2)
        .map((line, i) => ({
          id: `line${i}`,
          positions: line.map(([lon, lat]) => fromDegrees(lon, lat, 0)),
          widthPx: WIDTH_PX,
          mode: 'draped',
          style: { kind: 'solid', color: STROKE },
        })),
    );
    findFrame(viewer)?.requestRender?.('areas');
  }
  function destroy() {
    for (const set of Object.values(sets ?? {})) set.dispose();
    sets = null;
  }
  return { show, destroy };
}
