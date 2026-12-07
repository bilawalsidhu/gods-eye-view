/**
 * Coastal landing micro-node sprite (shared single white texture tinted per
 * item via `color`) and legacy map pin image for GeoJSON points that ask for
 * an explicit `marker-size`.
 */

/** A colour byte as the default renderer writes it into CSS. */
const byte = (value) => (value === 1 ? 255 : (value * 256) | 0);

/** A renderer colour `[r, g, b, a]` as the default renderer writes it in CSS. */
function css([r, g, b, a = 1]) {
  return a === 1
    ? `rgb(${byte(r)},${byte(g)},${byte(b)})`
    : `rgba(${byte(r)},${byte(g)},${byte(b)},${a})`;
}

/** The colour brightened by `amount` (0..1) toward white, alpha kept. */
function brighten([r, g, b, a = 1], amount) {
  const keep = 1 - amount;
  return [1 - (1 - r) * keep, 1 - (1 - g) * keep, 1 - (1 - b) * keep, a];
}

/** The default renderer's pin outline (`PinBuilder`), on a 24 px square. */
const PIN_PATH =
  'M6.72 0.422L17.28 0.422C18.553 0.422 19.577 1.758 19.577 3.415' +
  'L19.577 10.973C19.577 12.63 18.553 13.966 17.282 13.966L14.386 14.008' +
  'L11.826 23.578L9.614 14.008L6.719 13.965' +
  'C5.446 13.983 4.422 12.629 4.422 10.972L4.422 3.416' +
  'C4.423 1.76 5.447 0.423 6.718 0.423Z';

const pins = new Map();
let cachedNode = null;

/**
 * Single cached white 32×32 radial-glow sprite for flush coastal landing
 * micro-nodes. Tinted per item via `IconItem.color`, so every landing shares
 * one texture atlas entry: crisp luminous core, bright inner ring, and soft
 * radial halo that reads cleanly from orbit and up close.
 * @returns {import('../../render/contract/draw').ImageRef}
 */
export function cableNodeImage() {
  if (cachedNode) return cachedNode;
  const key = 'cable-node:32';
  if (typeof document !== 'undefined' && document.createElement) {
    const size = 32;
    const center = size / 2;
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    if (context) {
      // Soft radial glow halo from ring edge out to 15 px.
      const halo = context.createRadialGradient(
        center,
        center,
        4.5,
        center,
        center,
        15,
      );
      halo.addColorStop(0, 'rgba(255,255,255,0.38)');
      halo.addColorStop(0.45, 'rgba(255,255,255,0.14)');
      halo.addColorStop(1, 'rgba(255,255,255,0)');
      context.fillStyle = halo;
      context.beginPath();
      context.arc(center, center, 15, 0, Math.PI * 2);
      context.fill();

      // Luminous inner ring (radius 5.5 px).
      context.fillStyle = 'rgba(255,255,255,0.85)';
      context.beginPath();
      context.arc(center, center, 5.5, 0, Math.PI * 2);
      context.fill();

      // Hot center core (radius 3.2 px).
      context.fillStyle = 'rgba(255,255,255,1)';
      context.beginPath();
      context.arc(center, center, 3.2, 0, Math.PI * 2);
      context.fill();
    }
    cachedNode = { canvas, key };
  } else {
    cachedNode = {
      svg:
        '<svg xmlns="http://www.w3.org/2000/svg" width="32" height="32" viewBox="0 0 32 32">' +
        '<defs><radialGradient id="g" cx="50%" cy="50%" r="50%">' +
        '<stop offset="28%" stop-color="#ffffff" stop-opacity="0.38"/>' +
        '<stop offset="65%" stop-color="#ffffff" stop-opacity="0.14"/>' +
        '<stop offset="100%" stop-color="#ffffff" stop-opacity="0"/>' +
        '</radialGradient></defs>' +
        '<circle cx="16" cy="16" r="15" fill="url(#g)"/>' +
        '<circle cx="16" cy="16" r="5.5" fill="#ffffff" fill-opacity="0.85"/>' +
        '<circle cx="16" cy="16" r="3.2" fill="#ffffff"/>' +
        '</svg>',
    };
  }
  return cachedNode;
}

/**
 * The pin image for a colour and size (pixels square), one per look: a
 * canvas where there is a document, else the same pin as SVG.
 * @param {[number, number, number, number]} color Renderer colour.
 * @param {number} size
 * @returns {import('../../render/contract/draw').ImageRef}
 */
export function cablePinImage(color, size) {
  const fill = css(color);
  const stroke = css(brighten(color, 0.6));
  const key = `cable-pin:${fill}:${stroke}:${size}`;
  let image = pins.get(key);
  if (image) return image;
  if (typeof document !== 'undefined' && document.createElement) {
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const context = canvas.getContext('2d');
    context.save();
    context.scale(size / 24, size / 24);
    context.fillStyle = fill;
    context.strokeStyle = stroke;
    context.lineWidth = 0.846;
    const path = new Path2D(PIN_PATH);
    context.fill(path);
    context.stroke(path);
    context.restore();
    image = { canvas, key };
  } else {
    image = {
      svg:
        `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">` +
        `<path d="${PIN_PATH}" fill="${fill}" stroke="${stroke}" stroke-width="0.846"/></svg>`,
    };
  }
  pins.set(key, image);
  return image;
}
