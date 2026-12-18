

import * as Cesium from 'cesium';
import { registerPickOwner } from './pickRegistry.js';

registerPickOwner('trails', (pickedId) => String(pickedId).startsWith('gev-trail:'));

/** @type {number} Uniquifier for trail entity ids (Cesium requires unique entity ids). */
let _trailSeq = 0;

const TRAIL_ALPHA = 0.85;

const TRAIL_OCCLUDED_ALPHA = 0.4;

const MIN_SEGMENT_DISTANCE_SQ = 0.01;

/**
 * Create an always-visible polyline trail bound to a viewer.
 * @param {Cesium.Viewer} viewer - Viewer whose entity collection owns the trail.
 * @param {object} options - Trail options.
 * @param {string} options.color - CSS color string for the trail hue.
 * @param {number} [options.width=2.5] - Polyline width in pixels.
 * @returns {{setPositions: function(Cesium.Cartesian3[]): void, setVisible: function(boolean): void, clear: function(): void, destroy: function(): void}}
 *   Trail handle: setPositions replaces the geometry, setVisible temporarily
 *   hides it without discarding history, clear empties it, and destroy removes
 *   the entity permanently.
 */
export function createTrail(viewer, { color, width = 2.5 }) {
  const baseColor = Cesium.Color.fromCssColorString(color);
  /** @type {Cesium.Cartesian3[]} Current deduped positions (owned copy). */
  let current = [];
  let destroyed = false;
  let visible = true;
  /** @type {Cesium.Entity|null} */
  let entity = null;

  function ensureEntity() {
    if (entity || destroyed || !viewer || viewer.isDestroyed()) return;
    entity = viewer.entities.add({
      id: `gev-trail:${++_trailSeq}`,
      show: visible,
      polyline: {

        positions: new Cesium.CallbackProperty(() => current, false),
        width,
        material: baseColor.withAlpha(TRAIL_ALPHA),

        depthFailMaterial: baseColor.withAlpha(TRAIL_OCCLUDED_ALPHA),

        arcType: Cesium.ArcType.GEODESIC,
      },
    });
  }

  return {
    /**
     * Replace the trail geometry with a chronological position list
     * (oldest first). Fewer than 2 distinct positions clears the trail.
     * @param {Cesium.Cartesian3[]} cartesians - Positions, oldest -> newest.
     */
    setPositions(cartesians) {
      if (destroyed || !viewer || viewer.isDestroyed()) return;

      const positions = [];
      for (const position of Array.isArray(cartesians) ? cartesians : []) {
        if (!position) continue;
        const last = positions[positions.length - 1];
        if (last && Cesium.Cartesian3.distanceSquared(last, position) < MIN_SEGMENT_DISTANCE_SQ) continue;
        positions.push(position);
      }
      current = positions.length >= 2 ? positions : [];
      ensureEntity();
    },

    setVisible(nextVisible) {
      visible = nextVisible !== false;
      if (entity) entity.show = visible;
    },

    clear() {
      current = [];
    },

    destroy() {
      destroyed = true;
      current = [];
      if (entity && viewer && !viewer.isDestroyed()) {
        try { viewer.entities.remove(entity); } catch {                 }
      }
      entity = null;
    },
  };
}
