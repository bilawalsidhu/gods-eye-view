import * as Cesium from 'cesium';
import { getOverlayPaintRect } from '../overlays/worldOverlay.js';
import {
  getActiveTrackedReadoutId,
  TRACKED_OVERLAY_SOURCE_ID,
} from '../data/trackedReadout.js';

const SVGNS = 'http://www.w3.org/2000/svg';
const PALETTE = {
  primary: '#8be9ff',
  amber: '#ffb547',
  cyan: '#39d0ff',
  green: '#5dff9f',
  red: '#ff6b6b',
};

const MARK_SCALE_NEAR_H = 800;
const MARK_SCALE_FAR_H = 6000;
const MARK_SCALE_MIN = 0.32;
const RING_OUTER_R = 34;
const RING_INNER_R = 18;
const DOT_R = 5;
const LABEL_DOT_R = 4;
function markScale(h) {
  if (!(h > MARK_SCALE_NEAR_H)) return 1;
  if (h >= MARK_SCALE_FAR_H) return MARK_SCALE_MIN;
  const t = (h - MARK_SCALE_NEAR_H) / (MARK_SCALE_FAR_H - MARK_SCALE_NEAR_H);
  return 1 - t * (1 - MARK_SCALE_MIN);
}

export function createScreenAnnotationRenderer(viewer, {
  overlayPaintRect = getOverlayPaintRect,
  activeTrackedReadoutId = getActiveTrackedReadoutId,
} = {}) {
  injectStyles();
  const { layer, svg, defs } = buildOverlay();
  document.body.appendChild(layer);

  const scene = viewer.scene;
  const occluder = new Cesium.EllipsoidalOccluder(Cesium.Ellipsoid.WGS84, scene.camera.positionWC);
  const records = new Map();
  const scratch = new Cesium.Cartesian2();
  const scratchDir = new Cesium.Cartesian3();

  const heightCache = new Map();
  const HEIGHT_CACHE_SOFT = 600;
  const HEIGHT_CACHE_HARD = 8000;
  let projGen = 0;
  function trimHeightCache() {
    if (heightCache.size <= HEIGHT_CACHE_SOFT) return;

    for (const [k, v] of heightCache) {
      if (heightCache.size <= HEIGHT_CACHE_SOFT) break;
      if (v.gen !== projGen) heightCache.delete(k);
    }

    while (heightCache.size > HEIGHT_CACHE_HARD) {
      const oldest = heightCache.keys().next().value;
      if (oldest === undefined) break;
      heightCache.delete(oldest);
    }
  }

  const onPostRender = () => projectAll();
  scene.postRender.addEventListener(onPostRender);

  function color(anno) {
    return PALETTE[anno.color] || PALETTE.primary;
  }

  function groundHeight(lon, lat) {
    const key = `${lon.toFixed(5)},${lat.toFixed(5)}`;
    const cached = heightCache.get(key);
    if (cached && cached.settled) {

      cached.gen = projGen;
      heightCache.delete(key);
      heightCache.set(key, cached);
      return cached.h;
    }
    try {
      if (scene.clampToHeightSupported && typeof scene.clampToHeight === 'function') {
        const c = scene.clampToHeight(Cesium.Cartesian3.fromDegrees(lon, lat, 0));
        if (c) {
          const h = Cesium.Cartographic.fromCartesian(c).height;
          if (Number.isFinite(h) && h > -430 && h < 9000) {
            heightCache.set(key, { h, settled: true, gen: projGen });
            trimHeightCache();
            return h;
          }
        }
      }
    } catch {                       }
    const fallback = cached ? cached.h : 0;
    heightCache.set(key, { h: fallback, settled: false, gen: projGen });
    trimHeightCache();
    return fallback;
  }

  function add(anno) {
    const c = color(anno);
    const group = svgEl('g', { class: 'gev-anno', opacity: '0' });
    const parts = {};

    if (anno.type === 'area' && anno.ring && anno.ring.length >= 3) {

      parts.poly = svgEl('polygon', {
        class: anno.synthesized ? 'gev-anno-area' : 'gev-anno-area gev-draw',
        fill: c, stroke: c,
        'fill-opacity': anno.synthesized ? '0.08' : '0.14',
        'stroke-width': '2.5',
        ...(anno.synthesized ? { 'stroke-dasharray': '9 7' } : {}),
        filter: 'url(#gev-sketch)',
      });
      group.appendChild(parts.poly);
      parts.label = makeCallout(anno.label, c);
      if (parts.label) group.appendChild(parts.label.node);
    } else if (anno.type === 'arrow' && anno.to) {
      parts.path = svgEl('path', {
        class: 'gev-anno-arrow gev-draw', fill: 'none', stroke: c,
        'stroke-width': '3', 'marker-end': `url(#gev-arrow-${anno.color || 'primary'})`,
        filter: 'url(#gev-sketch)',
      });
      ensureArrowMarker(defs, anno.color || 'primary', c);
      group.appendChild(parts.path);
      parts.label = makeCallout(anno.label, c);
      if (parts.label) group.appendChild(parts.label.node);
    } else if (anno.type === 'route' && Array.isArray(anno.path) && anno.path.length >= 2) {

      parts.poly = svgEl('polyline', {
        class: 'gev-anno-arrow gev-draw', fill: 'none', stroke: c,
        'stroke-width': '3', 'marker-end': `url(#gev-arrow-${anno.color || 'primary'})`,
        filter: 'url(#gev-sketch)',
      });
      ensureArrowMarker(defs, anno.color || 'primary', c);
      group.appendChild(parts.poly);
      parts.dots = anno.path.map(() => {
        const dot = svgEl('circle', { class: 'gev-anno-dot', fill: c, stroke: '#06121c', 'stroke-width': '2', r: '4' });
        group.appendChild(dot);
        return dot;
      });
      parts.label = makeCallout(anno.label, c);
      if (parts.label) group.appendChild(parts.label.node);
    } else {

      if (anno.type !== 'label') {
        parts.ringOuter = svgEl('circle', { class: 'gev-anno-ring gev-pulse', fill: 'none', stroke: c, 'stroke-width': '2', r: '34' });
        parts.ringInner = svgEl('circle', { class: 'gev-anno-ring', fill: c, 'fill-opacity': '0.12', stroke: c, 'stroke-width': '2.5', r: '18', filter: 'url(#gev-sketch)' });
        group.appendChild(parts.ringOuter);
        group.appendChild(parts.ringInner);
      }
      parts.dot = svgEl('circle', { class: 'gev-anno-dot', fill: c, stroke: '#06121c', 'stroke-width': '2', r: anno.type === 'label' ? '4' : '5' });
      group.appendChild(parts.dot);
      parts.leader = svgEl('line', { class: 'gev-anno-leader', stroke: c, 'stroke-width': '1.5', 'stroke-opacity': '0.7' });
      group.appendChild(parts.leader);
      parts.label = makeCallout(anno.label, c);
      if (parts.label) group.appendChild(parts.label.node);
    }

    records.set(anno.id, { anno, group, parts });
    try {
      svg.appendChild(group);

      requestAnimationFrame(() => group.classList.add('gev-in'));

      for (const drawEl of group.querySelectorAll('.gev-draw')) {
        drawEl.addEventListener('transitionend', (e) => {
          if (e.propertyName === 'stroke-dashoffset') {
            drawEl.style.strokeDasharray = 'none';
          }
        }, { once: true });
      }
      projectAll();
    } catch (error) {

      records.delete(anno.id);
      try { group.remove(); } catch {                      }
      if (records.size === 0) heightCache.clear();
      throw error;
    }
  }

  function update(anno, { empty = false } = {}) {
    const rec = records.get(anno.id);
    if (!rec) {
      if (!empty) add(anno);
      return;
    }
    rec.anno = anno;

    if (empty) {
      for (const child of Array.from(rec.group.children)) child.remove();
      rec.parts = {};
      rec.hidden = true;
      projectAll();
      return;
    }
    rec.hidden = false;

    if (anno.type === 'label' && rec.parts.dot) {
      rec.parts.ringOuter?.remove();
      rec.parts.ringInner?.remove();
      delete rec.parts.ringOuter;
      delete rec.parts.ringInner;
      rec.parts.dot.setAttribute('r', String(LABEL_DOT_R));
      projectAll();
      return;
    }

  }

  function project(lon, lat) {

    const world = Cesium.Cartesian3.fromDegrees(lon, lat, groundHeight(lon, lat));

    Cesium.Cartesian3.subtract(world, scene.camera.positionWC, scratchDir);
    if (Cesium.Cartesian3.dot(scratchDir, scene.camera.directionWC) <= 0) return null;

    if (!occluder.isPointVisible(world)) return null;
    const win = Cesium.SceneTransforms.worldToWindowCoordinates(scene, world, scratch);
    if (!win || !Number.isFinite(win.x) || !Number.isFinite(win.y)) return null;

    const w = scene.canvas.clientWidth || scene.canvas.width;
    const h = scene.canvas.clientHeight || scene.canvas.height;
    if (win.x < -w || win.x > 2 * w || win.y < -h || win.y > 2 * h) return null;
    return { x: win.x, y: win.y };
  }

  const TRACKED_BBOX_MARGIN = 8;
  const TRACKED_FADE_EASE = 0.22;
  const TRACKED_HYSTERESIS_PX = 18;
  const _scratchTrackedWin = new Cesium.Cartesian2();

  function nearFarValue(nfs, dist) {
    if (dist <= nfs.near) return nfs.nearValue;
    if (dist >= nfs.far) return nfs.farValue;
    const t = (dist - nfs.near) / (nfs.far - nfs.near);
    return nfs.nearValue + t * (nfs.farValue - nfs.nearValue);
  }

  function trackedEntityRect() {
    const trackedId = activeTrackedReadoutId();
    const painted = trackedId
      ? overlayPaintRect(TRACKED_OVERLAY_SOURCE_ID, trackedId)
      : null;
    let left = painted?.x;
    let right = painted ? painted.x + painted.w : undefined;
    let top = painted?.y;
    let bottom = painted ? painted.y + painted.h : undefined;

    const ent = viewer.trackedEntity;
    const now = Cesium.JulianDate.now();
    const world = typeof ent?.gevDisplayPosition === 'function'
      ? ent.gevDisplayPosition()
      : null;
    const win = world
      ? Cesium.SceneTransforms.worldToWindowCoordinates(scene, world, _scratchTrackedWin)
      : null;

    const bb = ent?.billboard;
    if (bb && win && Number.isFinite(win.x) && Number.isFinite(win.y)) {
      const baseW = bb.width?.getValue?.(now) ?? 28;
      const baseH = bb.height?.getValue?.(now) ?? 28;
      let scale = 1;
      const sbd = bb.scaleByDistance?.getValue?.(now);
      if (sbd) scale = nearFarValue(sbd, Cesium.Cartesian3.distance(scene.camera.positionWC, world));
      const hw = (baseW * scale) / 2; const hh = (baseH * scale) / 2;
      const bbLeft = win.x - hw;
      const bbRight = win.x + hw;
      const bbTop = win.y - hh;
      const bbBottom = win.y + hh;
      left = Number.isFinite(left) ? Math.min(left, bbLeft) : bbLeft;
      right = Number.isFinite(right) ? Math.max(right, bbRight) : bbRight;
      top = Number.isFinite(top) ? Math.min(top, bbTop) : bbTop;
      bottom = Number.isFinite(bottom) ? Math.max(bottom, bbBottom) : bbBottom;
    }
    if (![left, right, top, bottom].every(Number.isFinite)) return null;

    const m = TRACKED_BBOX_MARGIN;
    return { left: left - m, right: right + m, top: top - m, bottom: bottom + m };
  }

  function projectAll() {
    if (!records.size) return;
    projGen += 1;
    const trackedRect = trackedEntityRect();
    occluder.cameraPosition = scene.camera.positionWC;
    const h = scene.canvas.clientHeight || scene.canvas.height;
    const w = scene.canvas.clientWidth || scene.canvas.width;
    svg.setAttribute('viewBox', `0 0 ${w} ${h}`);

    const mScale = markScale(viewer.camera.positionCartographic?.height ?? 1000);

    for (const rec of records.values()) {
      const { anno, group, parts } = rec;
      if (rec.hidden) {
        group.style.display = 'none';
        continue;
      }
      group.setAttribute('opacity', String(anno.alpha ?? 1));

      if (anno.type === 'area' && parts.poly) {
        const pts = [];
        let cx = 0; let cy = 0; let n = 0;
        for (const [lon, lat] of anno.ring) {
          const p = project(lon, lat);
          if (!p) continue;
          pts.push(`${p.x.toFixed(1)},${p.y.toFixed(1)}`);
          cx += p.x; cy += p.y; n++;
        }
        if (pts.length >= 3) {
          parts.poly.setAttribute('points', pts.join(' '));
          group.style.display = '';
          if (parts.label) positionCallout(parts.label, cx / n, cy / n - 6, true);
        } else {
          group.style.display = 'none';
        }
      } else if (anno.type === 'arrow' && parts.path) {
        const a = project(anno.anchor.lon, anno.anchor.lat);
        const b = project(anno.to.lon, anno.to.lat);
        if (a && b) {

          const mx = (a.x + b.x) / 2; const my = (a.y + b.y) / 2;
          const dx = b.x - a.x; const dy = b.y - a.y;
          const len = Math.hypot(dx, dy) || 1;
          const bow = Math.min(60, len * 0.18);
          const ctrlX = mx - (dy / len) * bow;
          const ctrlY = my + (dx / len) * bow;
          parts.path.setAttribute('d', `M ${a.x.toFixed(1)} ${a.y.toFixed(1)} Q ${ctrlX.toFixed(1)} ${ctrlY.toFixed(1)} ${b.x.toFixed(1)} ${b.y.toFixed(1)}`);
          group.style.display = '';

          if (parts.label) positionCallout(parts.label, mx + (ctrlX - mx) * 0.5, my + (ctrlY - my) * 0.5 - 8, true);
        } else {
          group.style.display = 'none';
        }
      } else if (anno.type === 'route' && parts.poly) {
        const projected = anno.path.map((pt) => project(pt.lon, pt.lat));
        const pts = [];
        for (const p of projected) {
          if (p) pts.push(`${p.x.toFixed(1)},${p.y.toFixed(1)}`);
        }
        if (pts.length >= 2) {
          parts.poly.setAttribute('points', pts.join(' '));

          parts.dots.forEach((dot, i) => {
            const p = projected[i];
            if (p) { dot.setAttribute('cx', p.x.toFixed(1)); dot.setAttribute('cy', p.y.toFixed(1)); dot.style.display = ''; }
            else { dot.style.display = 'none'; }
          });
          group.style.display = '';

          const mid = projected.filter(Boolean)[Math.floor(projected.filter(Boolean).length / 2)];
          if (parts.label && mid) positionCallout(parts.label, mid.x, mid.y - 12, true);
        } else {
          group.style.display = 'none';
        }
      } else {
        const p = project(anno.anchor.lon, anno.anchor.lat);
        if (p) {
          group.style.display = '';
          const baseDotR = anno.type === 'label' ? LABEL_DOT_R : DOT_R;
          if (parts.dot) { parts.dot.setAttribute('cx', p.x.toFixed(1)); parts.dot.setAttribute('cy', p.y.toFixed(1)); parts.dot.setAttribute('r', (baseDotR * mScale).toFixed(1)); }
          if (parts.ringOuter) { parts.ringOuter.setAttribute('cx', p.x.toFixed(1)); parts.ringOuter.setAttribute('cy', p.y.toFixed(1)); parts.ringOuter.setAttribute('r', (RING_OUTER_R * mScale).toFixed(1)); }
          if (parts.ringInner) { parts.ringInner.setAttribute('cx', p.x.toFixed(1)); parts.ringInner.setAttribute('cy', p.y.toFixed(1)); parts.ringInner.setAttribute('r', (RING_INNER_R * mScale).toFixed(1)); }
          if (parts.label) {

            const lx = p.x + 18 * mScale; const ly = p.y - 34 * mScale;
            positionCallout(parts.label, lx, ly, false);
            if (parts.leader) {
              parts.leader.setAttribute('x1', p.x.toFixed(1)); parts.leader.setAttribute('y1', p.y.toFixed(1));
              parts.leader.setAttribute('x2', lx.toFixed(1)); parts.leader.setAttribute('y2', (ly + parts.label.height).toFixed(1));
              parts.label._leader = parts.leader;
            }
          }
        } else {
          group.style.display = 'none';
        }
      }
    }

    const placed = [];
    for (const rec of records.values()) {
      const cal = rec.parts.label;
      if (cal && cal.sized && rec.group.style.display !== 'none' && Number.isFinite(cal._x)) {
        placed.push(cal);
      }
    }
    if (placed.length > 1) decollideCallouts(placed);

    for (const rec of records.values()) {
      const { anno, group } = rec;
      if (group.style.display === 'none') continue;
      const cur = rec._trackedFade ?? 1;
      let overlapping = false;
      if (trackedRect) {
        let bb = null;
        try { bb = group.getBBox(); } catch { bb = null; }
        if (bb && (bb.width !== 0 || bb.height !== 0)) {

          const m = cur < 0.5 ? TRACKED_HYSTERESIS_PX : 0;
          overlapping = bb.x <= trackedRect.right + m && bb.x + bb.width >= trackedRect.left - m
            && bb.y <= trackedRect.bottom + m && bb.y + bb.height >= trackedRect.top - m;
        }
      }
      const target = overlapping ? 0 : 1;
      const next = cur + (target - cur) * TRACKED_FADE_EASE;
      rec._trackedFade = Math.abs(next - target) < 0.02 ? target : next;

      if (rec._trackedFade !== 1) {
        group.setAttribute('opacity', String((anno.alpha ?? 1) * rec._trackedFade));
      }
    }
  }

  function remove(anno) {
    const rec = records.get(anno.id);
    if (!rec) return;
    rec.group.classList.remove('gev-in');
    rec.group.classList.add('gev-out');
    const node = rec.group;
    window.setTimeout(() => { try { node.remove(); } catch {            } }, 360);
    records.delete(anno.id);

    if (records.size === 0) heightCache.clear();
  }

  function sync() {

    projectAll();
  }

  function destroy() {
    try { scene.postRender.removeEventListener(onPostRender); } catch {                 }
    try { layer.remove(); } catch {            }
    records.clear();
    heightCache.clear();
  }

  return { add, update, remove, sync, destroy };
}

