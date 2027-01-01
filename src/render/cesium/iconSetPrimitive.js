/**
 * @module render/cesium/iconSetPrimitive
 * @description Draws an {@link module:iconSet} in a Cesium scene: one instanced quad per
 * row, moved along its segment on the GPU at the set's render time. This replaces a
 * BillboardCollection for large moving fleets, so the CPU writes rows only when their
 * motion or style changes and uploads just the rows it wrote.
 *
 * It reproduces the billboard behaviour the aircraft layers used: pixel size by
 * `width × scale × NearFarScalar(distance)`, screen rotation along the course
 * (`alignedAxis` zero), depth test disabled at any distance (drawn on the near plane),
 * opaque and translucent passes, horizon culling, and per-row picks whose object is
 * `{ id, meta, primitive }` (`primitive.show` hides that one row, as drillPick expects).
 * Rows flagged to recede (the set's `recede`) also take the limb recession
 * (`render/recession.js`), composed with focus.
 *
 * On WebGL 2 each row also reads its extras ({@link module:iconSet}'s
 * `extras`) from a float texture by instance: a screen offset and anchor, a
 * screen rotation or aligned axis (turned as a billboard's), a fade and a
 * display range by distance, and the ground it is clamped to or stands
 * above, taken between the heights under its segment's two ends. On WebGL 1
 * the extras are not drawn (the draw port refuses rows that need them).
 *
 * A row flagged `ICON_VIEWS` draws its frame from one of the set's view
 * sheets (WebGL 2 only, see `data/viewSheet.js`): its first, or its second
 * with `ICON_VIEWS_SECOND`, each a texture of its own with its own layout.
 * A sheet in colour is kept in colour and its views drawn with a white tint;
 * a grey one is kept grey. Until the row's sheet is ready, and for good if
 * it fails, the row draws its fallback from the atlas (held in the near
 * slot), turned along its course, or upright with `ICON_UPRIGHT_FALLBACK`.
 *
 * This module is the one place the icon sets touch Cesium's renderer internals.
 */
import * as Cesium from 'cesium';
import { ICON_SEGMENT_GLSL, SEGMENT_STRIDE } from '../../data/iconSegment.js';
import {
  ICON_SMOOTH_MAX_K_PX,
  ICON_TRUE_SIZE_GLSL,
  wallClockSeconds,
} from '../../data/iconTrueSize.js';
import {
  EXTRA_STRIDE,
  ICON_CULL_HEIGHT_M,
  ICON_CULL_LIFT,
  ICON_EXTRA_TEXELS,
  ICON_GROUND_PLANE,
  ICON_TINT_TO_MODEL,
  ICON_UPRIGHT_FALLBACK,
  ICON_VIEWS,
  ICON_VIEWS_SECOND,
  STYLE_STRIDE,
} from '../../data/iconSet.js';
import {
  addressableIconSlots,
  ATLAS_MAX_LOD,
  iconAtlas,
  MAX_ICON_SLOTS,
  MIN_ICON_SLOTS,
  NEAR_IMAGE_DEVICE_PX,
} from '../../data/iconAtlas.js';
import { recedeFrame, recedeParams } from '../recession.js';
import { EARTH_SHADOW_GLSL } from './earthShadow.js';
import { rawTexture, webglContext } from './internals.js';
import { VIEW_RINGS_MAX, viewUniforms } from '../../data/viewSheet.js';

/** The parameters the uniforms hold while the set does not recede. */
const NO_RECEDE = recedeParams({});

const ATTRIBUTE_LOCATIONS_WEBGL1 = Object.freeze({
  corner: 0,
  seg0: 1,
  seg1: 2,
  seg2: 3,
  seg3: 4,
  seg4: 5,
  seg5: 6,
  style0: 7,
  style1: 8,
  style2: 9,
  color: 10,
  pickColor: 11,
  style3: 12,
});

const ATTRIBUTE_LOCATIONS = Object.freeze({
  ...ATTRIBUTE_LOCATIONS_WEBGL1,
  style4: 13,
});

/**
 * The frame for an eye direction (viewNearest) and a frame's direction and
 * image up (viewFrameAxes), on the row's sheet (viewSheet: 0 or 1).
 * u_viewGrid holds each sheet's columns, rows, ring step in radians and ring
 * count. u_viewRings holds each sheet's frame count and first frame for
 * each ring, two rings per vector, the first sheet's then the second's.
 */
const VIEW_SHEET_GLSL = /* glsl */ `
uniform vec4 u_viewGrid[2];
uniform vec4 u_viewRings[${VIEW_RINGS_MAX}];
int viewSheet = 0;

// A ring's frames and its first frame, from the subject's first cell.
vec2 viewRing(float ring) {
  vec4 pair = u_viewRings[viewSheet * ${VIEW_RINGS_MAX / 2} + int(ring * 0.5)];
  return ring - 2.0 * floor(ring * 0.5) < 0.5 ? pair.xy : pair.zw;
}

// The frame that shows a subject from d (unit, toward the eye, as forward,
// right, up): its ring, its index in the ring, and 1 when it is drawn
// mirrored (the eye on the left side).
vec3 viewNearest(vec3 d) {
  float ring = clamp(
    floor(acos(clamp(d.z, -1.0, 1.0)) / u_viewGrid[viewSheet].z + 0.5),
    0.0, u_viewGrid[viewSheet].w - 1.0);
  float span = viewRing(ring).x - 1.0;
  float side = abs(d.y);
  float bearing = side + abs(d.x) > 0.0 ? atan(side, d.x) : 0.0;
  return vec3(
    ring,
    span > 0.0 ? floor(bearing / 3.141592653589793 * span + 0.5) : 0.0,
    d.y < 0.0 ? 1.0 : 0.0);
}

// The direction a frame shows its subject from (toward the eye, as forward,
// right, up; flip 1 for the left side) and the frame's image up.
void viewFrameAxes(float ring, float index, float flip, out vec3 toEye, out vec3 up) {
  float span = viewRing(ring).x - 1.0;
  float off = ring * u_viewGrid[viewSheet].z;
  float turn = span > 0.0 ? index / span * 3.141592653589793 : 0.0;
  toEye = vec3(
    sin(off) * cos(turn),
    sin(off) * sin(turn) * (1.0 - 2.0 * flip),
    cos(off));
  float k = 1.0 / max(1.0 + toEye.z, 1.0e-6);
  up = vec3(1.0 - toEye.x * toEye.x * k, -toEye.x * toEye.y * k, -toEye.x);
}
`;

/**
 * Reading a view sheet's cells in a fragment shader: `viewCell(second,
 * cell, uv, lod)` is the colour of a cell at `uv` (0..1 across it, v down)
 * and that level of detail, nothing past its edges, from the first sheet
 * (`u_views0` over `u_viewGrid[0]`) or the second (`u_views1`, `second`).
 */
const VIEW_SHEET_FRAGMENT_GLSL = /* glsl */ `
uniform sampler2D u_views0;
uniform sampler2D u_views1;
uniform vec4 u_viewGrid[2];

vec4 viewCell(bool second, float cell, vec2 uv, float lod) {
  vec4 grid = second ? u_viewGrid[1] : u_viewGrid[0];
  float at = floor(cell + 0.5);
  float row = floor((at + 0.5) / grid.x);
  float column = at - row * grid.x;
  vec2 inside = step(vec2(0.0), uv) * step(uv, vec2(1.0));
  vec2 st = (vec2(column, row) + clamp(uv, 0.0, 1.0)) / grid.xy;
  vec4 color = second ? textureLod(u_views1, st, lod) : textureLod(u_views0, st, lod);
  return color * (inside.x * inside.y);
}
`;

