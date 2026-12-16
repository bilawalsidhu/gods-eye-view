/**
 * Give a kept snapshot's shapes and files new ids, and every reference to
 * them inside the snapshot the same new ids: runs' place (`markId`, `areaId`
 * as `drawn:<mark>` or `import:<file>:<index>`, `resolvedAreaId`) and the
 * members of area groups (keyed by area id). Used when a kept id is already
 * taken on the page, and by a host that merges two snapshots.
 * @param {object} snapshot A `keep.snapshot()`; not changed.
 * @param {{shapes?: Map<string, string>, files?: Map<string, string>}} maps
 *   Old id to new id, for shapes (mark ids) and files (`import-<n>`).
 * @returns {object} A copy with the ids replaced.
 */
export function remapSnapshotIds(snapshot, { shapes, files } = {}) {
  const next = structuredClone(snapshot);
  const mark = (id) => shapes?.get(id) ?? id;
  const file = (id) => files?.get(id) ?? id;
  /** An area id: `drawn:<mark>` or `import:<file>:<index>`. */
  const area = (id) => {
    if (typeof id !== 'string') return id;
    if (id.startsWith('drawn:')) return `drawn:${mark(id.slice(6))}`;
    const imported = /^import:([^:]+):(.+)$/.exec(id);
    return imported ? `import:${file(imported[1])}:${imported[2]}` : id;
  };
  for (const shape of next.shapes ?? []) shape.id = mark(shape.id);
  for (const entry of next.files ?? []) entry.id = file(entry.id);
  const members = next.groups?.members;
  if (members && typeof members === 'object')
    next.groups.members = Object.fromEntries(
      Object.entries(members).map(([id, group]) => [area(id), group]),
    );
  for (const run of next.runs ?? []) {
    for (const scope of [run?.resolvedInput?.scope, run?.runScope]) {
      if (!scope || typeof scope !== 'object') continue;
      if ('markId' in scope) scope.markId = mark(scope.markId);
      if ('areaId' in scope) scope.areaId = area(scope.areaId);
      if ('resolvedAreaId' in scope)
        scope.resolvedAreaId = area(scope.resolvedAreaId);
    }
  }
  return next;
}
