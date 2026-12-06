/**
 * Snapping overlay coordinates to the pixel grid. A point held exactly on a
 * pixel boundary (the tracked object at the centre of the view) projects a
 * hair either side of it from frame to frame; snapped as given, what is drawn
 * there jumps a pixel back and forth every frame while nothing moves. Each
 * snap here settles a boundary the same way every frame.
 */

/** More than a projection's floating-point noise, far less than anything drawn moves. */
const TIE = 1e-6;

/** A coordinate on a whole pixel (a card's corner); a half pixel rounds down. */
export function snapToPixel(value) {
  return Math.round(value - TIE);
}

/** A coordinate on a pixel's centre, where a 1 px line is crisp; a whole pixel goes up. */
export function snapToHalfPixel(value) {
  return Math.floor(value + TIE) + 0.5;
}

/** Keep paint geometry on one floating origin. A parked origin aligns to the
 * backing store. Carry its offset through a pan, then ease the last fraction
 * of a device pixel onto the grid once projection has actually stopped. */
export function alignOverlayAnchor(point, state, dpr, now) {
  const x = point.x;
  const y = point.y;
  if (state.anchorDpr !== dpr) {
    state.anchorDpr = dpr;
    state.anchorDx = snapToPixel(x * dpr) / dpr - x;
    state.anchorDy = snapToPixel(y * dpr) / dpr - y;
  } else if (
    Math.abs(x - state.rawAnchorX) < TIE &&
    Math.abs(y - state.rawAnchorY) < TIE
  ) {
    const t = Math.min(1, Math.max(0, (now - state.anchorMovedAt - 125) / 100));
    point.x =
      x + state.anchorDx * (1 - t) + (snapToPixel(x * dpr) / dpr - x) * t;
    point.y =
      y + state.anchorDy * (1 - t) + (snapToPixel(y * dpr) / dpr - y) * t;
    state.paintDx = point.x - x;
    state.paintDy = point.y - y;
    return point;
  } else {
    state.anchorDx = state.paintDx;
    state.anchorDy = state.paintDy;
  }
  state.rawAnchorX = x;
  state.rawAnchorY = y;
  state.anchorMovedAt = now;
  state.paintDx = state.anchorDx;
  state.paintDy = state.anchorDy;
  point.x = x + state.anchorDx;
  point.y = y + state.anchorDy;
  return point;
}

/** Centre a CSS hairline without quantizing the projected origin. */
export function strokeCenter(value) {
  return value + 0.5;
}
