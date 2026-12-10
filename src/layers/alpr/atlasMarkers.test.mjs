import test from 'node:test';
import assert from 'node:assert/strict';
import {
  ALPR_ATLAS_WIDTH_PX,
  alprAtlasSprites,
  alprMarkers,
  createAlprMarkerSet,
} from './markerState.js';
import { hexRgbTriple, paintDirectionWedge, wedgeStyleFor } from './visuals.js';
import {
  ATLAS_STEM_STEPS,
  ATLAS_STEM_STEP_UNITS,
  atlasBadgeStemSvg,
  atlasUpAxis,
  createAtlasStemAnimator,
} from '../../data/atlasMarkers.js';
import { stemScreenAngle } from './overlay.js';
import { fromDegrees } from '../../geo/index.js';
import { fakeDrawPort } from '../../testSupport/fakeDrawPort.mjs';

const ATLAS = { accent: '#ff5f87', selectedAccent: '#fff1c2' };

function markerHarness(options, { gpuLod = true } = {}) {
  const drawPort = fakeDrawPort();
  const markers = createAlprMarkerSet(options);
  markers.attach(drawPort.icons({ id: 'alpr:atlas:markers' }), { gpuLod });
  const set = drawPort.set('alpr:atlas:markers');
  const record = { id: 'alpr:1', latitude: 35.1, longitude: -89.85 };
  const carrier = markers.add(record.id);
  const marker = alprMarkers.write(carrier);
  marker.record = record;
  marker.position = fromDegrees(record.longitude, record.latitude, 90);
  marker.clamped = false;
  markers.flush();
  const item = () => set.items.get('alpr:1');
  return { markers, set, carrier, marker, item };
}

/** The lowest point (SVG units) any drawn shape in a sprite reaches. */
function lowestDrawnUnit(svg) {
  let lowest = 0;
  for (const m of svg.matchAll(/<circle [^>]*cy="([\d.]+)" r="([\d.]+)"/g))
    lowest = Math.max(lowest, Number(m[1]) + Number(m[2]));
  for (const m of svg.matchAll(
    /<rect [^>]*y="([\d.]+)" [^>]*height="([\d.]+)"/g,
  ))
    lowest = Math.max(lowest, Number(m[1]) + Number(m[2]));
  for (const m of svg.matchAll(/<path d="([^"]+)"/g))
    for (const [, y] of m[1].matchAll(/[ML][\d.]+ ([\d.]+)/g))
      lowest = Math.max(lowest, Number(y));
  return lowest;
}

test('atlas ALPR markers stand metro heads on the view stem, picked only where drawn', () => {
  const { markers, item } = markerHarness({ atlas: ATLAS });
  assert.equal(markers.setAtlasView('full', false), true);
  markers.flush();
  const sprites = alprAtlasSprites(ATLAS);
  const head = item();
  assert.equal(head.image, sprites.heads.full.image);
  // Centred on the ground point, which the symmetric sprite turns about.
  assert.equal(head.anchor, 'center');
  assert.equal(head.rotationMode, 'axis');
  assert.equal(head.size[0], ALPR_ATLAS_WIDTH_PX);
  assert.ok(head.size[1] > head.size[0] * 3);
  const { x, y, z } = head.alignedAxis;
  assert.ok(Math.abs(Math.hypot(x, y, z) - 1) < 1e-9);
  // Picked where it is drawn: no proxy over the empty lower half, and
  // nothing is drawn below the foot (the sprite's centre).
  assert.equal(head.pickProxy, undefined);
  for (const sprite of [sprites.heads.rise, sprites.heads.full])
    assert.ok(
      lowestDrawnUnit(sprite.image.svg) <= sprite.heightUnits / 2 + 0.01,
      `drawn below the foot: ${lowestDrawnUnit(sprite.image.svg)}`,
    );
});

