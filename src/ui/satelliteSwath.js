import { destinationPoint } from '../geoDistance.js';
import { landPolygons } from '../data/placeBelow.js';
import { hypot2, wrapLongitude } from '../geo/vector.js';

const xy = (x, y) => `${+x.toFixed(2)} ${+y.toFixed(2)}`;

// Natural Earth's country parts are already cut at the date line. Keep the
// outer rings and their holes, dropping subpixel detail at world-card scale.
let landPath;
export async function worldLandPath() {
  if (landPath) return landPath;
  const land = await landPolygons();
  const paths = [];
  for (const country of land) {
    for (const part of country.parts) {
      for (const ring of part) {
        const vertices = [];
        let last;
        for (const point of ring) {
          if (
            last &&
            Math.abs(point[0] - last[0]) < 0.35 &&
            Math.abs(point[1] - last[1]) < 0.35
          )
            continue;
          vertices.push(xy(point[0], -point[1]));
          last = point;
        }
        if (vertices.length >= 3) paths.push(`M${vertices.join('L')}Z`);
      }
    }
  }
  landPath = paths.join('');
  return landPath;
}

// Split a geographic segment at the date line. End at one map edge and
// resume at the opposite edge at the same interpolated latitude.
function lineTo(a, b) {
  const dx = b.x - a.x;
  if (Math.abs(dx) <= 180) return 'L' + xy(b.x, b.y);
  const edge = dx > 0 ? -180 : 180;
  const delta = dx + 2 * edge;
  const y = delta ? a.y + ((b.y - a.y) * (edge - a.x)) / delta : a.y;
  return 'L' + xy(edge, y) + 'M' + xy(-edge, y) + 'L' + xy(b.x, b.y);
}

/** Ground-diameter swath, projected from its geographic circle even at the poles. */
export function swathPath(lat, lon, swathKm) {
  if (!(swathKm > 0) || !Number.isFinite(swathKm)) return '';
  let path = '';
  let previous;
  for (let i = 0; i <= 96; i++) {
    const point = destinationPoint(
      lat,
      lon,
      ((i % 96) * 360) / 96,
      swathKm * 500,
    );
    const next = { x: wrapLongitude(point.lon), y: -point.lat };
    path += previous ? lineTo(previous, next) : 'M' + xy(next.x, next.y);
    previous = next;
  }
  return path;
}

/** The past and future SGP4 runs and forward chevrons on a lon/lat world map. */
export function groundTrackPaths(track, atMs) {
  if (!Array.isArray(track) || !Number.isFinite(atMs)) return null;
  const points = track.filter(
    (p) =>
      Number.isFinite(p?.latitude) &&
      Number.isFinite(p.longitude) &&
      Number.isFinite(p.atMs),
  );
  if (points.length < 2) return null;
  const steps = points
    .slice(1)
    .map((p, i) => p.atMs - points[i].atMs)
    .sort((a, b) => a - b);
  const maxStep = steps[Math.floor((steps.length - 1) / 2)] * 1.5;
  // Older tracks need not have sampled exactly at the cursor. Interpolate
  // only between adjacent fixes, on the short side of the date line.
  const right = points.findIndex((p) => p.atMs >= atMs);
  if (right > 0 && points[right].atMs !== atMs) {
    const a = points[right - 1];
    const b = points[right];
    const step = b.atMs - a.atMs;
    if (step <= maxStep) {
      const f = (atMs - a.atMs) / step;
      points.splice(right, 0, {
        latitude: a.latitude + (b.latitude - a.latitude) * f,
        longitude: wrapLongitude(
          a.longitude + wrapLongitude(b.longitude - a.longitude) * f,
        ),
        atMs,
      });
    }
  }
  const paths = { past: '', future: '', arrows: '', centre: null };
  const ahead = [];
  let length = 0;
  let previous;
  for (const p of points) {
    const next = {
      x: wrapLongitude(p.longitude),
      y: -p.latitude,
      atMs: p.atMs,
    };
    if (p.atMs === atMs) paths.centre = { lat: p.latitude, lon: next.x };
    const side = p.atMs <= atMs ? 'past' : 'future';
    const move = 'M' + xy(next.x, next.y);
    if (!previous || p.atMs - previous.atMs > maxStep) {
      paths[side] += move;
    } else {
      paths[side] += lineTo(previous, next);
      if (side === 'future') {
        const dx = wrapLongitude(next.x - previous.x);
        const dy = next.y - previous.y;
        const distance = hypot2(dx, dy);
        if (distance) {
          ahead.push({
            x: previous.x,
            y: previous.y,
            dx,
            dy,
            distance,
            start: length,
          });
          length += distance;
        }
      }
    }
    if (p.atMs === atMs) paths.future = move;
    previous = next;
  }
  // Space the arrows by projected distance so they follow steep polar arcs
  // and short geosynchronous loops without piling up at a turnaround.
  const count = Math.min(3, Math.floor(length / 24));
  for (let i = 1; i <= count; i++) {
    const at = (length * i) / (count + 1);
    const edge = ahead.find((e) => e.start + e.distance >= at);
    const f = (at - edge.start) / edge.distance;
    const x = wrapLongitude(edge.x + f * edge.dx);
    const y = edge.y + f * edge.dy;
    const dx = edge.dx / edge.distance;
    const dy = edge.dy / edge.distance;
    paths.arrows +=
      'M' +
      xy(x - 3 * dx - 1.7 * dy, y - 3 * dy + 1.7 * dx) +
      'L' +
      xy(x, y) +
      'L' +
      xy(x - 3 * dx + 1.7 * dy, y - 3 * dy - 1.7 * dx);
  }
  return paths;
}
