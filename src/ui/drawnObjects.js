import { greatCircleKm } from '../geoDistance.js';
import { matchesNeedle } from './contextSearch.js';

/** The kinds of drawn shape, in the order their filter chips stand. */
export const DRAWN_KINDS = Object.freeze(['area', 'line', 'point']);

/** Each kind's icon, as its card and Draw's shape buttons show it. */
export const DRAWN_KIND_ICONS = Object.freeze({
  area: 'pentagon',
  line: 'timeline',
  point: 'location_on',
});

/**
 * Context's list of the shapes the person drew, from Draw's rows: those of
 * the kinds shown that hold the searched text, nearest the view centre
 * first (measured to each shape's centre); a shape with no centre, or no
 * view centre at all, keeps board order after them. Also how many shapes of
 * each kind there are, filter and search aside.
 * @param {ReturnType<typeof import('../annotations/drawMarks.js').presentDrawMarks>} rows
 * @param {{lat: number, lon: number}|null|undefined} centre The view centre.
 * @param {{kinds?: Iterable<string>, needle?: string}} [filter] The kinds
 *   shown and Context's search text (contextSearch.js).
 */
export function drawnObjectList(
  rows = [],
  centre = null,
  { kinds = DRAWN_KINDS, needle = '' } = {},
) {
  const shown = new Set(kinds);
  const counts = { area: 0, line: 0, point: 0 };
  const listed = [];
  const measurable =
    Number.isFinite(centre?.lat) && Number.isFinite(centre?.lon);
  rows.forEach((row, order) => {
    if (!DRAWN_KINDS.includes(row?.kind)) return;
    counts[row.kind] += 1;
    if (!shown.has(row.kind) || !matchesNeedle(needle, row.title)) return;
    const at = row.summary?.centre;
    listed.push({
      id: row.id,
      title: row.title,
      color: row.color,
      hidden: row.hidden,
      kind: row.kind,
      icon: DRAWN_KIND_ICONS[row.kind],
      distanceKm: measurable && at ? greatCircleKm(centre, at) : null,
      order,
    });
  });
  listed.sort(
    (a, b) =>
      (a.distanceKm ?? Infinity) - (b.distanceKm ?? Infinity) ||
      a.order - b.order,
  );
  return { counts, rows: listed };
}
