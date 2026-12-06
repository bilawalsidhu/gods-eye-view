<script setup>
import { computed, ref, watch } from 'vue';
import { greatCircleKm } from '../../../geoDistance.js';
import { nearestCity } from '../../../data/wikidataCities.js';
import { placeBelow } from '../../../data/placeBelow.js';
import { cardImagery, imageryBlock, imageryCredit, onTileMap } from '../../mapTiles.js';
import { GROUND_VIEW_WIDTH_PX, groundFrame, groundTrackPaths, swathPaths } from '../../satelliteSwath.js';

// The ground beneath the satellite, from cardImagery(). The still is
// retaken as the satellite moves, and its tiles load only while the view shows.
// With a swath, the view stands back so the swath, drawn to scale as a
// faint outline, takes about half its width, with the coast and
// places round it. Without one, near a town it looks close in, at
// street-block scale; over open water or empty land, where a close view
// would be a blank, it stands well back so coasts and terrain show. The
// imagery's credit sits at the foot. The long form expands on demand.
// With its ground track known, the track runs through the satellite's dot,
// as a flight's path does, with an arrow the way it flies: the track is
// taken with the still, for the same satellite and instant, so a new pick or
// a scrub never shows another's.
const props = defineProps({
  lat: { type: Number, default: null },
  lon: { type: Number, default: null },
  /** Whether the view is the one showing; each showing takes a new still. */
  active: { type: Boolean, default: false },
  /** The swath it sees, in km: drawn to scale on the ground when known. */
  swathKm: { type: Number, default: null },
  /** The satellite's NORAD id: a track for another is never drawn. */
  noradId: { type: [String, Number], default: null },
  /**
   * Its ground track now: `() => {noradId, atMs, points}` or null
   * (the satellites layer's `groundTrack`).
   */
  groundTrack: { type: Function, default: null },
});

const hasSwath = computed(() => Number.isFinite(props.swathKm) && props.swathKm > 0);

const CLOSE_ZOOM = 13;
const WIDE_ZOOM = 4;

const root = ref(null);
/** The view's laid-out width, or the usual one before layout. */
function viewWidth() {
  const width = root.value?.getBoundingClientRect?.().width;
  return Number.isFinite(width) && width > 0 ? width : GROUND_VIEW_WIDTH_PX;
}

/** The ground track for this satellite now, or null (keyed: its id and instant). */
function trackNow() {
  let track = null;
  try {
    track = props.groundTrack?.() ?? null;
  } catch {
    track = null;
  }
  if (!Array.isArray(track?.points) || track.points.length < 2 || !Number.isFinite(track.atMs)) return null;
  if (props.noradId == null || String(track.noradId) !== String(props.noradId)) return null;
  return { noradId: String(track.noradId), atMs: track.atMs, points: track.points };
}

/** The spot the still was taken at, how close it looks and what is near. */
const spot = ref(null);
let taking = 0;
let takenAt = 0;
let framedWidth = 0;
async function take() {
  if (!Number.isFinite(props.lat) || !Number.isFinite(props.lon)) return;
  // Taken with the still: its centre is where the satellite is at the
  // track's instant, so the dot, the ground and the track agree.
  const track = trackNow();
  const centre = track ? groundTrackPaths(track.points, track.atMs, 0)?.centre : null;
  const lat = centre ? centre.latitude : props.lat;
  const lon = centre ? centre.longitude : props.lon;
  const turn = ++taking;
  takenAt = Date.now();
  let city = null;
  try {
    city = await nearestCity(lat, lon, { radiusKm: 40, nearKm: 15 });
  } catch {
    city = null;
  }
  if (turn !== taking) return;
  framedWidth = hasSwath.value ? viewWidth() : 0;
  const frame = hasSwath.value ? groundFrame(lat, props.swathKm, framedWidth) : null;
  const zoom = frame ? frame.zoom : city ? CLOSE_ZOOM : WIDE_ZOOM;
  spot.value = { lat, lon, zoom, scale: frame?.scale ?? 1, near: city?.name || '', track };
  if (city?.name) return;
  // The still is already visible while bundled geography names this point.
  const place = await placeBelow(lat, lon).catch(() => null);
  if (turn === taking && place?.name) {
    spot.value = { ...spot.value, near: place.division || place.name };
  }
}
watch(
  () => props.active,
  (shown) => {
    if (shown) void take();
    else taking++; // Discard a city lookup that started while this card was visible.
  },
  { immediate: true },
);
// Resizing changes the scale of the current still, not its location or age.
watch(
  () => props.active && hasSwath.value && root.value,
  (element, _, onCleanup) => {
    if (!element || typeof ResizeObserver !== 'function') return;
    const observer = new ResizeObserver(([entry]) => {
      const width = entry.contentRect.width;
      if (!spot.value || !props.active || !hasSwath.value || width <= 0 || width === framedWidth) return;
      const { zoom, scale } = groundFrame(spot.value.lat, props.swathKm, width);
      framedWidth = width;
      spot.value = { ...spot.value, zoom, scale };
    });
    observer.observe(element);
    onCleanup(() => observer.disconnect());
  },
);
// A swath that only becomes known after the still was taken reframes it.
watch(hasSwath, (now) => now && props.active && take());
// Another satellite: a new still and its own track at once.
watch(
  () => props.noradId,
  (id, was) => {
    if (props.active && String(id ?? '') !== String(was ?? '')) void take();
  },
);
// The ground under the craft moves on (several kilometres a second), so the
// still is taken again while it shows once the craft has gone a quarter of
// its swath (25 km without one) from it, at most every RETAKE_MS: the
// picture and its label stay on the ground it sees now, as Nearby does.
const RETAKE_MS = 30_000;
// With a ground track drawn: faster than any satellite's ground track
// (about 8 km/s in low orbit), a move this far since the still is the clock
// jumping (a scrub), retaken at once so the still and its track show the
// instant now shown.
const GROUND_SPEED_MAX_KM_S = 8;
watch(
  () => [props.lat, props.lon],
  ([lat, lon]) => {
    const was = spot.value;
    if (!props.active || !was || !Number.isFinite(lat) || !Number.isFinite(lon)) return;
    const reach = hasSwath.value ? props.swathKm / 4 : 25;
    const movedKm = greatCircleKm(was, { lat, lon });
    if (movedKm <= reach) return;
    const sinceMs = Date.now() - takenAt;
    const jumped = Boolean(was.track) && movedKm > reach + (GROUND_SPEED_MAX_KM_S * Math.max(sinceMs, 1000)) / 1000;
    if (sinceMs < RETAKE_MS && !jumped) return;
    void take();
  },
);

