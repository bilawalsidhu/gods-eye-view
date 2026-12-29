/**
 * The speech bubble beside the one thing GEV points at: its text in two lines,
 * where it stands, and its outline with a tail that reaches the thing.
 */

const MAX_LINE = 48;
const RADIUS = 8;
/** Half the width of the tail where it leaves the bubble. */
const TAIL = 7;
/** The tail stops this short of the thing's dot. */
const TIP_GAP = 6;
const OFFSET_X = 20;
const OFFSET_Y = 24;
const MARGIN = 8;

const clip = (text) =>
  text.length > MAX_LINE ? `${text.slice(0, MAX_LINE - 1).trimEnd()}…` : text;

/** "Tokyo Skytree, 634 m" as a name and one fact; the fact is null without one. */
export function bubbleLines(label) {
  const [, name, fact] = /^(.+?)(?: · |, |، |，)(.+)$/.exec(label) ?? [
    null,
    label,
    null,
  ];
  return { name: clip(name), fact: fact && clip(fact) };
}

/** Where the bubble's corner goes: above and right of the thing, or the side that has room. */
export function placeBubble(anchor, { width, height }, view) {
  const right = anchor.x + OFFSET_X;
  const above = anchor.y - OFFSET_Y - height;
  const fitsRight = right + width <= view.width - MARGIN;
  const fitsLeft = anchor.x - OFFSET_X - width >= MARGIN;
  return {
    x: fitsRight || !fitsLeft ? right : anchor.x - OFFSET_X - width,
    y: above >= MARGIN ? above : anchor.y + OFFSET_Y,
  };
}

/**
 * The bubble's outline from its own corner (0, 0), its tail pointing at
 * `tip`; a tip under the bubble gets no tail.
 */
export function bubblePath(width, height, tip) {
  const w = width;
  const h = height;
  const r = RADIUS;
  const side =
    tip.y > h
      ? 'bottom'
      : tip.y < 0
        ? 'top'
        : tip.x < 0
          ? 'left'
          : tip.x > w
            ? 'right'
            : null;
  const along = (value, length) =>
    Math.min(Math.max(value, r + TAIL), length - r - TAIL);
  const tail = (at, sign) => {
    const upright = side === 'left' || side === 'right';
    const base = upright
      ? { x: side === 'left' ? 0 : w, y: at }
      : { x: at, y: side === 'top' ? 0 : h };
    const reach = Math.hypot(tip.x - base.x, tip.y - base.y) || 1;
    const share = Math.max(0, reach - TIP_GAP) / reach;
    const end = {
      x: base.x + (tip.x - base.x) * share,
      y: base.y + (tip.y - base.y) * share,
    };
    const edge = (offset) =>
      upright ? [base.x, at + offset] : [at + offset, base.y];
    return [edge(-sign * TAIL), [end.x, end.y], edge(sign * TAIL)]
      .map(([x, y]) => `L ${x.toFixed(1)} ${y.toFixed(1)}`)
      .join(' ');
  };
  return [
    `M ${r} 0`,
    side === 'top' && tail(along(tip.x, w), 1),
    `L ${w - r} 0 Q ${w} 0 ${w} ${r}`,
    side === 'right' && tail(along(tip.y, h), 1),
    `L ${w} ${h - r} Q ${w} ${h} ${w - r} ${h}`,
    side === 'bottom' && tail(along(tip.x, w), -1),
    `L ${r} ${h} Q 0 ${h} 0 ${h - r}`,
    side === 'left' && tail(along(tip.y, h), -1),
    `L 0 ${r} Q 0 0 ${r} 0 Z`,
  ]
    .filter(Boolean)
    .join(' ');
}
