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
