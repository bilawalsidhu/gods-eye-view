

export function aircraftIncludedInNearby({
  isTracked = false,
  billboardShown = false,
  modelRendering = false,
  includeHidden = false,
} = {}) {
  return Boolean(includeHidden || isTracked || billboardShown || modelRendering);
}
