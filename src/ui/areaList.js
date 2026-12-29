/**
 * The Areas tab's model: the shapes the person drew (Draw's rows) and the
 * features of every imported file (`display.geoImport.files`) as one list of
 * groups, with names, sizes, search, sort and the runs made on each.
 *
 * Area ids: `drawn:<markId>` for a drawn shape, `import:<importId>:<index>`
 * for a file's feature (geoFileImport.js).
 */
import { pathLengthM, ringAreaM2 } from '../annotations/drawMode.js';
import { formatAreaText, formatDistanceText } from '../data/distanceFormat.js';
import { formatNumber, t } from '../i18n/index.js';
import { matchesNeedle } from './contextSearch.js';
import { reachPlace } from './reachText.js';

/** The kinds of drawn shape the Drawn group lists. */
export const DRAWN_KINDS = Object.freeze(['area', 'line', 'point']);

/** Each kind's icon, as its card and Draw's shape buttons show it. */
export const DRAWN_KIND_ICONS = Object.freeze({
  area: 'pentagon',
  line: 'timeline',
  point: 'location_on',
});

/** A group with more areas than this opens folded. */
export const AREA_FOLD_AFTER = 20;
/** The longest latest-result line a row shows. */
const LATEST_CHARS = 40;
/** An imported feature's kind, as a drawn shape's. */
const FEATURE_KINDS = { polygon: 'area', line: 'line', point: 'point' };

const drawnId = (markId) => `drawn:${markId}`;
/** The Areas id of a picture's page. */
export const pictureAreaId = (fileId) => `picture:${fileId}`;

/**
 * An imported feature's name: its own, else its layer (the file's name
 * without its extension) and number, else "Feature N"; numbers count from 1.
 */
export function featureName(feature) {
  const own = feature?.properties?.name;
  if (typeof own === 'string' && own.trim()) return own;
  const n = (feature?.index ?? 0) + 1;
  const layer = String(feature?.source?.name ?? '')
    .replace(/\.[^.]*$/, '')
    .trim();
  return layer ? `${layer} ${n}` : t('Feature {n}', { n });
}

/** `lat°, lon°` to three decimals. */
const pointText = (lon, lat) =>
  Number.isFinite(lon) && Number.isFinite(lat)
    ? `${lat.toFixed(3)}°, ${lon.toFixed(3)}°`
    : null;

const toPoint = ([lon, lat]) => ({ lon, lat });
/** The polygons of a geometry, each as its rings of `{lon, lat}`. */
function polygonsOf(geometry) {
  if (geometry?.type === 'Polygon') return [geometry.coordinates];
  if (geometry?.type === 'MultiPolygon') return geometry.coordinates;
  return [];
}
function linesOf(geometry) {
  if (geometry?.type === 'LineString') return [geometry.coordinates];
  if (geometry?.type === 'MultiLineString') return geometry.coordinates;
  return [];
}
function firstPosition(geometry) {
  let c = geometry?.coordinates;
  while (Array.isArray(c?.[0])) c = c[0];
  return Array.isArray(c) ? c : null;
}

/** An imported feature's size, measured as drawn shapes are; cached. */
const measured = new WeakMap();
function featureSize(feature) {
  if (measured.has(feature)) return measured.get(feature);
  const { geometry } = feature;
  let size;
  if (feature.kind === 'polygon') {
    // Each polygon's outer ring less its holes; a ring closes on itself.
    const m2 = polygonsOf(geometry).reduce(
      (sum, [outer, ...holes]) =>
        sum +
        ringAreaM2(outer.slice(0, -1).map(toPoint)) -
        holes.reduce(
          (h, ring) => h + ringAreaM2(ring.slice(0, -1).map(toPoint)),
          0,
        ),
      0,
    );
    size = { value: m2, text: formatAreaText(m2) };
  } else if (feature.kind === 'line') {
    const m = linesOf(geometry).reduce(
      (sum, line) => sum + pathLengthM(line.map(toPoint)),
      0,
    );
    size = { value: m, text: formatDistanceText(m) };
  } else {
    const at = firstPosition(geometry);
    size = { value: 0, text: at ? pointText(at[0], at[1]) : null };
  }
  measured.set(feature, size);
  return size;
}

/** An area's size as its row shows it (`area` from `areaById`), or null. */
export function areaSizeText(area) {
  if (area?.source === 'import') return featureSize(area.feature).text;
  const mark = area?.mark;
  const summary = mark?.summary ?? {};
  if (mark?.kind === 'area') return formatAreaText(summary.areaM2);
  if (mark?.kind === 'line') return formatDistanceText(summary.lengthM);
  return pointText(summary.centre?.lon, summary.centre?.lat);
}