test('atlas ALPR markers become flat upright camera badges in the street tier', () => {
  const { markers, item } = markerHarness({ atlas: ATLAS });
  // Whatever stem the view would give a glow head, the badge takes none.
  for (const variant of ['full', 'short', 'rise', 'none']) {
    markers.setAtlasView(variant, true);
    markers.flush();
    const badge = item();
    assert.equal(badge.image, alprAtlasSprites(ATLAS).badge.image);
    assert.equal(badge.rotationMode, undefined, 'a glyph is never turned');
    assert.equal(badge.alignedAxis, undefined);
    assert.equal(badge.anchor, 'center');
    assert.equal(badge.size[0], badge.size[1], 'no stem: on the ground point');
  }
  const { svg } = alprAtlasSprites(ATLAS).badge.image;
  assert.ok(svg.includes(`stroke="${ATLAS.accent}"`), 'the rose rim');
  assert.ok(!svg.includes('<linearGradient'), 'no stem');
  // Distinct license-plate glyph (plate outline + reading bar), not CCTV's camera glyph.
  const cctvBadge = atlasBadgeStemSvg({ rim: '#52d4ff', stemUnits: 0 });
  const plateGlyph = (text) =>
    text.match(/<rect[^>]*fill="none"[^>]*\/><rect[^>]*fill="#ffffff"[^>]*\/>/)?.[0];
  assert.ok(plateGlyph(svg), 'a license-plate glyph');
  assert.equal(plateGlyph(cctvBadge.image.svg), undefined);
  assert.ok(!svg.includes('M28.6 22.6'), 'distinct from CCTV camera wedge');
});

test('atlas ALPR markers draw flat straight down, take the pick proxy, and redraw once', () => {
  const { markers, set, item } = markerHarness({ atlas: ATLAS });
  markers.setAtlasView('full', false);
  markers.flush();
  assert.equal(markers.setAtlasView('none', false), true);
  markers.flush();
  const flat = item();
  assert.equal(flat.rotationMode, undefined);
  assert.equal(flat.size[0], flat.size[1]);
  assert.ok(flat.pickProxy, 'a small flat dot keeps the larger pick target');
  const writes = set.writes;
  assert.equal(markers.setAtlasView('none', false), false);
  markers.flush();
  assert.equal(set.writes, writes, 'an unchanged tier writes nothing');
});

test('the selected atlas ALPR marker keeps the accent rim and adds focus brackets', () => {
  const { markers, carrier, marker, item } = markerHarness({ atlas: ATLAS });
  markers.setAtlasView('full', false);
  marker.selected = true;
  markers.changed(carrier);
  markers.flush();
  const selected = item();
  assert.ok(selected.image.svg.includes(`stroke="${ATLAS.accent}"`));
  assert.ok(selected.image.svg.includes(`stroke="${ATLAS.selectedAccent}"`));
  assert.equal(selected.pickProxy, undefined);
  assert.equal(markers.atlasAccents.accentRgb, '255, 95, 135');
  // Selected: flat on its ground point in every tier, never turned.
  assert.equal(markers.atlasSprite(true), alprAtlasSprites(ATLAS).selected);
  assert.equal(selected.rotationMode, undefined);
  assert.equal(selected.size[0], selected.size[1]);
});

test('zoomed out, ALPR city coverage draws the flat rose glow dot', () => {
  const { markers } = markerHarness({ atlas: ATLAS });
  const dot = markers.atlasCityIcon;
  assert.equal(dot, alprAtlasSprites(ATLAS).cityDot.image);
  assert.ok(dot.svg.includes(ATLAS.accent));
  assert.ok(!dot.svg.includes('<linearGradient'), 'flat: no stem');
});

test('atlas ALPR markers keep the classic artwork without GPU icon extras (WebGL 1)', () => {
  const { markers, item } = markerHarness({ atlas: ATLAS }, { gpuLod: false });
  assert.equal(item().rotationMode, undefined);
  assert.equal(typeof item().image, 'string');
  assert.equal(markers.atlas, false);
  assert.equal(markers.atlasAccents, null);
  assert.equal(markers.atlasSprite(false), null);
  assert.equal(markers.setAtlasView('full', false), false);
  // City dots and the legend share the gate: both classic on WebGL 1.
  assert.equal(markers.atlasCityIcon, null);
});

test('without an atlas presentation ALPR markers keep the classic artwork', () => {
  const { markers, item } = markerHarness();
  assert.equal(item().anchor, undefined);
  assert.equal(markers.atlas, false);
  assert.equal(markers.atlasCityIcon, null);
});

