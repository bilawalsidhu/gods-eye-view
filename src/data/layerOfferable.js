/**
 * Whether a data-manager layer row is eligible to be offered automatically
 * (by empty-view suggestions or Smart Layers).
 *
 * `ais-live-vessels` and `local-firms` rely on server-side provider keys:
 * before a successful update the open-source browser cannot tell a keyless
 * server from an unused feed, unless the host explicitly vouches for them.
 *
 * @param {object|null|undefined} row Layer row from `dataManager.getAll()`.
 * @param {{ vouched?: boolean }} [options]
 * @returns {boolean}
 */
export function layerOfferable(row, { vouched = false } = {}) {
  if (!row || row.showInTogglePanel === false) return false;
  if (row.stats?.keyRequired === true) return false;
  if (row.stats?.sourceUnavailable === true) return false;
  if (['auth-failed', 'config-error'].includes(row.stats?.transportStatus))
    return false;
  // Core BYOK: a server that explicitly reports `keyRequired: false` or
  // `keyConfigured: true` has confirmed credentials even before first update.
  const keyConfirmed =
    vouched ||
    row.stats?.keyRequired === false ||
    row.stats?.keyConfigured === true;
  if (
    !keyConfirmed &&
    (row.id === 'ais-live-vessels' || row.id === 'local-firms') &&
    !row.stats?.lastUpdate
  )
    return false;
  return true;
}