/**
 * The runs made on an area, newest first. A run's scope names its area
 * (`areaId`), or, for a drawn shape, its mark (`markId`).
 * @param {string} areaId
 * @param {object[]} runs The runs store's records.
 */
export function areaRuns(areaId, runs = []) {
  return runs
    .filter((run) => runAreaId(run) === areaId)
    .sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
}

/** The area a run is on, or null. */
export function runAreaId(run) {
  const scope = run?.resolvedInput?.scope;
  if (typeof scope?.areaId === 'string') return scope.areaId;
  if (typeof scope?.markId === 'string') return drawnId(scope.markId);
  return null;
}

/** Each area's runs, newest first, by area id. */
function runsByArea(runs) {
  const by = new Map();
  for (const run of runs) {
    const id = runAreaId(run);
    if (!id) continue;
    if (!by.has(id)) by.set(id, []);
    by.get(id).push(run);
  }
  for (const list of by.values())
    list.sort((a, b) => (b.createdAt ?? 0) - (a.createdAt ?? 0));
  return by;
}

/** The newest run's result line, cut to `LATEST_CHARS`, or null. */
function latestText(run) {
  const text = run?.toolSummary || run?.summary;
  if (typeof text !== 'string' || !text) return null;
  return text.length > LATEST_CHARS
    ? `${text.slice(0, LATEST_CHARS - 1).trimEnd()}…`
    : text;
}

// One collator: localeCompare with options builds one on every call.
const byName = new Intl.Collator(undefined, { sensitivity: 'base' });
const SORTS = {
  name: (a, b) => byName.compare(a.name, b.name) || a.order - b.order,
  size: (a, b) => b.size - a.size || a.order - b.order,
  // Used first, newest run first; then drawn shapes newest first and a
  // file's features in its own order.
  used: (a, b) =>
    b.lastUsed - a.lastUsed ||
    (a.source === 'drawn' ? b.order - a.order : a.order - b.order),
};

/** Rows sorted, without their sort keys. */
function sorted(rows, sort) {
  return rows
    .sort(SORTS[sort] ?? SORTS.used)
    .map(({ order, size, ...row }) => row);
}

function withRuns(row, byArea) {
  const list = byArea.get(row.id) ?? [];
  return {
    ...row,
    latestText: latestText(list[0]),
    runCount: list.length,
    lastUsed: list[0]?.createdAt ?? 0,
  };
}

/** "Group: kind"'s groups, in this order, each titled for its kind. */
const KIND_GROUPS = [
  ['area', () => t('Areas')],
  ['line', () => t('Lines')],
  ['point', () => t('Points')],
];

/** A group from all its rows (`match` marks the search's), the matches sorted. */
function groupOf(fields, rows, sort) {
  const matches = rows.filter((row) => row.match);
  return {
    color: null,
    ...fields,
    count: rows.length,
    matched: matches.length,
    foldedByDefault: rows.length > AREA_FOLD_AFTER,
    // Every member, matched or not, so the group's eye hides them all.
    members: rows.map(({ source, markId, importId, hidden }) => ({
      source,
      markId,
      importId,
      hidden,
    })),
    rows: sorted(
      matches.map(({ match, ...row }) => row),
      sort,
    ),
  };
}

/**
 * The Areas tab's groups. By folder (any sort): the person's own groups
 * first (`folders`, with `members` naming each area's group), then one per
 * imported file in import order for the features not moved, then the drawn
 * shapes not moved: "Drawn" first when there is no group of one's own,
 * "Not in a group" last when there is. "Group: kind" (`sort: 'kind'`,
 * rows by last used): Areas, Lines and Points, drawn and imported together.
 * Each keeps its whole `count` and how many match the search (`matched`);
 * its rows are the matches, sorted. `pictures` are the rows of the pictures an
 * application places, in import order.
 * @param {{marks?: object[], files?: object[], runs?: object[],
 *   query?: string, sort?: 'used'|'name'|'size'|'kind',
 *   folders?: {id: string, name: string}[],
 *   members?: Record<string, string>}} input
 */