test('stemScreenAngle follows the projected vertical and wedges take the accent', () => {
  const anchor = fromDegrees(-89.85, 35.1, 0);
  const origin = { x: 100, y: 200 };
  const record = { latitude: 35.1, longitude: -89.85 };
  const at = (x, y) =>
    stemScreenAngle({ project: () => ({ x, y }) }, anchor, origin, record);
  // Up the screen: no turn; to the right: a quarter turn clockwise; straight
  // down the vertical projects to a point and the sprite stays upright.
  assert.equal(at(100, 180), 0);
  assert.ok(Math.abs(at(120, 200) - Math.PI / 2) < 1e-9);
  assert.ok(Math.abs(at(120, 180) - Math.PI / 4) < 1e-9);
  assert.equal(at(100, 200), 0);
  // The probe point and its projection are reused, not allocated per paint.
  const seen = new Set();
  const outs = new Set();
  const query = {
    project: (p, out) => {
      seen.add(p);
      outs.add(out);
      out.x = 100;
      out.y = 180;
      return out;
    },
  };
  stemScreenAngle(query, anchor, origin, record, 3_000);
  stemScreenAngle(query, anchor, origin, record, 3_000);
  assert.equal(seen.size, 1);
  assert.equal(outs.size, 1);
  assert.ok([...outs][0], 'written into a scratch point');
  assert.equal(hexRgbTriple('#ff5f87'), '255, 95, 135');
  assert.equal(hexRgbTriple('nope'), null);
  const styles = [];
  const ctx = {
    createLinearGradient: () => ({
      addColorStop: (_stop, color) => styles.push(color),
    }),
    beginPath() {},
    moveTo() {},
    lineTo() {},
    closePath() {},
    fill() {},
    stroke() {},
    set strokeStyle(value) {
      styles.push(value);
    },
  };
  paintDirectionWedge(ctx, origin, origin, origin, false, '255, 95, 135');
  assert.ok(styles.some((color) => color.includes('255, 95, 135')));
  assert.ok(!styles.some((color) => color.includes('82, 212, 255')));
});

test('a rolled, off-centre stem keeps its exact lean at the canvas handoff', () => {
  // A view where 20 m up the vertical projects to only 0.099 px, along a 45
  // degree diagonal (rolled, off centre): the probe scales with distance, so
  // the canvas turns the badge as the GPU shader does, not by 0.
  const record = { latitude: 35.1, longitude: -89.85 };
  const anchor = fromDegrees(record.longitude, record.latitude, 0);
  const up = atlasUpAxis(record.longitude, record.latitude);
  const origin = { x: 400, y: 300 };
  const pxPerMetre = 0.099 / 20;
  const query = {
    project: (p, out = {}) => {
      const along =
        (p.x - anchor.x) * up.x +
        (p.y - anchor.y) * up.y +
        (p.z - anchor.z) * up.z;
      const d = (along * pxPerMetre) / Math.SQRT2;
      out.x = origin.x + d;
      out.y = origin.y - d;
      return out;
    },
  };
  for (const distanceM of [0, 600, 3_900]) {
    const angle = stemScreenAngle(query, anchor, origin, record, distanceM);
    assert.ok(Math.abs(angle - Math.PI / 4) < 1e-9, `${distanceM} m: ${angle}`);
  }
  // Wedge colour strings are built once per colour and selection.
  assert.equal(
    wedgeStyleFor('255, 95, 135', false),
    wedgeStyleFor('255, 95, 135', false),
  );
  assert.notEqual(
    wedgeStyleFor('255, 95, 135', true),
    wedgeStyleFor('255, 95, 135', false),
  );
  // Selected wedges reuse theirs too; a lookup is keyed by the triple alone.
  assert.equal(
    wedgeStyleFor('255, 95, 135', true),
    wedgeStyleFor('255, 95, 135', true),
  );
  assert.equal(
    wedgeStyleFor('255, 95, 135', true).edge,
    'rgba(255, 95, 135, 0.98)',
  );
});