function buildOverlay() {
  const layer = document.createElement('div');
  layer.className = 'gev-screen-whiteboard';
  const svg = document.createElementNS(SVGNS, 'svg');
  svg.setAttribute('class', 'gev-screen-whiteboard-svg');
  svg.setAttribute('preserveAspectRatio', 'none');
  const defs = document.createElementNS(SVGNS, 'defs');

  defs.innerHTML = `
    <filter id="gev-sketch" x="-20%" y="-20%" width="140%" height="140%">
      <feTurbulence type="fractalNoise" baseFrequency="0.014" numOctaves="2" seed="7" result="n"/>
      <feDisplacementMap in="SourceGraphic" in2="n" scale="2.2" xChannelSelector="R" yChannelSelector="G"/>
    </filter>`;
  svg.appendChild(defs);
  layer.appendChild(svg);
  return { layer, svg, defs };
}

function makeCallout(text, c) {
  if (!text) return null;
  const node = document.createElementNS(SVGNS, 'g');
  node.setAttribute('class', 'gev-anno-callout');
  const rect = document.createElementNS(SVGNS, 'rect');
  rect.setAttribute('rx', '5');
  rect.setAttribute('class', 'gev-anno-card');
  const t = document.createElementNS(SVGNS, 'text');
  t.setAttribute('class', 'gev-anno-text');
  t.setAttribute('x', '9');
  t.setAttribute('y', '16');
  t.textContent = text;
  const accent = document.createElementNS(SVGNS, 'rect');
  accent.setAttribute('class', 'gev-anno-accent');
  accent.setAttribute('width', '3');
  accent.setAttribute('rx', '1.5');
  accent.setAttribute('fill', c);
  node.appendChild(rect);
  node.appendChild(accent);
  node.appendChild(t);
  const callout = { node, rect, text: t, accent, width: 0, height: 26, sized: false };

  requestAnimationFrame(() => sizeCallout(callout));
  return callout;
}