const VERTEX_SHADER = /* glsl */ `
in vec2 corner;
in vec4 seg0;
in vec4 seg1;
in vec4 seg2;
in vec4 seg3;
in vec4 seg4;
in vec4 seg5;
in vec4 style0; // width, height, scale, alpha
in vec4 style1; // far image, near image, flags, focus
in vec4 style2; // scale by distance (near, near value, far, far value)
in vec4 style3; // near-image switch (CSS px), pick proxy size (CSS px), depth-test distance
#ifdef ICON_TRUE_SIZE
in vec4 style4; // trueSizeM (m), dissolveT0 (s), dissolveRate (1/s), true-size flags
#endif
in vec4 color;
in vec4 pickColor;
${EARTH_SHADOW_GLSL}
uniform float u_tau;
#ifdef ICON_TRUE_SIZE
uniform float u_wallTime;
#endif
uniform vec3 u_cameraPosition;
uniform vec4 u_horizon; // camera in ellipsoid-scaled space, squared scaled limb distance
uniform vec3 u_cameraRight;
uniform vec3 u_cameraUp;
uniform vec4 u_recession; // limb distance, start ratio, strength, enabled
uniform vec3 u_recessionFloors; // scale, alpha, combined alpha
uniform float u_heightShrink; // icons' shrink with the eye's height
uniform vec4 u_slots[ICON_SLOTS]; // ICON_SLOTS: as many as the context addresses
uniform float u_cull; // 1: hide rows past the ellipsoid's horizon
uniform float u_pickPass; // 1 while drawing for a pick
uniform vec2 u_viewsReady; // each sheet: 1 once loaded
uniform vec2 u_viewsColour; // each sheet: 1 when in colour
#ifdef ICON_EXTRAS
uniform highp sampler2D u_extras; // ICON_EXTRA_TEXELS texels a row, ICON_EXTRA_ROWS rows a line
#endif

out vec2 v_uv;
out vec4 v_color;
out vec4 v_pickColor;
out float v_proxy;
out float v_overDepth; // 1 for a row drawn over depth, on the near plane
out float v_light; // 1 in sunlight, less in Earth's shadow
#ifdef ICON_VIEW_SHEETS
// A view row's frame: its cell in the sheet (v_uv is then this corner's
// place in that cell, not in the atlas), and its far-zoom cross-fade weight
// against the flat fallback glyph (1 = view only, 0..1 = premultiplied blend).
out float v_viewCell;
out float v_viewWeight;
out float v_viewSecond; // 1 for a row on the second sheet
out float v_viewColour; // 1 for a view from a sheet in colour
out vec2 v_glyphUv;
out vec4 v_glyphRect;
#endif

// The row's anchor in clip space before screen offsets, for effects that wrap
// main() (sonar) and must not change geometry or picks.
vec4 iconAnchorClip = vec4(0.0, 0.0, 0.0, -1.0);

${ICON_SEGMENT_GLSL}
${ICON_TRUE_SIZE_GLSL}
#ifdef ICON_VIEW_SHEETS
${VIEW_SHEET_GLSL}

// Where a corner of the quad falls in its cell (0..1, v down). The frame is
// a card at the anchor, square to its own direction (data/viewSheet.js,
// "Between frames").
// axes takes the subject's forward, right and up to the eye's axes; cardHalf
// is the card's half size, in the offset's units.
vec2 viewCardUv(float ring, float index, float flip, mat3 axes, vec3 offset, vec3 ray, vec2 cardHalf) {
  vec3 toEye;
  vec3 up;
  viewFrameAxes(ring, index, flip, toEye, up);
  vec3 normal = axes * toEye;
  vec3 cardUp = axes * up;
  vec3 cardRight = cross(cardUp, normal);
  // The ray meets the card head on, or nearly: never edge on.
  vec3 on = offset - ray * (dot(offset, normal) / min(dot(ray, normal), -0.2));
  vec2 at = vec2(dot(on, cardRight), dot(on, cardUp)) / cardHalf;
  return vec2(0.5 + 0.5 * (flip > 0.5 ? -at.x : at.x), 0.5 - 0.5 * at.y);
}
#endif

bool iconFlag(float flags, float bit) {
  return mod(floor(flags / bit), 2.0) == 1.0;
}

// Raise a near-ground point to at least the cull height (iconSet.cullPoint).
vec3 iconCullPoint(vec3 world) {
  float radius = length(world);
  float height = radius * (1.0 - 1.0 / length(world * czm_ellipsoidInverseRadii));
  return world + world / radius * max(0.0, ${ICON_CULL_HEIGHT_M.toFixed(1)} - height);
}

bool occludedByEllipsoid(vec3 world) {
  vec3 cv = u_horizon.xyz;
  float vh2 = u_horizon.w;
  vec3 vt = world * czm_ellipsoidInverseRadii - cv;
  float vtDotVc = -dot(vt, cv);
  return vh2 < 0.0
    ? vtDotVc > 0.0
    : vtDotVc > vh2 && vtDotVc * vtDotVc / dot(vt, vt) > vh2;
}

void main() {
  v_pickColor = pickColor;
  v_uv = vec2(0.0);
  v_color = vec4(0.0);
  v_proxy = 0.0;
  v_overDepth = 0.0;
  v_light = 1.0;
#ifdef ICON_VIEW_SHEETS
  v_viewCell = -1.0;
  v_viewWeight = 1.0;
  v_viewSecond = 0.0;
  v_viewColour = 0.0;
  v_glyphUv = vec2(0.0);
  v_glyphRect = vec4(0.0);
#endif
  gl_Position = vec4(0.0, 0.0, 2.0, 1.0); // outside the clip volume: not drawn

  float flags = style1.z;
  if (!iconFlag(flags, 1.0)) return;
#ifdef ICON_TRUE_SIZE
  float dissolve = iconDissolveAlpha(u_wallTime, style4.y, style4.z);
  if (dissolve <= 0.001) return;
#else
  float dissolve = 1.0;
#endif

  vec3 rte = iconSegmentPosition(seg0, seg1, seg2, seg3, seg4, seg5, u_tau);
  vec3 world = u_cameraPosition + rte;
#ifdef ICON_EXTRAS
  ivec2 cell = ivec2(
    (gl_InstanceID % ICON_EXTRA_ROWS) * ICON_EXTRA_TEXELS,
    gl_InstanceID / ICON_EXTRA_ROWS
  );
  vec4 extra0 = texelFetch(u_extras, cell, 0); // offset x, y (CSS px, y down), anchor, rotation
  vec4 extra1 = texelFetch(u_extras, cell + ivec2(1, 0), 0); // fade by distance
  vec4 extra2 = texelFetch(u_extras, cell + ivec2(2, 0), 0); // aligned axis, range near
  vec4 extra3 = texelFetch(u_extras, cell + ivec2(3, 0), 0); // range far, ground mode, heights
  if (extra3.y > 0.5) {
    // The ground under it: between the heights under its segment's ends,
    // by how far along from one to the other it is.
    vec3 from = texelFetch(u_extras, cell + ivec2(4, 0), 0).xyz;
    vec3 span = texelFetch(u_extras, cell + ivec2(5, 0), 0).xyz - from;
    float spanSq = dot(span, span);
    float along = spanSq > 0.0 ? clamp(dot(world - from, span) / spanSq, 0.0, 1.0) : 0.0;
    float ground = mix(extra3.z, extra3.w, along);
    vec3 up = czm_geodeticSurfaceNormal(world, vec3(0.0), czm_ellipsoidInverseRadii * czm_ellipsoidInverseRadii);
    float radius = length(world);
    float height = radius * (1.0 - 1.0 / length(world * czm_ellipsoidInverseRadii));
    // Clamped: on the ground; relative: its height above it.
    vec3 lift = up * (extra3.y < 1.5 ? ground - height : ground);
    rte += lift;
    world += lift;
  }
#endif
  vec3 cullPoint = iconFlag(flags, ${ICON_CULL_LIFT.toFixed(1)}) ? iconCullPoint(world) : world;
  if (u_cull > 0.5 && occludedByEllipsoid(cullPoint)) return;

  vec4 positionEC = czm_modelViewRelativeToEye * vec4(rte, 1.0);
  if (positionEC.z >= 0.0) return; // behind the camera
  iconAnchorClip = czm_projection * positionEC;

  float distanceSq = dot(positionEC.xyz, positionEC.xyz);
#ifdef ICON_EXTRAS
  // Out of its display range, or faded to nothing: not drawn.
  if (extra3.x > extra2.w &&
      (distanceSq < extra2.w * extra2.w || distanceSq > extra3.x * extra3.x)) return;
  float fade = extra1.z > extra1.x ? czm_nearFarScalar(extra1, distanceSq) : 1.0;
  if (fade <= 0.0) return;
#endif
  float distanceScale = style2.z > 0.0 ? czm_nearFarScalar(style2, distanceSq) : 1.0;
  float scale = style0.z;
  float alpha = style0.w;
  float focus = clamp(style1.w, 0.0, 1.0);
  if (iconFlag(flags, 4.0)) scale *= u_heightShrink;
  if (iconFlag(flags, 4.0) && u_recession.w > 0.0) {
    float ratio = sqrt(distanceSq) / u_recession.x;
    float t = clamp((ratio - u_recession.y) / (1.0 - u_recession.y), 0.0, 1.0);
    float ease = t * t * (3.0 - 2.0 * t) * u_recession.z;
    scale *= 1.0 + (u_recessionFloors.x - 1.0) * ease;
    alpha *= max(u_recessionFloors.z, focus * (1.0 + (u_recessionFloors.y - 1.0) * ease));
  } else if (iconFlag(flags, 4.0)) {
    alpha *= max(u_recessionFloors.z, focus); // recession off: the floor still holds
  } else {
    alpha *= focus;
  }

  alpha *= dissolve;
  float symScale = scale * distanceScale;
  float mpp = czm_metersPerPixel(positionEC);
  float baseMax = max(style0.x, style0.y);
  float symPx = baseMax * symScale;
#ifdef ICON_TRUE_SIZE
  float trueSizeM = style4.x;
  float truePx = trueSizeM > 0.0 && mpp > 0.0 ? trueSizeM / mpp : 0.0;
  float drawnPx = trueSizeM > 0.0
    ? iconSmoothMax(symPx, truePx, ${ICON_SMOOTH_MAX_K_PX.toFixed(1)})
    : symPx;
#else
  float trueSizeM = 0.0;
  float truePx = 0.0;
  float drawnPx = symPx;
#endif
  float effectiveScale = baseMax > 0.0 ? drawnPx / baseMax : symScale;

  float glyphPx = drawnPx * czm_pixelRatio;
  bool nearImage = style3.x > 0.0
    ? glyphPx / czm_pixelRatio > style3.x
    : glyphPx > ${NEAR_IMAGE_DEVICE_PX.toFixed(1)};
  // A view row's far image is its subject's first cell in the view sheet,
  // its near image the fallback drawn until the sheet is ready, for good
  // if it fails, and at far zoom where tiny views dissolve into crisp glyphs.
  bool views = false;
  bool viewCrossFade = false;
  vec2 viewUv = vec2(0.0);
  vec4 fallbackRect = vec4(0.0);
  float slot = nearImage ? style1.y : style1.x;
  // A view's fallback drawn upright, never along the course.
  bool upright = iconFlag(flags, ${ICON_UPRIGHT_FALLBACK.toFixed(1)});
  if (iconFlag(flags, ${ICON_VIEWS.toFixed(1)})) {
#ifdef ICON_VIEW_SHEETS
    viewSheet = iconFlag(flags, ${ICON_VIEWS_SECOND.toFixed(1)}) ? 1 : 0;
    v_viewSecond = float(viewSheet);
    views = u_viewsReady[viewSheet] > 0.5 && style1.x >= 0.0;
    if (views && style1.y >= 0.0 && style1.y < float(ICON_SLOTS)) {
      vec4 fb = u_slots[int(style1.y)];
      if (fb.z > 0.0) {
        float w = iconViewGlyphWeight(drawnPx);
        if (w <= 0.001) {
          views = false;
        } else if (w < 0.999 && iconFlag(flags, 2.0)) {
          viewCrossFade = true;
          v_viewWeight = w;
          fallbackRect = fb;
        }
      }
    }
#endif
    slot = views ? style1.x : style1.y;
  }
  if (slot < 0.0) return; // no image set
  vec4 rect = vec4(0.0, 0.0, 1.0, 1.0);
  if (!views) {
    if (slot >= float(ICON_SLOTS)) return; // past what this context addresses
    rect = u_slots[int(slot)];
    if (rect.z <= 0.0) return; // image not loaded yet
  }

  vec2 halfSize = style0.xy * (effectiveScale * 0.5) * corner;
  vec2 shift = vec2(0.0);
#ifdef ICON_EXTRAS
  alpha *= fade;
  // Its anchor edge on the position, as a billboard's vertical origin, then
  // its offset: neither turns with it.
  shift = vec2(0.0, extra0.z) * abs(halfSize) + vec2(extra0.x, -extra0.y);
#endif
  // A pick proxy: picked over the larger of it and the drawn icon.
  if (u_pickPass > 0.5 && style3.y > 0.0 && style3.z > 0.0) {
    halfSize = max(abs(halfSize), style3.yz * 0.5) * corner;
    v_proxy = 1.0;
  }
  vec3 courseForward = vec3(0.0);
  vec3 courseUp = vec3(0.0);
  if (iconFlag(flags, 2.0)) {
    float course = radians(iconSegmentCourse(seg3, seg4, seg5, u_tau));
    vec3 up = czm_geodeticSurfaceNormal(world, vec3(0.0), czm_ellipsoidInverseRadii * czm_ellipsoidInverseRadii);
    // East as Cesium's ENU frame builds it; at the poles it uses +y.
    vec2 horizontal = vec2(-world.y, world.x);
    vec3 east = dot(horizontal, horizontal) > 1.0 ? normalize(vec3(horizontal, 0.0)) : vec3(0.0, 1.0, 0.0);
    vec3 north = cross(up, east);
    vec3 forward = east * sin(course) + north * cos(course);
    courseForward = forward;
    courseUp = up;
#ifdef ICON_VIEW_SHEETS
    if (views) {
      // A view lies flat on the ground, forward along its course, and draws
      // the frame nearest the eye's direction. Its quad stays upright on
      // screen; the frame is put on it where its card falls.
      vec3 right = cross(forward, up);
      vec3 toEye = normalize(-rte);
      vec3 frame = viewNearest(
        vec3(dot(toEye, forward), dot(toEye, right), dot(toEye, up)));
      // The subject's axes in the eye's (x right, y up, z back).
      mat3 axes = transpose(mat3(u_cameraRight, u_cameraUp, cross(u_cameraRight, u_cameraUp))) *
        mat3(forward, right, up);
      // During the far-zoom cross-fade against the rotated flat glyph, grow
      // the quad by sqrt(2) so rotated glyph corners never clip, while
      // keeping the view card at its unexpanded size.
      if (viewCrossFade && v_proxy <= 0.5) {
        halfSize *= 1.41421356;
        float dx = dot(forward, u_cameraRight);
        float dy = -dot(forward, u_cameraUp);
        float c = 1.0;
        float s = 0.0;
        if (!upright && dx * dx + dy * dy >= 6.25e-8) {
          float rot = atan(-dx, -dy);
          c = cos(rot);
          s = sin(rot);
        }
        vec2 glyphHalf = max(style0.xy * (effectiveScale * 0.5), vec2(1.0e-4));
        vec2 gPx = mat2(c, -s, s, c) * (corner * glyphHalf * 1.41421356);
        vec2 gCorner = gPx / glyphHalf;
        v_glyphUv = vec2(gCorner.x * 0.5 + 0.5, 0.5 - gCorner.y * 0.5);
        v_glyphRect = fallbackRect;
      }
      // The corner on the plane square to the eye's ray, so an off-centre
      // card is not stretched by the field of view.
      vec3 ray = normalize(positionEC.xyz);
      vec3 turned = vec3(0.0, 0.0, 1.0) - ray;
      vec3 offset =
        (vec3(1.0, 0.0, 0.0) + turned * (ray.x / turned.z)) * halfSize.x +
        (vec3(0.0, 1.0, 0.0) + turned * (ray.y / turned.z)) * halfSize.y;
      viewUv = viewCardUv(
        frame.x, frame.y, frame.z, axes, offset, ray,
        style0.xy * (effectiveScale * 0.5));
      v_viewCell = slot + viewRing(frame.x).y + frame.y;
    } else
#endif
    {
      float dx = dot(forward, u_cameraRight);
      float dy = -dot(forward, u_cameraUp);
      // Heading into or out of the screen: no stable direction, stay upright
      // (screenProjectedRotation's 0.5 m of a 2 km probe). An upright
      // fallback never turns.
      if (!upright && dx * dx + dy * dy >= 6.25e-8) {
        float rotation = atan(-dx, -dy);
        float c = cos(rotation);
        float s = sin(rotation);
        halfSize = mat2(c, s, -s, c) * halfSize;
      }
    }
  }
#ifdef ICON_EXTRAS
  else {
    // Turned by its rotation, and its up along the axis as it projects on
    // screen at this position, perspective included: the anchor and a point
    // up the axis are both projected, as the stub renderer and a canvas
    // drawing the same item do, so all three lean alike.
    float angle = extra0.w;
    if (dot(extra2.xyz, extra2.xyz) > 0.0) {
      vec3 axisEC = (czm_modelView3D * vec4(extra2.xyz, 0.0)).xyz;
      // A short step up the axis, scaled with distance to stay well resolved.
      vec4 tipClip = czm_projection *
        vec4(positionEC.xyz + axisEC * max(1.0, 0.02 * -positionEC.z), 1.0);
      if (tipClip.w > 0.0) {
        vec2 lean = (tipClip.xy / tipClip.w - iconAnchorClip.xy / iconAnchorClip.w) *
          czm_viewport.zw;
        if (dot(lean, lean) > 0.0) angle += atan(-lean.x, lean.y);
      }
    }
    if (angle != 0.0) {
      float c = cos(angle);
      float s = sin(angle);
      halfSize = mat2(c, s, -s, c) * halfSize;
    }
  }
#endif
  vec3 worldOffsetEC = vec3((halfSize + shift) * mpp, 0.0);
#ifdef ICON_TRUE_SIZE
  if (v_proxy <= 0.5 && !views && !upright && iconFlag(flags, 2.0) && trueSizeM > 0.0 && iconFlag(style4.w, ${ICON_GROUND_PLANE.toFixed(1)})) {
    float planeW = iconTrueSizeTintMix(symPx, truePx, ${ICON_SMOOTH_MAX_K_PX.toFixed(1)});
    if (planeW > 0.0) {
      vec3 planeRight = cross(courseForward, courseUp);
      vec2 halfM = (style0.xy * (effectiveScale * 0.5)) * mpp;
      vec3 planeWorld = planeRight * (corner.x * halfM.x) + courseForward * (corner.y * halfM.y);
      vec3 planeEC = (czm_modelViewRelativeToEye * vec4(planeWorld, 0.0)).xyz + vec3(shift * mpp, 0.0);
      worldOffsetEC = mix(worldOffsetEC, planeEC, planeW);
    }
  }
#endif
  positionEC.xyz += worldOffsetEC;
  gl_Position = czm_projection * positionEC;

#ifdef LOG_DEPTH
  czm_vertexLogDepth();
#endif
  // Depth test disabled within the row's distance (by default at any
  // distance): draw on the near plane, as a billboard does inside its
  // disableDepthTestDistance.
  float zclip = gl_Position.z / gl_Position.w;
  bool overDepth = style3.w >= 1.0e30 || // ICON_ALWAYS_OVER_DEPTH
    distanceSq < style3.w * style3.w;
  if (overDepth && zclip >= -1.0 && zclip <= 1.0) {
    gl_Position.z = -gl_Position.w;
    // With a log depth buffer the fragment shader writes the near plane's
    // depth itself.
    v_overDepth = 1.0;
  }

  v_uv = views
    ? viewUv
    : mix(rect.xy, rect.zw, vec2(corner.x * 0.5 + 0.5, 0.5 - corner.y * 0.5));
  vec3 tintRgb = color.rgb;
#ifdef ICON_VIEW_SHEETS
  // A sheet in colour draws its views in their own colours: the fragment
  // shader leaves the tint off them, not off the glyph they fade with.
  v_viewColour = views && u_viewsColour[viewSheet] > 0.5 ? 1.0 : 0.0;
#endif
#ifdef ICON_TRUE_SIZE
  if (trueSizeM > 0.0 && iconFlag(style4.w, ${ICON_TINT_TO_MODEL.toFixed(1)})) {
    float tintMix = iconTrueSizeTintMix(symPx, truePx, ${ICON_SMOOTH_MAX_K_PX.toFixed(1)});
    tintRgb = mix(tintRgb, vec3(1.0), tintMix);
  }
#endif
  v_color = vec4(tintRgb, color.a * alpha);
  v_light = earthShadowLight(world);
}
`;