const look = cardImagery();
const onMap = computed(() => Boolean(look && spot.value) && onTileMap(spot.value.lat));
const block = computed(() => (spot.value ? imageryBlock(look, spot.value.lat, spot.value.lon, spot.value.zoom) : { tiles: [], labels: [] }));
const credit = imageryCredit(look);

// The geographic boundary uses the same origin, zoom and scale as the tiles.
const swath = computed(() => {
  if (!hasSwath.value || !onMap.value) return null;
  const { lat, lon, zoom } = spot.value;
  return swathPaths(lat, lon, props.swathKm, zoom);
});

// The track and its arrow, in the same tile pixels as the swath.
const track = computed(() => {
  if (!onMap.value || !spot.value?.track) return null;
  const { zoom, scale, track: taken } = spot.value;
  return groundTrackPaths(taken.points, taken.atMs, zoom, { scale });
});
const TRACK_SVG_STYLE = 'position: absolute; top: 0; left: 0; width: 1px; height: 1px; overflow: visible; pointer-events: none';

const where = computed(() => {
  if (!spot.value) return '';
  const { lat, lon } = spot.value;
  return `${Math.abs(lat).toFixed(2)}°${lat >= 0 ? 'N' : 'S'} ${Math.abs(lon).toFixed(2)}°${lon >= 0 ? 'E' : 'W'}`;
});
</script>

<template>
  <div ref="root" class="satellite-ground" :class="{ 'satellite-ground--no-imagery': !look }">
    <div :key="where" class="satellite-ground__map" aria-hidden="true">
      <div class="satellite-ground__scale" :style="spot && spot.scale !== 1 ? { transform: `scale(${spot.scale})` } : undefined">
        <div class="satellite-ground__imagery">
          <img v-for="tile in block.tiles" crossorigin="anonymous" :key="tile.key" class="satellite-ground__tile" :src="tile.src" alt="" draggable="false" :style="{ transform: `translate(${tile.left}px, ${tile.top}px)` }" />
          <img v-for="tile in block.labels" crossorigin="anonymous" :key="`labels-${tile.key}`" class="satellite-ground__tile satellite-ground__tile--labels" :src="tile.src" alt="" draggable="false" :style="{ transform: `translate(${tile.left}px, ${tile.top}px)` }" />
        </div>
        <svg v-if="swath" class="satellite-ground__swath" aria-hidden="true">
          <path class="satellite-ground__swath-fill" :d="swath.fill" />
          <path class="satellite-ground__swath-edge" :d="swath.outline" />
        </svg>
        <svg v-if="track" class="satellite-ground__track" :style="TRACK_SVG_STYLE" :data-norad-id="spot.track.noradId" :data-at-ms="spot.track.atMs" aria-hidden="true">
          <path class="satellite-ground__track-line" :d="track.path" fill="none" stroke="rgba(255, 230, 0, 0.85)" stroke-width="1.5" stroke-linejoin="round" stroke-linecap="round" vector-effect="non-scaling-stroke" />
          <path v-if="track.arrow" class="satellite-ground__track-arrow" :d="track.arrow" fill="rgba(255, 230, 0, 0.95)" stroke="none" />
        </svg>
      </div>
    </div>
    <span v-if="onMap" class="satellite-ground__point" aria-hidden="true"></span>
    <span v-if="spot" class="satellite-ground__label"><strong>{{ spot.near ? `${spot.near} · ${where}` : where }}</strong></span>
    <details v-if="onMap" class="satellite-ground__credit">
      <summary class="map-credit">{{ credit.short }}</summary>
      <small class="map-credit">{{ credit.full }}</small>
    </details>
  </div>
</template>
