/**
 * A deep, frozen copy of plain data (structuredClone, then Object.freeze on
 * every object and array), so a run keeps what it saw even if the source
 * changes later. Throws a DataCloneError for functions and other values that
 * are not plain data.
 * @template T
 * @param {T} value
 * @returns {Readonly<T>}
 */
export function frozenCopy(value) {
  return freezeAll(structuredClone(value));
}

function freezeAll(value) {
  if (value && typeof value === 'object' && !Object.isFrozen(value)) {
    Object.freeze(value);
    for (const child of Object.values(value)) freezeAll(child);
  }
  return value;
}