function sizeCallout(callout) {
  try {
    const bbox = callout.text.getBBox();
    const w = Math.max(24, bbox.width + 18);
    const h = Math.max(22, bbox.height + 10);
    callout.rect.setAttribute('width', String(w));
    callout.rect.setAttribute('height', String(h));
    callout.accent.setAttribute('height', String(h - 8));
    callout.accent.setAttribute('x', '0');
    callout.accent.setAttribute('y', '4');
    callout.width = w;
    callout.height = h;
    callout.sized = true;
  } catch {                        }
}

function positionCallout(callout, x, y, center) {
  if (!callout.sized) sizeCallout(callout);
  const tx = center ? x - callout.width / 2 : x;
  callout._x = tx;
  callout._y = y;
  callout.node.setAttribute('transform', `translate(${tx.toFixed(1)}, ${y.toFixed(1)})`);
}

function decollideCallouts(callouts) {
  callouts.sort((a, b) => a._y - b._y);
  for (let i = 0; i < callouts.length; i++) {
    const a = callouts[i];
    for (let j = 0; j < i; j++) {
      const b = callouts[j];
      const overlapX = a._x < b._x + b.width + 6 && a._x + a.width + 6 > b._x;
      const overlapY = a._y < b._y + b.height && a._y + a.height > b._y;
      if (overlapX && overlapY) {
        a._y = b._y + b.height + 5;
        a.node.setAttribute('transform', `translate(${a._x.toFixed(1)}, ${a._y.toFixed(1)})`);
        if (a._leader) {
          a._leader.setAttribute('x2', a._x.toFixed(1));
          a._leader.setAttribute('y2', a._y.toFixed(1));
        }
      }
    }
  }
}