export function areaGroups({
  marks = [],
  files: given = [],
  runs = [],
  query = '',
  sort = 'used',
  folders = [],
  members = {},
} = {}) {
  const files = given.filter((file) => !file.picture);
  const needle = String(query ?? '')
    .trim()
    .toLowerCase();
  const byKind = sort === 'kind';
  const rowSort = byKind ? 'used' : sort;
  const byArea = runsByArea(runs);
  const folderIds = new Set(folders.map((folder) => folder.id));
  const folderOf = (id) => (folderIds.has(members?.[id]) ? members[id] : null);
  const drawn = marks.filter((mark) => DRAWN_KINDS.includes(mark?.kind));
  const drawnRows = drawn.map((mark, order) => {
    const summary = mark.summary ?? {};
    const centre = summary.centre;
    const size =
      mark.kind === 'area'
        ? summary.areaM2
        : mark.kind === 'line'
          ? summary.lengthM
          : null;
    const id = drawnId(mark.id);
    return withRuns(
      {
        id,
        source: 'drawn',
        markId: mark.id,
        kind: mark.kind,
        icon: DRAWN_KIND_ICONS[mark.kind],
        name: mark.title,
        // The place its name starts with, until the person renames the area.
        place: mark.reach ? reachPlace(mark.title, mark.reach) : '',
        color: mark.color,
        sizeText:
          mark.kind === 'area'
            ? formatAreaText(size)
            : mark.kind === 'line'
              ? formatDistanceText(size)
              : pointText(centre?.lon, centre?.lat),
        hidden: Boolean(mark.hidden),
        folderId: folderOf(id),
        match: matchesNeedle(needle, mark.title),
        order,
        size: Number.isFinite(size) ? size : 0,
      },
      byArea,
    );
  });
  let featureCount = 0;
  const fileRows = files.map((file) => {
    const features = file.features ?? [];
    featureCount += features.length;
    return features.map((feature) => {
      const name = featureName(feature);
      const kind = FEATURE_KINDS[feature.kind] ?? 'area';
      const measure = featureSize(feature);
      return withRuns(
        {
          id: feature.id,
          source: 'import',
          importId: file.id,
          index: feature.index,
          kind,
          icon: DRAWN_KIND_ICONS[kind],
          name,
          color: file.color,
          sizeText: measure.text,
          hidden: !file.visible,
          folderId: folderOf(feature.id),
          match: matchesNeedle(needle, name),
          order: feature.index,
          size: measure.value,
        },
        byArea,
      );
    });
  });
  // Pictures an application places have rows of their own, not a group.
  const pictures = given
    .filter((file) => file.picture)
    .map((file) => ({
      id: file.id,
      areaId: pictureAreaId(file.id),
      name: file.name,
      hidden: !file.visible,
      hasPlace: file.picture.drawing.points().length > 0,
      ...file.row,
    }));
  const groups = [];
  const fileGroup = (file, rows) =>
    groupOf(
      {
        id: file.id,
        type: 'file',
        title: file.name,
        // A Shapefile converted from a projected system says which.
        converted: file.convertedFrom
          ? t('Converted from {system}', { system: file.convertedFrom })
          : null,
        color: file.color ?? null,
        icon: 'category',
        // A file simplified to fit the import's limits says by how much.
        note: file.simplified
          ? t('simplified ~{distance}', {
              distance: formatDistanceText(file.simplified),
            })
          : null,
      },
      rows,
      rowSort,
    );
  if (byKind) {
    const every = [...drawnRows, ...fileRows.flat()];
    for (const [kind, title] of KIND_GROUPS) {
      const rows = every.filter((row) => row.kind === kind);
      if (rows.length)
        groups.push(
          groupOf(
            {
              id: `kind:${kind}`,
              type: 'kind',
              title: title(),
              icon: DRAWN_KIND_ICONS[kind],
            },
            rows,
            rowSort,
          ),
        );
    }
    // A file with nothing to list (a ground overlay only) keeps its own
    // group, so it can still be hidden, zoomed to and removed.
    for (const file of files)
      if (!file.features?.length) groups.push(fileGroup(file, []));
  } else {
    const own = folders.length > 0;
    const loose = drawnRows.filter((row) => !row.folderId);
    const drawnGroup = () =>
      groupOf(
        {
          id: 'drawn',
          type: 'drawn',
          title: own ? t('Not in a group') : t('Drawn'),
          icon: 'draw',
        },
        loose,
        rowSort,
      );
    if (!own && loose.length) groups.push(drawnGroup());
    const every = [...drawnRows, ...fileRows.flat()];
    for (const folder of folders)
      groups.push(
        groupOf(
          {
            id: `folder:${folder.id}`,
            type: 'folder',
            folderId: folder.id,
            title: folder.name,
            icon: 'category',
          },
          every.filter((row) => row.folderId === folder.id),
          rowSort,
        ),
      );
    files.forEach((file, i) =>
      groups.push(
        fileGroup(
          file,
          fileRows[i].filter((row) => !row.folderId),
        ),
      ),
    );
    if (own && loose.length) groups.push(drawnGroup());
  }
  return {
    total: drawn.length + featureCount,
    drawnCount: drawn.length,
    fileCount: files.length,
    featureCount,
    folderCount: folders.length,
    pictureCount: pictures.length,
    pictures: pictures.filter(({ name }) => matchesNeedle(needle, name)),
    groups,
  };
}