test('atlas ALPR stems grow and sink one cached sprite at a time, the foot on its ground point', () => {
  const { markers, set, item } = markerHarness({ atlas: ATLAS });
  const sprites = alprAtlasSprites(ATLAS);
  const stems = createAtlasStemAnimator();
  const pitch = (-35 * Math.PI) / 180;
  let ms = 0;
  /** One frame at `height`, as the layer's frame hook draws it. */
  const frame = (height) => {
    ms += 1000 / 60;
    stems.step(height, pitch, ms);
    const redrawn = markers.setAtlasView(stems.units, stems.street);
    markers.flush();
    const drawn = item();
    return {
      redrawn,
      stemPx: (drawn.size[1] - drawn.size[0]) / 2,
      badge: drawn.image === sprites.badge.image,
      drawn,
    };
  };
  const full = (ALPR_ATLAS_WIDTH_PX * 96) / 48;
  // Bilawal's sweep: 8 km range down through 4.4 km and 3.5 km to 1 km and
  // back out to 6 km, as eye heights at 35 degrees, 15 m a frame.
  const heights = [];
  for (let h = 4_600; h >= 570; h -= 15) heights.push(h);
  for (let h = 570; h <= 3_450; h += 15) heights.push(h);
  for (let i = 0; i < 60; i++) frame(4_600);
  let previous = frame(4_600);
  assert.ok(
    previous.stemPx > full * 0.6,
    `standing at 8 km: ${previous.stemPx}`,
  );
  const images = new Set();
  let sawBadge = false;
  for (const height of heights) {
    const now = frame(height);
    assert.ok(
      Math.abs(now.stemPx - previous.stemPx) <=
        (ALPR_ATLAS_WIDTH_PX * ATLAS_STEM_STEP_UNITS) / 48 + 1e-9,
      `one baked length at ${height} m: ${previous.stemPx} -> ${now.stemPx} px`,
    );
    if (now.badge !== previous.badge)
      assert.equal(previous.stemPx, 0, `badge on a flat head (${height} m)`);
    // Centred on the ground point at every length: the foot never moves.
    assert.equal(now.drawn.anchor, 'center');
    assert.equal(now.drawn.pos, previous.drawn.pos);
    assert.equal(now.drawn.rotationMode, now.stemPx > 0 ? 'axis' : undefined);
    if (!now.badge) images.add(now.drawn.image);
    sawBadge ||= now.badge;
    previous = now;
  }
  assert.equal(sawBadge, true, 'the sweep reached the street tier');
  // A bounded ladder of cached sprites, however many frames drew them.
  assert.ok(images.size <= ATLAS_STEM_STEPS + 1, `${images.size} sprites`);
  assert.ok(images.size > 4, 'and several steps, not one pop');
  // A still view redraws nothing.
  for (let i = 0; i < 60; i++) frame(3_450);
  const writes = set.writes;
  for (let i = 0; i < 60; i++) assert.equal(frame(3_450).redrawn, false);
  assert.equal(set.writes, writes);
  assert.equal(stems.animating, false);
});

test('setAtlasView takes a stem length or a named variant, at the nearest baked length', () => {
  const { markers, item } = markerHarness({ atlas: ATLAS });
  const sprites = alprAtlasSprites(ATLAS);
  assert.equal(markers.setAtlasView(96, false), true);
  assert.equal(markers.setAtlasView('full', false), false, 'the same stem');
  markers.flush();
  assert.equal(item().image, sprites.heads.full.image);
  // Between two baked lengths: the nearer one, so a sprite is never baked
  // for an arbitrary length.
  assert.equal(
    markers.setAtlasView(ATLAS_STEM_STEP_UNITS * 3 + 1, false),
    true,
  );
  markers.flush();
  assert.equal(item().image, sprites.head(ATLAS_STEM_STEP_UNITS * 3).image);
  assert.equal(
    markers.setAtlasView(ATLAS_STEM_STEP_UNITS * 3 - 1, false),
    false,
    'the same baked length redraws nothing',
  );
  assert.equal(markers.setAtlasView(0, false), true);
  markers.flush();
  assert.equal(item().image, sprites.heads.none.image);
  assert.equal(item().rotationMode, undefined);
});

test('the first camera into an empty marker set announces it, so stems start from the ground', () => {
  let populated = 0;
  const markers = createAlprMarkerSet({
    atlas: ATLAS,
    onPopulate: () => populated++,
  });
  const drawPort = fakeDrawPort();
  markers.attach(drawPort.icons({ id: 'alpr:atlas:populate' }), {
    gpuLod: true,
  });
  markers.add('alpr:1');
  assert.equal(populated, 1);
  markers.add('alpr:2');
  assert.equal(populated, 1, 'only the first of a set');
  markers.remove(['alpr:1']);
  markers.add('alpr:3');
  assert.equal(populated, 1, 'cameras were still drawn');
  markers.remove(['alpr:2', 'alpr:3']);
  markers.add('alpr:4');
  assert.equal(populated, 2, 'a new set after an empty one');
  markers.clear();
  markers.add('alpr:5');
  assert.equal(populated, 3);
});
