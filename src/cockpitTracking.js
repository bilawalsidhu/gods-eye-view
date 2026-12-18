

export function restoreAircraftTrackingOwner(layer, id, { origin = 'programmatic' } = {}) {
  if (!layer?.trackById || !id) return false;
  layer.stopTracking?.({ origin });
  return Boolean(layer.trackById(id, { origin }));
}

export function aircraftTrackingTarget(info) {
  if (!info?.layerId || !(info.icao24 || info.id)) return null;
  return {
    layerId: info.layerId,
    id: String(info.icao24 || info.id),
  };
}

export function enterCockpitWithTracking({
  cockpitView,
  selectedLayer = null,
  selectedTarget = null,
  currentLayer = null,
  rollbackLayer = null,
  rollbackTarget = undefined,
  selectionOrigin = 'programmatic',
}) {
  const currentTarget = aircraftTrackingTarget(cockpitView?.readAircraftInfo?.());
  const restoreTarget = rollbackTarget === undefined ? currentTarget : rollbackTarget;
  const key = (target) => target?.layerId && target?.id
    ? `${target.layerId}:${target.id}`
    : null;
  let activeLayer = currentLayer;
  let activeTarget = currentTarget;
  let entryError = null;
  let entered = false;
  let entryThrew = false;

  try {
    const selectingTarget = Boolean(selectedLayer && selectedTarget?.id);
    if (selectingTarget) {
      activeLayer = selectedLayer;
      activeTarget = selectedTarget;
      if (!selectedLayer.trackById?.(selectedTarget.id, { origin: selectionOrigin })) {
        entryError = new Error('Selected aircraft could not be tracked for Cockpit entry');
      }
    }
    if (!entryError) entered = Boolean(cockpitView.enter());
  } catch (error) {
    entryThrew = true;
    entryError = error instanceof Error ? error : new Error(String(error));
  }

  if (!entered && key(activeTarget) !== key(restoreTarget)) {
    try {

      activeLayer?.stopTracking?.({ origin: selectionOrigin });
      if (restoreTarget && !restoreAircraftTrackingOwner(
        rollbackLayer,
        restoreTarget.id,
        { origin: selectionOrigin },
      )) {
        entryError ||= new Error('Prior aircraft tracking could not be restored');
      }
    } catch (error) {
      entryError ||= error instanceof Error ? error : new Error(String(error));
    }
  }
  if (entryThrew) {
    try {
      cockpitView.exit?.({ restoreTracking: false });
    } catch {

    }
  }

  return {
    entered,
    error: entered ? null : entryError?.message || 'Cockpit entry was unavailable',
  };
}