/**
 * An imported feature as a run's place, shaped as a drawn shape's
 * (workflows.js `drawnScopeOf`) and naming its area instead of a mark.
 * @returns {{kind: 'aoi', geometry: 'point'|'line'|'polygon',
 *   positions: {lat: number, lon: number}[], outline: object, name: string,
 *   areaId: string}|null}
 */
export function importedScopeOf(feature) {
  const geometry = feature?.geometry;
  if (!geometry) return null;
  const toLatLon = ([lon, lat]) => ({ lat, lon });
  const own = (scope) => ({
    kind: 'aoi',
    ...scope,
    outline: geometry,
    name: featureName(feature),
    areaId: feature.id,
  });
  if (feature.kind === 'point') {
    const at = firstPosition(geometry);
    return at ? own({ geometry: 'point', positions: [toLatLon(at)] }) : null;
  }
  if (feature.kind === 'line') {
    const positions = linesOf(geometry).flat().map(toLatLon);
    return positions.length >= 2 ? own({ geometry: 'line', positions }) : null;
  }
  // A ring repeats its first point at the end.
  const positions = polygonsOf(geometry).flatMap(([outer]) =>
    outer.slice(0, -1).map(toLatLon),
  );
  return positions.length >= 3 ? own({ geometry: 'polygon', positions }) : null;
}

/**
 * One area by id: a drawn shape (`{source:'drawn', id, mark}`, its Draw row)
 * or a file's feature (`{source:'import', id, feature, file, fileName}`);
 * null when gone.
 */
export function areaById(id, { marks = [], files = [] } = {}) {
  if (typeof id !== 'string') return null;
  if (id.startsWith('drawn:')) {
    const markId = id.slice('drawn:'.length);
    const mark = marks.find((entry) => entry?.id === markId);
    return mark ? { source: 'drawn', id, mark } : null;
  }
  for (const file of files) {
    const feature = (file.features ?? []).find((entry) => entry.id === id);
    if (feature)
      return { source: 'import', id, feature, file, fileName: file.name };
  }
  return null;
}

/** An area as a GeoJSON Feature named as the list names it; null without a shape. */
export function areaGeoJson(area) {
  if (area?.source === 'import')
    return {
      type: 'Feature',
      properties: { name: featureName(area.feature) },
      geometry: area.feature.geometry,
    };
  // A drawn shape's Draw row carries its outline (drawMarks.js
  // presentDrawMarks), so Copy works whether or not workflows are installed.
  if (area?.source === 'drawn' && area.mark?.geometry)
    return {
      type: 'Feature',
      properties: { name: area.mark.title },
      geometry: area.mark.geometry,
    };
  return null;
}

/** Words in a field's name that make its number a year or a code, not a count. */
const UNGROUPED_FIELD = /(^|[^a-z])(year|yr|id|code|fips|zip)([^a-z]|$)/i;

/**
 * One of a file's own field values as the page shows it: a number in local
 * numerals (a year, an id or a code without grouping), anything else as given.
 * @param {string} name The field's name.
 * @param {string|number} value
 * @returns {string}
 */
export function fieldValueText(name, value) {
  if (typeof value !== 'number') return String(value);
  return formatNumber(value, {
    maximumFractionDigits: 10,
    ...(UNGROUPED_FIELD.test(name) ? { useGrouping: false } : {}),
  });
}

/**
 * Every field any of a file's areas has, in the order first met: what
 * Choose lines for this file offers.
 * @param {{features?: Array<{fields?: Array<[string, unknown]>|null}>}} file
 * @returns {string[]}
 */
export function fileFieldNames(file) {
  const names = new Set();
  for (const feature of file?.features ?? [])
    for (const [name] of feature.fields ?? []) names.add(name);
  return [...names];
}

/**
 * The lines chosen for a file, as one of its areas has them: each chosen
 * field it has, with its value as text.
 * @param {{lines?: string[]}} file
 * @param {{fields?: Array<[string, string|number]>|null}} feature
 * @returns {Array<{name: string, text: string}>}
 */
export function featureLines(file, feature) {
  const fields = new Map(feature?.fields ?? []);
  return (file?.lines ?? [])
    .filter((name) => fields.has(name))
    .map((name) => ({ name, text: fieldValueText(name, fields.get(name)) }));
}