const FRAGMENT_SHADER = /* glsl */ `
uniform sampler2D u_atlas;
uniform float u_setAlpha;
#ifdef ICON_GLOBE_DEPTH
uniform float u_surfaceDepth;
uniform float u_overDepthBias;
#endif
#ifdef ICON_VIEW_SHEETS
${VIEW_SHEET_FRAGMENT_GLSL}
in float v_viewCell;
in float v_viewWeight;
in float v_viewSecond;
in float v_viewColour;
in vec2 v_glyphUv;
in vec4 v_glyphRect;
#endif

in vec2 v_uv;
in vec4 v_color;
in vec4 v_pickColor;
in float v_proxy;
in float v_overDepth;
in float v_light;

// Filter the atlas premultiplied, but gamma correction and the draw
// commands' source-alpha blend both take straight colour.
vec4 straightColor(vec4 pm) {
  return vec4(pm.rgb / max(pm.a, 1.0e-5), pm.a);
}

void main() {
  vec4 color = straightColor(texture(u_atlas, v_uv));
  vec4 itemTint = czm_gammaCorrect(v_color);
  // Whether color already wears its tint (a view from a sheet in colour).
  bool tinted = false;
#ifdef ICON_VIEW_SHEETS
  // Compute texture derivatives before branching: WebGL requires uniform flow.
  bool second = v_viewSecond > 0.5;
  float sheetPx = float(second ? textureSize(u_views1, 0).x : textureSize(u_views0, 0).x);
  vec2 texels = v_uv * (sheetPx / max(second ? u_viewGrid[1].x : u_viewGrid[0].x, 1.0));
  float lod = log2(max(max(length(dFdx(texels)), length(dFdy(texels))), 1.0e-6));
  vec2 gUv = mix(v_glyphRect.xy, v_glyphRect.zw, clamp(v_glyphUv, 0.0, 1.0));
  // Clamp the lookup, not its footprint, at a rotated glyph's edges.
  vec2 gSpan = v_glyphRect.zw - v_glyphRect.xy;
  vec2 gDx = dFdx(v_glyphUv) * gSpan;
  vec2 gDy = dFdy(v_glyphUv) * gSpan;
  if (v_viewCell >= 0.0) {
    // A view from a sheet in colour keeps its own colours (a white tint);
    // the fallback glyph it fades with keeps the item's tint.
    bool colourView = v_viewColour > 0.5;
    vec4 viewColor = viewCell(second, v_viewCell, v_uv, lod);
    if (colourView) viewColor = czm_gammaCorrect(viewColor);
    if (v_viewWeight < 0.999) {
      vec2 gIn = step(vec2(0.0), v_glyphUv) * step(v_glyphUv, vec2(1.0));
      vec4 pmG = textureGrad(u_atlas, gUv, gDx, gDy) * (gIn.x * gIn.y);
      if (colourView) {
        vec4 glyphColor = czm_gammaCorrect(straightColor(pmG));
        pmG.rgb = glyphColor.rgb * itemTint.rgb * pmG.a;
      }
      vec4 pmV = vec4(viewColor.rgb * viewColor.a, viewColor.a);
      color = straightColor(mix(pmG, pmV, v_viewWeight));
    } else {
      color = viewColor;
    }
    tinted = colourView;
  }
#endif
  if (!tinted) {
    color = czm_gammaCorrect(color);
    color.rgb *= itemTint.rgb;
  }
  color.a *= itemTint.a * u_setAlpha;
  color.rgb *= v_light;
  // A pick proxy is picked wherever it covers, drawn or not.
  if (v_proxy > 0.5) color = vec4(1.0);
  if (color.a < 0.005) discard;
#ifdef OPAQUE
  if (color.a < 0.995) discard;
#elif defined(TRANSLUCENT)
  if (color.a >= 0.995) discard;
#endif
#ifdef ICON_PICK_OUTPUT
  out_FragColor = v_pickColor;
#else
  out_FragColor = color;
#endif
#ifdef LOG_DEPTH
  // Reject rows outside the active camera frustum before applying overDepth.
  // czm_vertexLogDepth clamps gl_Position.z into [-w, +w] so distant rows
  // reach the fragment shader; without this frustum gate (matching Cesium's
  // writeLogDepth cutoff), an over-depth sprite outside the near frustum
  // draws over closer 3D geometry.
  if (
    v_depthFromNearPlusOne <= 0.9999999 ||
    v_depthFromNearPlusOne > czm_farDepthFromNearPlusOne
  ) {
    discard;
  }
  if (v_overDepth > 0.5) {
#ifdef ICON_GLOBE_DEPTH
    if (u_surfaceDepth > 0.5) {
      // Surface sprite sets (drawOrder < 0) test against terrain and 3D-tile
      // depth (czm_globeDepthTexture) with depthMask: false in both render and
      // pick passes, so closer 3D stations, orbital satellites and
      // drawOrder >= 0 overlays stay in front, PickDepth / pickPosition never
      // sees an icon (even immediately after scene.pick), and ascending host
      // order makes render and pick agree on every pixel over terrain or sky.
      float gev_own =
        log2(v_depthFromNearPlusOne) * czm_oneOverLog2FarDepthFromNearPlusOne;
      float gev_globe = czm_unpackDepth(
        texture(
          czm_globeDepthTexture,
          (gl_FragCoord.xy - czm_viewport.xy) / czm_viewport.zw
        )
      );
      float gev_target = gev_globe > 0.0 ? min(gev_own, gev_globe) : gev_own;
      gl_FragDepth = clamp(gev_target - u_overDepthBias, 1.0e-5, 1.0);
    } else {
      gl_FragDepth = 0.0;
    }
#else
    gl_FragDepth = 0.0;
#endif
  } else {
    czm_writeLogDepth(v_depthFromNearPlusOne);
  }
#endif
}
`;

