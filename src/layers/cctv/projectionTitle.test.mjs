import test from 'node:test';
import assert from 'node:assert/strict';
import { cctvTitleAnchor } from './projection.js';

/** The title card as the host lays it out: 6 px above its anchor, 30 tall. */
const GAP = 6;
const CARD_HEIGHT = 30;
const WIDTH = 200;
const HALF = 14;

/** The card's screen rect above `anchor`. */
const cardOver = (anchor, lift = GAP) => ({
  left: anchor.x - WIDTH / 2,
  right: anchor.x + WIDTH / 2,
  top: anchor.y - lift - CARD_HEIGHT,
  bottom: anchor.y - lift,
});

/** Whether the card rect overlaps the convex quad `corners` (its bounds). */
const overlapsQuad = (card, corners) =>
  card.bottom > Math.min(...corners.map((p) => p.y)) &&
  card.top < Math.max(...corners.map((p) => p.y)) &&
  card.right > Math.min(...corners.map((p) => p.x)) &&
  card.left < Math.max(...corners.map((p) => p.x));

/** Whether the card rect overlaps the badge's square of half-extent HALF. */
const overlapsBadge = (card, badge) =>
  card.bottom > badge.y - HALF &&
  card.top < badge.y + HALF &&
  card.right > badge.x - HALF &&
  card.left < badge.x + HALF;

/** Where the title's card ends up for a choice: over a plane point or badge. */
function cardFor(points, badge, choice) {
  // On the badge the host clears its brackets: at least the half-extent.
  return choice.onBadge
    ? cardOver(badge, HALF + GAP)
    : cardOver(points[choice.index]);
}

test('an oblique view keeps the title on the label point, above the upright plane', () => {
  // [label, tl, tr, br, bl]: an upright plane, the camera well below it.
  const points = [
    { x: 400, y: 190 },
    { x: 340, y: 200 },
    { x: 460, y: 200 },
    { x: 460, y: 270 },
    { x: 340, y: 270 },
  ];
  const badge = { x: 400, y: 330 };
  const choice = cctvTitleAnchor(points, badge, HALF, WIDTH, {
    index: 0,
    onBadge: false,
  });
  assert.deepEqual(choice, { index: 0, onBadge: false });
  const card = cardFor(points, badge, choice);
  assert.ok(!overlapsQuad(card, points.slice(1)));
  assert.ok(!overlapsBadge(card, badge));
});

test('straight down, the title leaves the video quad: it stands above its highest corner', () => {
  // Nadir: the cap lies flat, and its label point projects inside it.
  const points = [
    { x: 400, y: 300 },
    { x: 340, y: 250 },
    { x: 470, y: 262 },
    { x: 458, y: 345 },
    { x: 330, y: 333 },
  ];
  const badge = { x: 560, y: 420 };
  const stale = cardOver(points[0]);
  assert.ok(overlapsQuad(stale, points.slice(1)), 'above the label: on the video');
  const choice = cctvTitleAnchor(points, badge, HALF, WIDTH, {
    index: 0,
    onBadge: false,
  });
  assert.equal(choice.index, 1, 'the highest corner');
  assert.equal(choice.onBadge, false);
  const card = cardFor(points, badge, choice);
  assert.ok(!overlapsQuad(card, points.slice(1)));
  assert.ok(!overlapsBadge(card, badge));
});

test('a turning plane keeps its corner until another stands clearly higher', () => {
  const points = [
    { x: 400, y: 300 },
    { x: 340, y: 250 },
    { x: 470, y: 247 },
    { x: 458, y: 345 },
    { x: 330, y: 333 },
  ];
  const badge = { x: 700, y: 500 };
  const choice = { index: 1, onBadge: false };
  cctvTitleAnchor(points, badge, HALF, WIDTH, choice);
  assert.equal(choice.index, 1, '3 px higher is not enough to hop');
  // Held on the lower corner, the card still clears the higher one.
  points[2].y = 238;
  cctvTitleAnchor(points, badge, HALF, WIDTH, choice);
  assert.equal(choice.index, 2);
});

test('a view from beyond the cap puts the plane on the camera: the title flips to the badge', () => {
  // The camera's mount projects above the plane's top edge, under the card.
  const points = [
    { x: 400, y: 300 },
    { x: 340, y: 310 },
    { x: 460, y: 310 },
    { x: 460, y: 380 },
    { x: 340, y: 380 },
  ];
  const badge = { x: 420, y: 285 };
  assert.ok(overlapsBadge(cardOver(points[0]), badge), 'the card would cover it');
  const choice = cctvTitleAnchor(points, badge, HALF, WIDTH, {
    index: 0,
    onBadge: false,
  });
  assert.equal(choice.onBadge, true);
  const card = cardFor(points, badge, choice);
  assert.ok(!overlapsBadge(card, badge));
  assert.ok(!overlapsQuad(card, points.slice(1)), 'and stays off the video');
  // It stays on the badge until the two part by the hold, then returns.
  badge.y = 300 - GAP + HALF + 4;
  cctvTitleAnchor(points, badge, HALF, WIDTH, choice);
  assert.equal(choice.onBadge, true, 'held just past touching');
  badge.y = 360;
  cctvTitleAnchor(points, badge, HALF, WIDTH, choice);
  assert.equal(choice.onBadge, false);
});

test('whatever the view, the chosen card covers neither the video quad nor the badge', () => {
  // A plane turning through every roll and foreshortening, the badge orbiting.
  const choice = { index: 0, onBadge: false };
  for (let step = 0; step < 720; step++) {
    const turn = (step * Math.PI) / 180;
    const squash = 0.15 + 0.85 * Math.abs(Math.cos(turn / 3));
    const corner = (dx, dy) => ({
      x: 400 + dx * Math.cos(turn) - dy * squash * Math.sin(turn),
      y: 300 + dx * Math.sin(turn) + dy * squash * Math.cos(turn),
    });
    const points = [
      corner(0, -42),
      corner(-60, -35),
      corner(60, -35),
      corner(60, 35),
      corner(-60, 35),
    ];
    const badge = {
      x: 400 + 110 * Math.cos(turn * 1.7),
      y: 300 + 110 * Math.sin(turn * 1.7),
    };
    cctvTitleAnchor(points, badge, HALF, WIDTH, choice);
    const card = cardFor(points, badge, choice);
    assert.ok(!overlapsBadge(card, badge), `step ${step}: on the badge`);
    if (!choice.onBadge)
      assert.ok(
        card.bottom <= Math.min(...points.map((p) => p.y)),
        `step ${step}: on the video`,
      );
  }
});