function ensureArrowMarker(defs, key, c) {
  if (defs.querySelector(`#gev-arrow-${key}`)) return;
  const marker = document.createElementNS(SVGNS, 'marker');
  marker.setAttribute('id', `gev-arrow-${key}`);
  marker.setAttribute('viewBox', '0 0 10 10');
  marker.setAttribute('refX', '8');
  marker.setAttribute('refY', '5');
  marker.setAttribute('markerWidth', '7');
  marker.setAttribute('markerHeight', '7');
  marker.setAttribute('orient', 'auto-start-reverse');
  const path = document.createElementNS(SVGNS, 'path');
  path.setAttribute('d', 'M 0 0 L 10 5 L 0 10 z');
  path.setAttribute('fill', c);
  marker.appendChild(path);
  defs.appendChild(marker);
}

function svgEl(tag, attrs) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs)) el.setAttribute(k, v);
  return el;
}

function injectStyles() {
  if (document.getElementById('gev-screen-whiteboard-styles')) return;
  const style = document.createElement('style');
  style.id = 'gev-screen-whiteboard-styles';
  style.textContent = `
  .gev-screen-whiteboard { position: fixed; inset: 0; pointer-events: none; z-index: 90; }
  .gev-screen-whiteboard-svg { position: absolute; inset: 0; width: 100%; height: 100%; overflow: visible; }
  /* No CSS opacity transition here on purpose: group opacity is driven per-frame in JS
     (the 260ms fade-in via computeAlpha, and the tracked-entity z-order ease). A CSS
     transition fought those per-frame writes and made the tracked-fade opacity oscillate
     (flicker). Fade-OUT keeps its own transition via .gev-anno.gev-out below. */
  .gev-anno-ring { filter: drop-shadow(0 0 6px currentColor); }
  .gev-anno-dot { filter: drop-shadow(0 0 5px rgba(255,255,255,0.6)); }
  .gev-anno-area { filter: drop-shadow(0 0 5px currentColor); }
  .gev-anno-arrow { filter: drop-shadow(0 0 4px currentColor); stroke-linecap: round; }
  .gev-anno-leader { stroke-dasharray: 2 3; }
  .gev-anno-card { fill: rgba(8,18,28,0.78); stroke: rgba(255,255,255,0.14); stroke-width: 1; }
  .gev-anno-text { fill: #eaf6ff; font: 600 13px "JetBrains Mono", ui-monospace, monospace; letter-spacing: 0.02em; }
  /* draw-on: outlined shapes reveal their stroke */
  .gev-draw { stroke-dasharray: 1400; stroke-dashoffset: 1400; }
  .gev-anno.gev-in .gev-draw { transition: stroke-dashoffset 900ms ease-out; stroke-dashoffset: 0; }
  /* opacity-only fade-in: a CSS transform here would override the SVG transform
     attribute used to POSITION the callout and snap it to 0,0. */
  .gev-anno-callout { opacity: 0; }
  .gev-anno.gev-in .gev-anno-callout { animation: gev-pop 320ms ease-out both; }
  .gev-anno.gev-out { opacity: 0 !important; transition: opacity 320ms ease; }
  .gev-pulse { animation: gev-ring-pulse 1.8s ease-in-out infinite; transform-box: fill-box; transform-origin: center; }
  @keyframes gev-ring-pulse { 0%,100% { opacity: 0.9; stroke-width: 2; } 50% { opacity: 0.35; stroke-width: 3.5; } }
  @keyframes gev-pop { from { opacity: 0; } to { opacity: 1; } }
  `;
  document.head.appendChild(style);
}