/** The coarsest mip level a whole view sheet is sampled at (half-size cells); a half-size copy keeps level 0 only. */
const VIEW_SHEET_MAX_LOD = 1;
/** How long a view sheet's download may go without a byte before it fails. */
const VIEW_SHEET_IDLE_MS = 60000;
/** Maximum download size for a view sheet (the shipped one is 3.3 MB). */
const VIEW_SHEET_MAX_BYTES = 64 * 2 ** 20;

const TRILINEAR_SAMPLER = new Cesium.Sampler({
  wrapS: Cesium.TextureWrap.CLAMP_TO_EDGE,
  wrapT: Cesium.TextureWrap.CLAMP_TO_EDGE,
  minificationFilter: Cesium.TextureMinificationFilter.LINEAR_MIPMAP_LINEAR,
  magnificationFilter: Cesium.TextureMagnificationFilter.LINEAR,
});

// Cap both generation and sampling before making any level that could
// combine neighbouring cells.
function setMipLevels(gl, texture, maxLevel) {
  gl.bindTexture(gl.TEXTURE_2D, rawTexture(texture));
  try {
    gl.texParameteri(gl.TEXTURE_2D, gl.TEXTURE_MAX_LEVEL, maxLevel);
    gl.texParameterf(gl.TEXTURE_2D, gl.TEXTURE_MAX_LOD, maxLevel);
  } finally {
    gl.bindTexture(gl.TEXTURE_2D, null);
  }
  if (maxLevel > 0) texture.generateMipmap();
}

/** Each context's ref-counted view sheet textures, by layout size, whole or half, URL and grey or colour. */
const sheetTextures = new WeakMap();

// Atlas textures shared by sets drawing the same version in a context.
const atlasTextures = new WeakMap();

// Primitives currently holding an atlas GPU texture across all contexts.
const activeAtlasPrimitives = new Set();

/**
 * Let the atlas's backing canvas go once no primitive needs it: every one
 * holding an atlas texture holds the atlas's current version (or none holds
 * one). The pixels are on the GPU then; the canvas is drawn again, the same,
 * only when the atlas changes or a context without the current version's
 * texture needs one.
 */
function releaseUploadedAtlas() {
  const version = iconAtlas.version;
  for (const primitive of activeAtlasPrimitives)
    if (primitive._atlasVersion !== version) return;
  iconAtlas.releaseCanvas();
}

/** Destroy a Cesium GPU resource once, tolerating already-destroyed handles. */
function destroyResource(resource) {
  if (resource && !resource.isDestroyed?.()) resource.destroy();
}

/**
 * Release one primitive's hold on a view sheet entry. When the last active
 * holder releases it, abort any in-flight fetch/decode, destroy its WebGL
 * texture immediately, and evict it from the context's cache.
 */
function releaseViewSheet(entry, user) {
  if (!entry?.users) return;
  entry.users.delete(user);
  if (entry.users.size > 0) return;
  entry.released = true;
  entry.controller?.abort();
  entry.controller = null;
  destroyResource(entry.texture);
  entry.texture = null;
  entry.listeners?.clear();
  const byUrl = entry.context ? sheetTextures.get(entry.context) : null;
  if (byUrl?.get(entry.key) === entry) byUrl.delete(entry.key);
}

/**
 * Acquire a demand-loaded, ref-counted view sheet texture for `user`.
 * Fetches, decodes and uploads asynchronously (grey + alpha, or RGBA when
 * `sheet.colour` is true), keeping mip levels 0 through `VIEW_SHEET_MAX_LOD`
 * only while at least one active primitive holds a reference. Releasing the
 * last holder aborts any in-flight load and destroys the GPU texture.
 * A sheet's half-size copy (`sheet.half`: its URL is the copy's) is checked
 * against its layout at half size and kept at mip level 0 only: that level
 * is as detailed as a whole sheet's level 1, and its own level 1 would blend
 * neighbouring cells across their border. An image of any other size than
 * its layout says fails. The shader reads the sheet's size from
 * `textureSize`, not `cellPx`, so either size draws.
 */
function acquireViewSheet(context, sheet, user) {
  let byUrl = sheetTextures.get(context);
  if (!byUrl) sheetTextures.set(context, (byUrl = new Map()));
  const url = sheet.image;
  const colour = sheet.colour === true;
  const { columns, rows, cellPx } = sheet.layout;
  const fullWidth = columns * cellPx;
  const fullHeight = rows * cellPx;
  const half = sheet.half === true;
  const width = half ? fullWidth / 2 : fullWidth;
  const height = half ? fullHeight / 2 : fullHeight;
  // A half-size copy keeps mip level 0 only, so it is its own texture even
  // where a whole sheet of the same URL and size is drawn.
  const key = `${width}×${height} ${half ? 'half ' : ''}${colour ? 'colour ' : ''}${url}`;
  const cached = byUrl.get(key);
  if (cached && !cached.released) {
    cached.users.add(user);
    return cached;
  }
  const entry = {
    key,
    context,
    state: 'loading',
    texture: null,
    listeners: new Set(),
    users: new Set([user]),
    controller: null,
    released: false,
  };
  byUrl.set(key, entry);
  const settle = (state) => {
    if (entry.released) return;
    entry.state = state;
    const listeners = [...entry.listeners];
    entry.listeners.clear();
    for (const listener of listeners) listener();
  };
  if (typeof fetch !== 'function' || typeof createImageBitmap !== 'function') {
    settle('failed');
    return entry;
  }
  async function load() {
    const controller = new AbortController();
    entry.controller = controller;
    let idle;
    let stalled = false;
    const wait = () => {
      clearTimeout(idle);
      idle = setTimeout(() => {
        stalled = true;
        controller.abort();
      }, VIEW_SHEET_IDLE_MS);
    };
    let blob;
    try {
      wait();
      const response = await fetch(url, { signal: controller.signal });
      if (entry.released) return;
      if (!response.ok) throw new Error(`HTTP ${response.status}`);
      const reader = response.body.getReader();
      const chunks = [];
      let bytes = 0;
      for (;;) {
        wait();
        const { done, value } = await reader.read();
        if (entry.released) {
          reader.cancel().catch(() => {});
          return;
        }
        if (done) break;
        bytes += value.byteLength;
        if (bytes > VIEW_SHEET_MAX_BYTES)
          throw new Error(`over ${VIEW_SHEET_MAX_BYTES / 2 ** 20} MiB`);
        chunks.push(value);
      }
      blob = new Blob(chunks, {
        type: response.headers.get('Content-Type') ?? '',
      });
    } catch (error) {
      controller.abort(); // stops a body still arriving
      if (entry.released) return;
      throw stalled
        ? new Error(`no data for ${VIEW_SHEET_IDLE_MS / 1000} s`)
        : error;
    } finally {
      clearTimeout(idle);
      if (entry.controller === controller) entry.controller = null;
    }
    if (entry.released || context.isDestroyed?.()) return;
    const bitmap = await createImageBitmap(blob, {
      premultiplyAlpha: 'none',
      colorSpaceConversion: 'none',
    });
    try {
      if (entry.released || context.isDestroyed?.()) return;
      if (bitmap.width !== width || bitmap.height !== height)
        throw new Error(
          `Image is ${bitmap.width}×${bitmap.height} px, expected ${width}×${height}`,
        );
      const gl = webglContext({ context });
      if (!gl || gl.isContextLost?.()) return;
      const limit = gl.getParameter(gl.MAX_TEXTURE_SIZE);
      if (Math.max(width, height) > limit)
        throw new Error(
          `View sheet is larger than this context's textures (${limit} px)`,
        );
      const texture = new Cesium.Texture({
        context,
        source: bitmap,
        pixelFormat: colour
          ? Cesium.PixelFormat.RGBA
          : Cesium.PixelFormat.LUMINANCE_ALPHA,
        flipY: false,
        sampler: TRILINEAR_SAMPLER,
      });
      try {
        if (entry.released || context.isDestroyed?.()) {
          destroyResource(texture);
          return;
        }
        setMipLevels(gl, texture, half ? 0 : VIEW_SHEET_MAX_LOD);
        entry.texture = texture;
      } catch (error) {
        destroyResource(texture);
        throw error;
      }
    } finally {
      bitmap.close();
    }
    settle('ready');
  }
  load().catch((error) => {
    if (entry.released) return;
    const shown = String(url).split(/[?#]/, 1)[0];
    console.warn(
      `[iconSetPrimitive] View sheet failed to load: ${shown} (${error.message})`,
    );
    settle('failed');
  });
  return entry;
}

/**
 * How many atlas slots the icon shader addresses on `context`: as many as
 * the vertex uniform limit leaves room for (Cesium's ContextLimits, which
 * the last context created sets: the app draws in one); all of them with no
 * context (a test's scene).
 * @param {object} [context] A Cesium Context.
 */
export function contextIconSlots(context) {
  if (!context) return MAX_ICON_SLOTS;
  return addressableIconSlots(Cesium.ContextLimits.maximumVertexUniformVectors);
}

/** Rows a line of the extras texture holds. */
const ICON_EXTRA_ROWS = 256;

const SEGMENT_BYTES = SEGMENT_STRIDE * 4;
const STYLE_BYTES = STYLE_STRIDE * 4;
const EARTH_BOUNDS = new Cesium.BoundingSphere(
  Cesium.Cartesian3.ZERO,
  6_500_000,
);
const EARTH_BOUNDS_RADIUS_SQ = EARTH_BOUNDS.radius * EARTH_BOUNDS.radius;
const DEFAULT_ORBITAL_RADIAL_PADDING_PX = 20;

/**
 * Small log-depth bias subtracted from an over-depth surface icon's depth so it
 * clears terrain and 3D-tile noise while staying behind closer 3D models and
 * orbital satellites, and preserves `SetSpec.drawOrder` stacking (a higher
 * `drawOrder` gets a slightly larger bias and therefore a smaller depth).
 * @param {number} [drawOrder=0]
 * @returns {number}
 */
export function overDepthBias(drawOrder = 0) {
  const rank = Math.min(32, Math.max(1, drawOrder + 24));
  return rank * 1.5e-6;
}

/**
 * @param {{ set: object, renderTime: (frameState: object) => Cesium.JulianDate,
 *   requestRender?: () => void, cull?: () => boolean,
 *   positionBoundsPaddingPx?: () => number|undefined,
 *   radialBoundsPaddingPx?: () => number|undefined,
 *   maxRadiusSquared?: () => number,
 *   translucent?: () => boolean, drawOrder?: () => number,
 *   pickObject?: (id: string, set: object, primitive: object) => object }} options
 *   `renderTime` gives the instant to draw at (the layer's delayed clock), from
 *   the frame being drawn. `requestRender` asks for a frame when the atlas packs
 *   a newly loaded image, for a layer that does not render continuously.
 *   `cull` says whether rows past the ellipsoid's horizon are hidden (by
 *   default always). `translucent` says whether every row is drawn in one
 *   alpha-blended pass in the opaque pass, in row order, the last on top, as
 *   Cesium's `BlendOption.TRANSLUCENT` billboards are, in place of an opaque
 *   pass and a translucent one (by default never). `drawOrder` gives the set's
 *   `SetSpec.drawOrder` so over-depth layers keep their stacking order against
 *   the surface depth texture. `pickObject` builds a row's pick object around the
 *   `primitive` drill picks hide it by (by default `{ id, iconSet, meta,
 *   primitive }`). `views` gives the view sheet the set's view rows draw from
 *   (`{image, layout}`, `layout` as `viewLayout` returns; null: none),
 *   the same object until the sheet changes.
 */
/**
 * A row as its pick sees it (`primitive`): its id, and whether it shows, read
 * and written on the set by id. A class, so the accessors are shared: a set
 * of tens of thousands of rows made a getter and a setter for each.
 */
class RowFacade {
  constructor(set, id) {
    this._iconSet = set;
    this.id = id;
  }

  get show() {
    const at = this._iconSet.row(this.id);
    return at >= 0 && this._iconSet.shown(at);
  }

  set show(value) {
    const at = this._iconSet.row(this.id);
    if (at >= 0) this._iconSet.setShown(at, value);
  }
}

/**
 * A row's pick object when the set's owner gives none: its id, the set that
 * drew it (ownership for layers whose row ids are upstream ids a sibling may
 * share), its `meta` as the row now has it, and its row (`primitive`).
 */
class RowPick {
  constructor(id, set, facade) {
    this.id = id;
    this.iconSet = set;
    this.primitive = facade;
  }

  get meta() {
    const at = this.iconSet.row(this.id);
    return at >= 0 ? this.iconSet.metaAt(at) : undefined;
  }
}

export class IconSetPrimitive {
  constructor({
    set,
    renderTime,
    requestRender,
    cull,
    positionBoundsPaddingPx,
    radialBoundsPaddingPx,
    maxRadiusSquared,
    recede,
    translucent,
    blend,
    drawOrder,
    earthShadow,
    pickObject,
    views,
    alpha,
    wallTime = null,
  }) {
    this.set = set;
    this.renderTime = renderTime;
    // The set's own wall clock (epoch ms; not finite: the page's), which
    // dissolves run on.
    this._wallMs = wallTime;
    this._requestRender = requestRender ?? null;
    this._onViewSheet = () => {
      if (!this._destroyed) this._requestRender?.();
    };
    this._onAtlasChange = () => {
      if (this._destroyed) return;
      if (!this._show || !this.set.show || this.set.count === 0) {
        this._releaseAtlas();
        return;
      }
      this._requestRender?.();
    };
    // The set's view sheets (`views(index)`, first and second): what each
    // was last read as, its texture's entry and its layout as uniforms.
    this._views = views ?? (() => null);
    this._viewsFrom = [null, null];
    this._viewEntry = [null, null];
    this._viewTokens = [{}, {}];
    this._viewGrid = [new Cesium.Cartesian4(), new Cesium.Cartesian4()];
    this._viewRings = Array.from(
      { length: VIEW_RINGS_MAX },
      () => new Cesium.Cartesian4(),
    );
    this._viewsReady = new Cesium.Cartesian2();
    this._viewsColour = new Cesium.Cartesian2();
    this._blank = null;
    this._cull = cull ?? (() => true);
    this._positionBoundsPaddingPx = positionBoundsPaddingPx;
    this._radialBoundsPaddingPx = radialBoundsPaddingPx;
    this._maxRadiusSquared = maxRadiusSquared;
    this._positionBounds = new Cesium.BoundingSphere();
    this._radialBounds = new Cesium.BoundingSphere(
      Cesium.Cartesian3.ZERO,
      EARTH_BOUNDS.radius,
    );
    this._rowBounds = new Cesium.BoundingSphere();
    // The set's `recede`, and the parameters last made from it.
    this._recede = recede ?? (() => null);
    this._recedeFrom = undefined;
    this._recedeResolved = null;
    this._recedeFrame = { active: false, limbM: 1, strength: 0, shrink: 1 };
    this._translucent = translucent ?? (() => false);
    this._blend = blend ?? (() => undefined);
    this._drawOrder = drawOrder ?? (() => 0);
    this._earthShadow = earthShadow ?? (() => 0);
    this._pickObject = pickObject ?? null;
    this.alpha = 1;
    this._alpha = alpha ?? (() => this.alpha);
    this._setAlpha = 1;
    this._pickPass = 0;
    this._hasDepthTexture = false;
    this._surfaceActive = false;
    this._surfaceDepth = 0;
    this._overDepthBias = overDepthBias(0);
    this._stopAtlasListener = iconAtlas.onChange(this._onAtlasChange);
    this._show = true;
    this._tau = 0;
    this._wallTime = 0;
    this._generation = -1;
    this._buffers = null;
    this._vertexArray = null;
    this._pickColors = null;
    this._programs = null;
    this._commands = null;
    this._singleCommand = null;
    this._surfaceCommand = null;
    this._surfacePickCommand = null;
    this._texture = null;
    // The rows' extras, on WebGL 2 (null until allocated, and on WebGL 1).
    this._extras = null;
    this._extrasLine = null;
    this._atlasEntry = null;
    this._atlasContext = null;
    this._atlasVersion = -1;
    this._slots = Array.from(
      { length: MAX_ICON_SLOTS },
      () => new Cesium.Cartesian4(),
    );
    // The slots the shader addresses: as many as its uniforms (set with its
    // program).
    this._slotCount = MIN_ICON_SLOTS;
    this._slotUniform = this._slots.slice(0, this._slotCount);
    this._warnedSlots = false;
    this._horizon = new Cesium.Cartesian4();
    this._cameraPosition = new Cesium.Cartesian3();
    this._cameraRight = new Cesium.Cartesian3();
    this._cameraUp = new Cesium.Cartesian3();
    this._recession = new Cesium.Cartesian4();
    this._recessionFloors = new Cesium.Cartesian3();
    this._destroyed = false;
    set.onRelease = (handle) => destroyResource(handle?.pickId);
    const primitive = this;
    this._uniforms = {
      u_tau: () => primitive._tau,
      u_wallTime: () => primitive._wallTime,
      u_cameraPosition: () => primitive._cameraPosition,
      u_horizon: () => primitive._horizon,
      u_cameraRight: () => primitive._cameraRight,
      u_cameraUp: () => primitive._cameraUp,
      u_recession: () => primitive._recession,
      u_recessionFloors: () => primitive._recessionFloors,
      u_heightShrink: () => primitive._recedeFrame.shrink ?? 1,
      u_slots: () => primitive._slotUniform,
      u_atlas: () => primitive._texture ?? primitive._blank,
      u_views0: () => primitive._viewEntry[0]?.texture ?? primitive._blank,
      u_views1: () => primitive._viewEntry[1]?.texture ?? primitive._blank,
      u_viewsReady: () => primitive._viewsReady,
      u_viewsColour: () => primitive._viewsColour,
      u_viewGrid: () => primitive._viewGrid,
      u_viewRings: () => primitive._viewRings,
      u_extras: () => primitive._extras,
      u_cull: () => (primitive._cull() ? 1 : 0),
      u_pickPass: () => primitive._pickPass,
      u_surfaceDepth: () => primitive._surfaceDepth,
      u_overDepthBias: () => primitive._overDepthBias,
      u_setAlpha: () => primitive._setAlpha,
      u_earthShadow: () => primitive._earthShadow(),
    };
  }

  get show() {
    return this._show;
  }

  set show(value) {
    this._show = Boolean(value);
  }

  update(frameState) {
    const set = this.set;
    // Icons are screen overlays, not world surfaces: they stay out of the
    // offscreen ray picks behind pickFromRay and sampleHeight and out of
    // depth-only picks (pickPosition / wheel zoom), so ground probes and the
    // zoom controller always land on the underlying surface, never on an icon.
    // Check passes BEFORE hidden/empty resource release so synchronous
    // height-query hides (`query.js` setting `host.show = false` for an
    // offscreen pass and restoring it in the same tick) never tear down
    // textures, VAOs, or fleet view sheets.
    if (
      (!frameState.passes.render && !frameState.passes.pick) ||
      frameState.passes.depth ||
      frameState.passes.offscreen
    )
      return;
    if (!this._show || !set.show) {
      if (frameState.passes.render) this._releaseGpuResources();
      return;
    }
    if (set.count === 0) {
      if (frameState.passes.render) this._releaseGpuResources();
      return;
    }
    const rawAlpha = this._alpha();
    const setAlpha = Number.isFinite(rawAlpha)
      ? Math.max(0, Math.min(1, rawAlpha))
      : 1;
    this._setAlpha = setAlpha;
    if (setAlpha <= 0.004 && !frameState.passes.pick) return;
    const context = frameState.context;
    this._syncAtlas(context);
    this._syncViews(context);
    // Nothing to draw from yet: no atlas image packed, no view sheet.
    if (!this._texture && !this._viewEntry[0] && !this._viewEntry[1]) return;
    this._blank = context.defaultTexture;
    // Read by the vertex shader for pick proxies (`v_proxy`) right after update.
    this._pickPass = frameState.passes.pick ? 1 : 0;
    const drawOrder = this._drawOrder();
    const blend = this._blend();
    this._hasDepthTexture = Boolean(context?.depthTexture);
    const surfaceSet =
      this._hasDepthTexture &&
      Boolean(frameState.useLogDepth) &&
      drawOrder < 0 &&
      blend !== 'opaque' &&
      blend !== 'additive';
    this._surfaceActive = surfaceSet;
    this._surfaceDepth =
      surfaceSet && frameState.mode === Cesium.SceneMode.SCENE3D ? 1 : 0;
    this._overDepthBias = overDepthBias(drawOrder);
    const renderTime = this.renderTime(frameState);
    set.rebase(renderTime);
    if (this._generation !== set.generation) this._allocate(context);
    this._upload(context);

    this._tau = set.seconds(renderTime);
    const ownWallMs = this._wallMs ? this._wallMs() : Number.NaN;
    this._wallTime = wallClockSeconds(
      Number.isFinite(ownWallMs) ? ownWallMs : Date.now(),
    );
    if (frameState.passes.render && this._wallTime < set.dissolveUntil)
      this._requestRender?.();
    this._syncCamera(frameState);
    if (!this._programs) this._createCommands(context);
    if (iconAtlas.size > this._slotCount && !this._warnedSlots) {
      this._warnedSlots = true;
      console.warn(
        `[iconSetPrimitive] This context addresses ${this._slotCount} icon images; the atlas holds ${iconAtlas.size}, and rows drawing the rest draw nothing`,
      );
    }
    // When fading the whole set (`setAlpha < 0.995`) on a render pass, every
    // fragment has alpha < 0.995: draw only the depthMask:false translucent
    // command so opaque sprites fade smoothly without writing depth holes or
    // running a wasted opaque pass.
    const commands = surfaceSet
      ? [
          frameState.passes.pick
            ? this._surfacePickCommand
            : this._surfaceCommand,
        ]
      : setAlpha < 0.995 && !frameState.passes.pick
        ? [this._commands[1]]
        : this._translucent()
          ? [this._singleCommand]
          : this._commands;
    const bounds = this._drawBounds(frameState);
    for (const command of commands) {
      command.boundingVolume = bounds;
      command.instanceCount = set.count;
      frameState.commandList.push(command);
    }
  }

  /** The volume Cesium culls and uses to assign this set to its depth frustums. */
  _drawBounds({ camera, context }) {
    const padding = this._positionBoundsPaddingPx?.();
    if (Number.isFinite(padding)) {
      const row = this._rowBounds;
      for (let i = 0; i < this.set.count; i++) {
        this.set.position(i, this._tau, row.center);
        row.radius = 0;
        const mpp = camera.getPixelSize(
          row,
          context.drawingBufferWidth,
          context.drawingBufferHeight,
        );
        // Include quads grazing the frustum edge and leave depth rounding room for a single anchor.
        row.radius = 1 + mpp * Math.max(0, padding);
        if (i === 0) Cesium.BoundingSphere.clone(row, this._positionBounds);
        else
          Cesium.BoundingSphere.union(
            this._positionBounds,
            row,
            this._positionBounds,
          );
      }
      return this._positionBounds;
    }
    const radialPadding = this._radialBoundsPaddingPx?.();
    const rawR2 = this._maxRadiusSquared?.() ?? 0;
    const effectiveRadialPadding = Number.isFinite(radialPadding)
      ? radialPadding
      : rawR2 > EARTH_BOUNDS_RADIUS_SQ
        ? DEFAULT_ORBITAL_RADIAL_PADDING_PX
        : Number.NaN;
    if (Number.isFinite(effectiveRadialPadding)) {
      const maxR = Number.isFinite(rawR2) && rawR2 > 0 ? Math.sqrt(rawR2) : 0;
      let guardM = 0;
      if (maxR > 0 && camera?.getPixelSize && context) {
        const probe = this._rowBounds;
        const camPos = camera.positionWC ?? this._cameraPosition;
        const camLen = Math.hypot(camPos.x, camPos.y, camPos.z);
        if (camLen > 0) {
          const scale = -maxR / camLen;
          probe.center.x = camPos.x * scale;
          probe.center.y = camPos.y * scale;
          probe.center.z = camPos.z * scale;
        } else {
          probe.center.x = maxR;
          probe.center.y = 0;
          probe.center.z = 0;
        }
        probe.radius = 0;
        const mpp = camera.getPixelSize(
          probe,
          context.drawingBufferWidth,
          context.drawingBufferHeight,
        );
        if (Number.isFinite(mpp) && mpp > 0) {
          guardM = 1 + mpp * Math.max(0, effectiveRadialPadding);
        }
      }
      this._radialBounds.radius = Math.max(EARTH_BOUNDS.radius, maxR + guardM);
      return this._radialBounds;
    }
    return EARTH_BOUNDS;
  }

  /**
   * Whether this host draws `blend` itself, so the set's blend leaves its
   * commands as they are (`setBlend.js`).
   */
  drawsBlend(blend) {
    return (
      blend === 'translucent' && (this._translucent() || this._surfaceActive)
    );
  }

  _syncAtlas(context) {
    if (
      context?.isDestroyed?.() ||
      (context === this._atlasContext &&
        iconAtlas.version === this._atlasVersion)
    )
      return;
    // The current version's texture in this context, when a set has made it,
    // needs no canvas; else the canvas is read (drawn) first, then `version`.
    let entry = atlasTextures.get(context)?.get(iconAtlas.version);
    const canvas = entry ? null : iconAtlas.ensureCanvas();
    if (!entry && !canvas) return;
    const gl = webglContext({ context });
    if (!gl || gl.isContextLost?.()) return;
    this._releaseAtlas(false);
    let versions = atlasTextures.get(context);
    if (!versions) atlasTextures.set(context, (versions = new Map()));
    const version = iconAtlas.version;
    entry = versions.get(version);
    if (!entry) {
      // Without a level cap even a power-of-two atlas would bleed. Keep
      // the default linear sampler when bounded mipmaps aren't available.
      const mipmapped =
        context.webgl2 &&
        gl.TEXTURE_MAX_LEVEL !== undefined &&
        gl.TEXTURE_MAX_LOD !== undefined &&
        gl.texParameterf &&
        gl.generateMipmap &&
        gl.hint &&
        canvas.width === canvas.height &&
        Cesium.Math.isPowerOfTwo(canvas.width);
      const texture = new Cesium.Texture({
        context,
        source: canvas,
        preMultiplyAlpha: true,
        flipY: false,
        sampler: mipmapped ? TRILINEAR_SAMPLER : undefined,
      });
      if (!rawTexture(texture)) {
        destroyResource(texture);
        return;
      }
      try {
        if (mipmapped) setMipLevels(gl, texture, ATLAS_MAX_LOD);
      } catch (error) {
        destroyResource(texture);
        throw error;
      }
      entry = { texture, users: new Set() };
      versions.set(version, entry);
    }
    entry.users.add(this);
    activeAtlasPrimitives.add(this);
    this._atlasEntry = entry;
    this._atlasContext = context;
    this._atlasVersion = version;
    this._texture = entry.texture;
    for (let slot = 0; slot < MAX_ICON_SLOTS; slot++)
      Cesium.Cartesian4.unpack(iconAtlas.rects, slot * 4, this._slots[slot]);
    releaseUploadedAtlas();
  }

  _releaseAtlas(releaseBacking = true) {
    const entry = this._atlasEntry;
    if (entry) {
      entry.users.delete(this);
      if (!entry.users.size) {
        destroyResource(entry.texture);
        atlasTextures.get(this._atlasContext)?.delete(this._atlasVersion);
      }
      this._atlasEntry = null;
      this._atlasContext = null;
      this._atlasVersion = -1;
      this._texture = null;
    }
    if (activeAtlasPrimitives.delete(this) && releaseBacking)
      releaseUploadedAtlas();
  }

  _releaseViewSheet(index) {
    const entry = this._viewEntry[index];
    if (entry) {
      entry.listeners?.delete(this._onViewSheet);
      releaseViewSheet(entry, this._viewTokens[index]);
    }
    this._viewEntry[index] = null;
    this._viewsFrom[index] = null;
    if (index === 0) {
      this._viewsReady.x = 0;
      this._viewsColour.x = 0;
    } else {
      this._viewsReady.y = 0;
      this._viewsColour.y = 0;
    }
  }

  /**
   * Release any view sheet texture slot that no active row references anymore.
   */
  releaseUnusedViews() {
    if (this._destroyed) return;
    for (let index = 0; index < 2; index++) {
      if (this._viewEntry[index] && !this._views(index)) {
        this._releaseViewSheet(index);
      }
    }
  }

  /**
   * Release all GPU textures and buffers held by this primitive when hidden,
   * emptied, or disposed. Re-showing or repopulating re-acquires them cleanly.
   */
  releaseGpuResources() {
    this._releaseGpuResources();
  }

  _releaseGpuResources() {
    if (this._destroyed) return;
    this._releaseViewSheet(0);
    this._releaseViewSheet(1);
    this._releaseAtlas(true);
    this._destroyBuffers();
    this._blank = null;
  }

  /** Follow the set's view sheets: their layouts' uniforms and textures. */
  _syncViews(context) {
    this._syncSheet(context, 0);
    this._syncSheet(context, 1);
    this._viewsReady.x = this._viewEntry[0]?.texture ? 1 : 0;
    this._viewsReady.y = this._viewEntry[1]?.texture ? 1 : 0;
  }

  _syncSheet(context, index) {
    const sheet = this._views(index);
    if (sheet === this._viewsFrom[index]) return;
    this._releaseViewSheet(index);
    this._viewsFrom[index] = sheet;
    const colour = sheet?.colour === true ? 1 : 0;
    if (index === 0) this._viewsColour.x = colour;
    else this._viewsColour.y = colour;
    if (!sheet) return;
    const { grid, rings } = viewUniforms(sheet.layout);
    Cesium.Cartesian4.fromArray(grid, 0, this._viewGrid[index]);
    const offset = index * (VIEW_RINGS_MAX / 2);
    rings.forEach((pair, k) =>
      Cesium.Cartesian4.fromArray(pair, 0, this._viewRings[offset + k]),
    );
    const entry = acquireViewSheet(context, sheet, this._viewTokens[index]);
    this._viewEntry[index] = entry;
    if (entry.state === 'loading') entry.listeners.add(this._onViewSheet);
  }

  /** A view sheet of the set (first or second): `loading`, `failed` or `ready`. */
  viewsState(index = 0) {
    if (this._viewsFrom[index] !== this._views(index)) return 'loading';
    return this._viewEntry[index]?.state ?? 'loading';
  }

  _allocate(context) {
    const set = this.set;
    this._destroyBuffers();
    const capacity = set.capacity;
    const usage = Cesium.BufferUsage.DYNAMIC_DRAW;
    const buffers = {
      corner: Cesium.Buffer.createVertexBuffer({
        context,
        typedArray: new Float32Array([-1, -1, 1, -1, 1, 1, -1, 1]),
        usage: Cesium.BufferUsage.STATIC_DRAW,
      }),
      index: Cesium.Buffer.createIndexBuffer({
        context,
        typedArray: new Uint16Array([0, 1, 2, 0, 2, 3]),
        usage: Cesium.BufferUsage.STATIC_DRAW,
        indexDatatype: Cesium.IndexDatatype.UNSIGNED_SHORT,
      }),
      segments: Cesium.Buffer.createVertexBuffer({
        context,
        sizeInBytes: capacity * SEGMENT_BYTES,
        usage,
      }),
      style: Cesium.Buffer.createVertexBuffer({
        context,
        sizeInBytes: capacity * STYLE_BYTES,
        usage,
      }),
      colors: Cesium.Buffer.createVertexBuffer({
        context,
        sizeInBytes: capacity * 4,
        usage,
      }),
      picks: Cesium.Buffer.createVertexBuffer({
        context,
        sizeInBytes: capacity * 4,
        usage,
      }),
    };
    const float = Cesium.ComponentDatatype.FLOAT;
    const byte = Cesium.ComponentDatatype.UNSIGNED_BYTE;
    const attributes = [
      {
        index: ATTRIBUTE_LOCATIONS.corner,
        vertexBuffer: buffers.corner,
        componentsPerAttribute: 2,
        componentDatatype: float,
      },
    ];
    for (let i = 0; i < 6; i++)
      attributes.push({
        index: ATTRIBUTE_LOCATIONS[`seg${i}`],
        vertexBuffer: buffers.segments,
        componentsPerAttribute: 4,
        componentDatatype: float,
        offsetInBytes: i * 16,
        strideInBytes: SEGMENT_BYTES,
        instanceDivisor: 1,
      });
    const styleAttrs = context.webgl2 ? 5 : 4;
    for (let i = 0; i < styleAttrs; i++)
      attributes.push({
        index: ATTRIBUTE_LOCATIONS[`style${i}`],
        vertexBuffer: buffers.style,
        componentsPerAttribute: 4,
        componentDatatype: float,
        offsetInBytes: i * 16,
        strideInBytes: STYLE_BYTES,
        instanceDivisor: 1,
      });
    for (const [name, buffer] of [
      ['color', buffers.colors],
      ['pickColor', buffers.picks],
    ])
      attributes.push({
        index: ATTRIBUTE_LOCATIONS[name],
        vertexBuffer: buffer,
        componentsPerAttribute: 4,
        componentDatatype: byte,
        normalize: true,
        instanceDivisor: 1,
      });
    this._buffers = buffers;
    this._vertexArray = new Cesium.VertexArray({
      context,
      attributes,
      indexBuffer: buffers.index,
    });
    this._pickColors = new Uint8Array(capacity * 4);
    if (context.webgl2) {
      const lines = Math.ceil(capacity / ICON_EXTRA_ROWS);
      this._extras = new Cesium.Texture({
        context,
        width: ICON_EXTRA_ROWS * ICON_EXTRA_TEXELS,
        height: lines,
        pixelFormat: Cesium.PixelFormat.RGBA,
        pixelDatatype: Cesium.PixelDatatype.FLOAT,
        flipY: false,
        sampler: Cesium.Sampler.NEAREST,
      });
      this._extrasLine = new Float32Array(ICON_EXTRA_ROWS * EXTRA_STRIDE);
    }
    this._generation = set.generation;
    for (const rows of Object.values(set.dirty)) rows.markAll();
    if (this._commands)
      for (const command of [
        ...this._commands,
        this._singleCommand,
        this._surfaceCommand,
        this._surfacePickCommand,
      ])
        command.vertexArray = this._vertexArray;
  }

  _upload(context) {
    const set = this.set;
    const { segments, style, colors } = set.dirty;
    const count = set.count;
    for (const [from, to] of segments.runs(count))
      this._buffers.segments.copyFromArrayView(
        set.segments.subarray(from * SEGMENT_STRIDE, (to + 1) * SEGMENT_STRIDE),
        from * SEGMENT_BYTES,
      );
    for (const [from, to] of style.runs(count)) {
      this._buffers.style.copyFromArrayView(
        set.style.subarray(from * STYLE_STRIDE, (to + 1) * STYLE_STRIDE),
        from * STYLE_BYTES,
      );
      // Rows that are new or moved by a removal: (re)write their pick colours.
      for (let row = from; row <= to; row++) this._writePick(context, row);
      this._buffers.picks.copyFromArrayView(
        this._pickColors.subarray(from * 4, (to + 1) * 4),
        from * 4,
      );
    }
    for (const [from, to] of colors.runs(count))
      this._buffers.colors.copyFromArrayView(
        set.colors.subarray(from * 4, (to + 1) * 4),
        from * 4,
      );
    if (this._extras) {
      // Whole lines of the texture: a run's first to its last.
      const lineFloats = ICON_EXTRA_ROWS * EXTRA_STRIDE;
      const source = set.extras;
      let done = -1;
      for (const [from, to] of set.dirty.extras.runs(count)) {
        for (
          let line = Math.max(done + 1, Math.floor(from / ICON_EXTRA_ROWS));
          line <= Math.floor(to / ICON_EXTRA_ROWS);
          line++
        ) {
          const start = line * lineFloats;
          let view = source.subarray(start, start + lineFloats);
          if (view.length < lineFloats) {
            this._extrasLine.fill(0);
            this._extrasLine.set(view);
            view = this._extrasLine;
          }
          this._extras.copyFrom({
            source: {
              width: ICON_EXTRA_ROWS * ICON_EXTRA_TEXELS,
              height: 1,
              arrayBufferView: view,
            },
            yOffset: line,
          });
          done = line;
        }
      }
    }
    segments.clear();
    style.clear();
    colors.clear();
    set.dirty.extras.clear();
  }

  _writePick(context, row) {
    const set = this.set;
    let handle = set.handleAt(row);
    if (!handle) {
      const id = set.idAt(row);
      const facade = new RowFacade(set, id);
      handle = {
        pickId: context.createPickId(
          this._pickObject?.(id, set, facade) ?? new RowPick(id, set, facade),
        ),
      };
      set.setHandle(row, handle);
    }
    const color = handle.pickId.color;
    const o = row * 4;
    this._pickColors[o] = Cesium.Color.floatToByte(color.red);
    this._pickColors[o + 1] = Cesium.Color.floatToByte(color.green);
    this._pickColors[o + 2] = Cesium.Color.floatToByte(color.blue);
    this._pickColors[o + 3] = Cesium.Color.floatToByte(color.alpha);
  }

  _syncCamera(frameState) {
    const camera = frameState.camera;
    const radii = Cesium.Ellipsoid.WGS84.oneOverRadii;
    const position = camera.positionWC;
    Cesium.Cartesian3.clone(position, this._cameraPosition);
    Cesium.Cartesian3.clone(camera.rightWC, this._cameraRight);
    Cesium.Cartesian3.clone(camera.upWC, this._cameraUp);
    const cx = position.x * radii.x;
    const cy = position.y * radii.y;
    const cz = position.z * radii.z;
    Cesium.Cartesian4.fromElements(
      cx,
      cy,
      cz,
      cx * cx + cy * cy + cz * cz - 1,
      this._horizon,
    );

    // Rows recede only while the set does (their flag says so); its
    // parameters, or the defaults' while it does not, fill the uniforms.
    const tuning = this._recedeParams() ?? NO_RECEDE;
    const frame = recedeFrame(
      camera.positionCartographic?.height,
      tuning,
      this._recedeFrame,
    );
    Cesium.Cartesian4.fromElements(
      frame.limbM,
      tuning.startLimbRatio,
      frame.strength,
      frame.active ? 1 : 0,
      this._recession,
    );
    Cesium.Cartesian3.fromElements(
      tuning.scaleFloor,
      tuning.alphaFloor,
      tuning.combinedAlphaFloor,
      this._recessionFloors,
    );
  }

  /** The set's `recede` as the parameters it draws with; null: it does not recede. */
  _recedeParams() {
    const spec = this._recede();
    if (spec !== this._recedeFrom) {
      this._recedeFrom = spec;
      this._recedeResolved = recedeParams(spec);
    }
    return this._recedeResolved;
  }

  _createCommands(context) {
    this._slotCount = contextIconSlots(context);
    this._slotUniform = this._slots.slice(0, this._slotCount);
    // View sheets and true-size scaling/dissolves are WebGL 2 only (as the draw
    // port offers them): on WebGL 1 the shader keeps its 13 vertex attributes.
    // Surface depth lookup (czm_globeDepthTexture) is compiled in only when the
    // context actually supports depth textures (so WebGL 1 with EXT_frag_depth
    // but no WEBGL_depth_texture never links an unbound sampler).
    const viewDefines = context?.webgl2 ? ['ICON_VIEW_SHEETS'] : [];
    const trueSizeDefines = context?.webgl2 ? ['ICON_TRUE_SIZE'] : [];
    const attributeLocations = context?.webgl2
      ? ATTRIBUTE_LOCATIONS
      : ATTRIBUTE_LOCATIONS_WEBGL1;
    this._hasDepthTexture = Boolean(context?.depthTexture);
    const depthDefines = this._hasDepthTexture ? ['ICON_GLOBE_DEPTH'] : [];
    const programFor = (pass) =>
      Cesium.ShaderProgram.fromCache({
        context,
        vertexShaderSource: new Cesium.ShaderSource({
          defines: [
            `ICON_SLOTS ${this._slotCount}`,
            ...viewDefines,
            ...trueSizeDefines,
            ...(this._extras
              ? [
                  'ICON_EXTRAS',
                  `ICON_EXTRA_ROWS ${ICON_EXTRA_ROWS}`,
                  `ICON_EXTRA_TEXELS ${ICON_EXTRA_TEXELS}`,
                ]
              : []),
          ],
          sources: [VERTEX_SHADER],
        }),
        fragmentShaderSource: new Cesium.ShaderSource({
          defines: [
            ...viewDefines,
            ...depthDefines,
            ...(pass === 'opaque'
              ? ['OPAQUE']
              : pass === 'translucent'
                ? ['TRANSLUCENT']
                : pass === 'surfacePick'
                  ? ['ICON_PICK_OUTPUT']
                  : []),
          ],
          sources: [FRAGMENT_SHADER],
        }),
        attributeLocations,
      });
    this._programs = {
      opaque: programFor('opaque'),
      translucent: programFor('translucent'),
      single: programFor('single'),
      surfacePick: programFor('surfacePick'),
    };
    const depthTest = { enabled: true, func: Cesium.DepthFunction.LESS };
    const command = (pass, program, renderState, extra = {}) =>
      new Cesium.DrawCommand({
        owner: this,
        pass,
        primitiveType: Cesium.PrimitiveType.TRIANGLES,
        vertexArray: this._vertexArray,
        count: 6,
        instanceCount: 0,
        shaderProgram: program,
        uniformMap: this._uniforms,
        renderState,
        boundingVolume: EARTH_BOUNDS,
        pickId: 'v_pickColor',
        ...extra,
      });
    this._commands = [
      command(
        Cesium.Pass.OPAQUE,
        this._programs.opaque,
        Cesium.RenderState.fromCache({ depthTest, depthMask: true }),
      ),
      command(
        Cesium.Pass.TRANSLUCENT,
        this._programs.translucent,
        Cesium.RenderState.fromCache({
          depthTest,
          depthMask: false,
          blending: Cesium.BlendingState.ALPHA_BLEND,
        }),
      ),
    ];
    // Every row in one blended pass, in row order, equal depths passing and
    // depth written in place of sorting: in the opaque pass, as Cesium's
    // translucent billboards are drawn, out of the translucent pass's
    // order-independent blend.
    this._singleCommand = command(
      Cesium.Pass.OPAQUE,
      this._programs.single,
      Cesium.RenderState.fromCache({
        depthTest: { enabled: true, func: Cesium.DepthFunction.LESS_OR_EQUAL },
        depthMask: true,
        blending: Cesium.BlendingState.ALPHA_BLEND,
      }),
    );
    // Surface sprite sets (drawOrder < 0) with depthTexture + log depth draw in
    // one Pass.OPAQUE command without writing depth in EITHER render or pick
    // passes: PickDepth never sees an icon (even right after scene.pick),
    // closer orbital 3D models and satellites stay in front, and ascending
    // orderHosts stacking makes render and pick agree over both terrain and
    // empty sky. Setting pickId: undefined on the surface pick command bypasses
    // Cesium's DerivedCommand.getPickRenderState (which would force depthMask).
    this._surfaceCommand = command(
      Cesium.Pass.OPAQUE,
      this._programs.single,
      Cesium.RenderState.fromCache({
        depthTest: { enabled: true, func: Cesium.DepthFunction.LESS_OR_EQUAL },
        depthMask: false,
        blending: Cesium.BlendingState.ALPHA_BLEND,
      }),
      { pickId: undefined },
    );
    this._surfacePickCommand = command(
      Cesium.Pass.OPAQUE,
      this._programs.surfacePick,
      Cesium.RenderState.fromCache({
        depthTest: { enabled: true, func: Cesium.DepthFunction.LESS_OR_EQUAL },
        depthMask: false,
        blending: Cesium.BlendingState.DISABLED,
      }),
      { pickId: undefined, pickOnly: true },
    );
  }

  _destroyBuffers() {
    if (this._commands) {
      for (const command of [
        ...this._commands,
        this._singleCommand,
        this._surfaceCommand,
        this._surfacePickCommand,
      ]) {
        if (command) command.vertexArray = undefined;
      }
    }
    destroyResource(this._vertexArray); // destroys its buffers too
    this._vertexArray = null;
    if (this._buffers) {
      for (const buffer of Object.values(this._buffers))
        destroyResource(buffer);
    }
    this._buffers = null;
    destroyResource(this._extras);
    this._extras = null;
    this._extrasLine = null;
    this._pickColors = null;
    this._generation = -1;
  }

  isDestroyed() {
    return this._destroyed;
  }

  destroy() {
    if (this._destroyed) return undefined;
    this._stopAtlasListener?.();
    this._stopAtlasListener = null;
    this._releaseGpuResources();
    destroyResource(this._programs?.opaque);
    destroyResource(this._programs?.translucent);
    destroyResource(this._programs?.single);
    destroyResource(this._programs?.surfacePick);
    this._programs = null;
    this._commands = null;
    this._singleCommand = null;
    this._surfaceCommand = null;
    this._surfacePickCommand = null;
    // The set outlives its renderer: release only the pick ids this one made.
    const set = this.set;
    for (let row = 0; row < set.count; row++) {
      destroyResource(set.handleAt(row)?.pickId);
      set.setHandle(row, undefined);
    }
    set.onRelease = null;
    for (const rows of Object.values(set.dirty)) rows.markAll();
    this._destroyed = true;
    return Cesium.destroyObject(this);
  }
}
