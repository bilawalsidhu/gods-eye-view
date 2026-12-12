/**
 * @module data/geojsonPins
 * @description The map pins a GeoJSON point stands on, drawn as the default
 * renderer's GeoJSON loader drew them: its pin shape in the marker colour,
 * outlined in that colour brightened, and a simplestyle `marker-symbol`
 * stamped on it in white outlined in black: a single character as bold
 * text, anything longer as that Maki icon from the renderer's assets. A
 * symbol that cannot be drawn leaves the plain pin, as the loader did.
 */

/** The pin's outline, in its own 24-unit box. */
const PIN_PATH =
  'M6.72 0.422L17.28 0.422C18.553 0.422 19.577 1.758 19.577 3.415L19.577 10.973' +
  'C19.577 12.63 18.553 13.966 17.282 13.966L14.386 14.008L11.826 23.578L9.614 14.008' +
  'L6.719 13.965C5.446 13.983 4.422 12.629 4.422 10.972L4.422 3.416C4.423 1.76 5.447 0.423 6.718 0.423Z';

/** A colour channel as a CSS byte, as the default renderer writes one. */
const cssByte = (value) => (value === 1 ? 255 : (value * 256) | 0);

/** `[r, g, b, a]` as the default renderer writes a CSS colour. */
export function pinCss([r, g, b, a]) {
  return a === 1
    ? `rgb(${cssByte(r)},${cssByte(g)},${cssByte(b)})`
    : `rgba(${cssByte(r)},${cssByte(g)},${cssByte(b)},${a})`;
}

/** `rgba` brightened by 0.6, as the pin's outline is. */
const brighter = (rgba) => [
  1 - (1 - rgba[0]) * 0.4,
  1 - (1 - rgba[1]) * 0.4,
  1 - (1 - rgba[2]) * 0.4,
  rgba[3],
];

/** `[r, g, b, a]` as the plain pin has always written it, alpha and all. */
const svgCss = ([r, g, b, a]) =>
  `rgba(${cssByte(r)},${cssByte(g)},${cssByte(b)},${a})`;

/**
 * The plain pin at `size` pixels in `rgba`, as SVG.
 * @param {number[]} rgba
 * @param {number} size
 * @returns {{svg: string}}
 */
export function plainPin(rgba, size) {
  return {
    svg:
      `<svg xmlns="http://www.w3.org/2000/svg" width="${size}" height="${size}" viewBox="0 0 24 24">` +
      `<path d="${PIN_PATH}" fill="${svgCss(rgba)}" stroke="${svgCss(brighter(rgba))}" stroke-width="0.846"/></svg>`,
  };
}

/**
 * Draw the pin, as the loader's pin builder does.
 * @param {CanvasRenderingContext2D} context
 * @param {number[]} rgba
 * @param {number} size
 */
function drawPin(context, rgba, size) {
  context.save();
  context.scale(size / 24, size / 24);
  context.fillStyle = pinCss(rgba);
  context.strokeStyle = pinCss(brighter(rgba));
  context.lineWidth = 0.846;
  context.beginPath();
  context.moveTo(6.72, 0.422);
  context.lineTo(17.28, 0.422);
  context.bezierCurveTo(18.553, 0.422, 19.577, 1.758, 19.577, 3.415);
  context.lineTo(19.577, 10.973);
  context.bezierCurveTo(19.577, 12.63, 18.553, 13.966, 17.282, 13.966);
  context.lineTo(14.386, 14.008);
  context.lineTo(11.826, 23.578);
  context.lineTo(9.614, 14.008);
  context.lineTo(6.719, 13.965);
  context.bezierCurveTo(5.446, 13.983, 4.422, 12.629, 4.422, 10.972);
  context.lineTo(4.422, 3.416);
  context.bezierCurveTo(4.423, 1.76, 5.447, 0.423, 6.718, 0.423);
  context.closePath();
  context.fill();
  context.stroke();
  context.restore();
}

/**
 * Stamp `image` on the pin's head: only its alpha counts, drawn white with
 * a one-pixel black edge, as the loader's pin builder stamps it.
 * @param {CanvasRenderingContext2D} context
 * @param {{width: number, height: number}} image
 * @param {number} size
 */
function drawIcon(context, image, size) {
  const imageSize = size / 2.5;
  let sizeX = imageSize;
  let sizeY = imageSize;
  if (image.width > image.height)
    sizeY = imageSize * (image.height / image.width);
  else if (image.width < image.height)
    sizeX = imageSize * (image.width / image.height);
  const x = Math.round((size - sizeX) / 2);
  const y = Math.round((7 / 24) * size - sizeY / 2);

  context.globalCompositeOperation = 'destination-out';
  context.drawImage(image, x - 1, y, sizeX, sizeY);
  context.drawImage(image, x, y - 1, sizeX, sizeY);
  context.drawImage(image, x + 1, y, sizeX, sizeY);
  context.drawImage(image, x, y + 1, sizeX, sizeY);

  context.globalCompositeOperation = 'destination-over';
  context.fillStyle = 'rgb(0,0,0)';
  context.fillRect(x - 1, y - 1, sizeX + 2, sizeY + 2);

  context.globalCompositeOperation = 'destination-out';
  context.drawImage(image, x, y, sizeX, sizeY);

  context.globalCompositeOperation = 'destination-over';
  context.fillStyle = 'rgb(255,255,255)';
  context.fillRect(x - 1, y - 2, sizeX + 2, sizeY + 2);
}

/**
 * `text` written white on a canvas just big enough for it, in `font`, as
 * the default renderer writes text to a canvas.
 * @param {(width: number, height: number) => HTMLCanvasElement} makeCanvas
 * @param {string} text
 * @param {string} font
 */
function textCanvas(makeCanvas, text, font) {
  const canvas = makeCanvas(1, 1);
  let context = canvas.getContext('2d', { willReadFrequently: true });
  context.font = font;
  const metrics = context.measureText(text);
  const blank = !/\S/.test(text);
  const ascent = blank ? 0 : Math.round(metrics.actualBoundingBoxAscent);
  const descent = blank ? 0 : Math.round(metrics.actualBoundingBoxDescent);
  const height = blank ? 0 : Math.max(ascent + descent, 1);
  const x = blank ? 0 : Math.round(metrics.actualBoundingBoxLeft);
  canvas.width = Math.ceil(metrics.width) + x;
  canvas.height = height;
  // Resizing a canvas resets its context's state.
  context = canvas.getContext('2d', { willReadFrequently: true });
  context.font = font;
  context.lineJoin = 'round';
  context.lineWidth = 1;
  context.imageSmoothingEnabled = false;
  context.fillStyle = 'rgb(255,255,255)';
  context.fillText(text, x, ascent);
  return canvas;
}

/** The renderer's script on the page, and the folder it is served from. */
const RENDERER_SCRIPT = /((?:.*\/)|^)Cesium\.js(?:\?|#|$)/;

/**
 * Where the renderer's assets are served, as the renderer finds them: the
 * `CESIUM_BASE_URL` global, else the folder of its script on the page; null
 * when neither says (a renderer bundled as modules, which finds them from
 * its own module address).
 */
function assetBase() {
  const document = globalThis.document;
  let base = globalThis.CESIUM_BASE_URL;
  if (typeof base !== 'string' || !base) {
    base = null;
    for (const script of document?.getElementsByTagName?.('script') ?? []) {
      const found = RENDERER_SCRIPT.exec(script.getAttribute?.('src') ?? '');
      if (found) {
        base = found[1];
        break;
      }
    }
  }
  if (base === null) return null;
  // The renderer reads its base as a folder, slash or not; a script beside
  // the page is in the page's own folder.
  if (base === '') base = './';
  else if (!base.endsWith('/')) base += '/';
  try {
    return new URL(base, document?.baseURI).href;
  } catch {
    return null;
  }
}

/**
 * The Maki icon `id` from the renderer's assets, or null when it cannot be
 * loaded.
 * @param {string} id
 * @param {AbortSignal} [signal]
 * @returns {Promise<ImageBitmap|null>}
 */
export async function loadMaki(id, signal) {
  const base = assetBase();
  if (!base || typeof globalThis.createImageBitmap !== 'function') return null;
  try {
    const url = new URL(
      `Assets/Textures/maki/${encodeURIComponent(id)}.png`,
      base,
    );
    const response = await fetch(url, signal ? { signal } : undefined);
    if (!response.ok) return null;
    return await globalThis.createImageBitmap(await response.blob());
  } catch {
    return null;
  }
}

/** A canvas on the page, when there is one to draw on. */
function documentCanvas(width, height) {
  const canvas = globalThis.document.createElement('canvas');
  canvas.width = width;
  canvas.height = height;
  return canvas;
}

/**
 * Makes the pins a set of points stands on. Symbols are loaded first
 * (`load`), so the pins can then be made at once (`pin`).
 * @param {object} [options]
 * @param {(width: number, height: number) => HTMLCanvasElement} [options.makeCanvas]
 *   Default: a canvas on the page; without a page every pin is plain.
 * @param {(id: string, signal?: AbortSignal) => Promise<object|null>} [options.loadIcon]
 *   A Maki icon by id. Default: from the renderer's assets.
 */
export function createGeojsonPins({ makeCanvas, loadIcon = loadMaki } = {}) {
  const canvasFor =
    makeCanvas ??
    (typeof globalThis.document?.createElement === 'function'
      ? documentCanvas
      : null);
  /** Maki icons by id; null for one that failed. */
  const icons = new Map();
  const pins = new Map();

  return {
    /** Let go of every pin and icon made so far. */
    clear() {
      icons.clear();
      pins.clear();
    },

    /**
     * Load the icons `symbols` need. One that fails stays the plain pin.
     * @param {Iterable<unknown>} symbols `marker-symbol` values.
     * @param {{signal?: AbortSignal}} [options] Ends the loads early.
     */
    async load(symbols, { signal } = {}) {
      if (!canvasFor) return;
      const wanted = new Set();
      for (const symbol of symbols)
        if (isIconSymbol(symbol) && !icons.has(String(symbol)))
          wanted.add(String(symbol));
      await Promise.all(
        [...wanted].map(async (id) => {
          const icon = await Promise.resolve()
            .then(() => loadIcon(id, signal))
            .catch(() => null);
          // An aborted load is not a missing icon: a later load asks again.
          if (!signal?.aborted) icons.set(id, icon ?? null);
        }),
      );
    },

    /**
     * The pin for a marker: its colour, size and symbol (none for the
     * plain pin). One image per distinct marker, shared.
     * @param {{color: number[], size: number, symbol?: unknown}} marker
     * @returns {import('../render/contract/draw').ImageRef}
     */
    pin({ color, size, symbol }) {
      const drawn = hasSymbol(symbol) && canvasFor ? symbol : undefined;
      const key = JSON.stringify([stampKey(drawn), color, size]);
      let image = pins.get(key);
      if (!image) {
        image = symbolPin(drawn, color, size) ?? plainPin(color, size);
        pins.set(key, image);
      }
      return image;
    },
  };

  function symbolPin(symbol, color, size) {
    if (symbol === undefined) return null;
    let stamp;
    if (isIconSymbol(symbol)) {
      stamp = icons.get(String(symbol));
      if (!stamp) return null;
    } else
      stamp = textCanvas(
        canvasFor,
        symbol.toUpperCase(),
        `bold ${size}px sans-serif`,
      );
    const canvas = canvasFor(size, size);
    const context = canvas.getContext('2d');
    drawPin(context, color, size);
    drawIcon(context, stamp, size);
    return {
      canvas,
      key: `geojson-pin:${JSON.stringify([stampKey(symbol), color, size])}`,
    };
  }
}

/** Whether a `marker-symbol` asks for a symbol, as the loader reads one. */
const hasSymbol = (symbol) => symbol !== undefined && symbol !== null;

/**
 * What a symbol stamps, as the loader's pin builder told its pins apart:
 * text by its upper-cased character, an icon by its id.
 */
const stampKey = (symbol) =>
  symbol === undefined
    ? null
    : isIconSymbol(symbol)
      ? ['icon', String(symbol)]
      : ['text', symbol.toUpperCase()];

/** Whether a symbol is an icon (anything but a single-character string). */
const isIconSymbol = (symbol) =>
  hasSymbol(symbol) && !(typeof symbol === 'string' && symbol.length === 1);

/* ------------------------------------------------------------------ *
 * Shared cached tactical badge & micro-dot SVG sprites (48 px source,
 * rasterised once per unique visual key into the shared GPU icon atlas).
 * ------------------------------------------------------------------ */

const BADGE_SVG_CACHE = new Map();
const BADGE_DISC_FILL = '#0a0e12';
const BADGE_DISC_ALPHA = 0.85;
const BADGE_HALO_STROKE = 'rgba(4,10,14,0.68)';

function badgeGlyphMarkup(glyph, color, discFill) {
  if (glyph === 'datacenter') {
    // Three crisp filled 22x4 server-rack bars with 3.5 source px gaps
    // (1.75 px drawn at 24 px) and knocked-out LED dots in discFill.
    return (
      `<rect x="13" y="14.5" width="22" height="4" rx="1.5" fill="${color}"/>` +
      `<circle cx="31.5" cy="16.5" r="1.3" fill="${discFill}"/>` +
      `<rect x="13" y="22" width="22" height="4" rx="1.5" fill="${color}"/>` +
      `<circle cx="31.5" cy="24" r="1.3" fill="${discFill}"/>` +
      `<rect x="13" y="29.5" width="22" height="4" rx="1.5" fill="${color}"/>` +
      `<circle cx="31.5" cy="31.5" r="1.3" fill="${discFill}"/>`
    );
  }
  if (glyph === 'dam') {
    // Curved hydro arch, three crisp vertical gate bars clear of arch and waterline.
    return (
      `<path d="M14 16 Q24 22.5 34 16" fill="none" stroke="${color}" stroke-width="3.2" stroke-linecap="round" stroke-linejoin="round"/>` +
      `<line x1="18.5" y1="22" x2="18.5" y2="27.5" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>` +
      `<line x1="24" y1="23" x2="24" y2="27.5" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>` +
      `<line x1="29.5" y1="22" x2="29.5" y2="27.5" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>` +
      `<line x1="15" y1="32" x2="33" y2="32" stroke="${color}" stroke-width="2.6" stroke-linecap="round" opacity="0.9"/>`
    );
  }
  if (glyph === 'airfield') {
    // Minimalist upward delta jet silhouette for military airfields.
    return `<path d="M24 12 L27 21 L35 26 L35 29 L26.6 26.8 L26.2 32.5 L29.5 34.5 L29.5 36.5 L24 35 L18.5 36.5 L18.5 34.5 L21.8 32.5 L21.4 26.8 L13 29 L13 26 L21 21 Z" fill="${color}"/>`;
  }
  if (glyph === 'naval_base') {
    // Minimalist naval anchor glyph (ring, stem, crossbar, curved fluke).
    return (
      `<circle cx="24" cy="14.5" r="2.6" fill="none" stroke="${color}" stroke-width="2.4"/>` +
      `<line x1="24" y1="17.2" x2="24" y2="34" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>` +
      `<line x1="18" y1="21.5" x2="30" y2="21.5" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/>` +
      `<path d="M15.5 28.5 Q18.5 35 24 35 Q29.5 35 32.5 28.5" fill="none" stroke="${color}" stroke-width="2.6" stroke-linecap="round"/>`
    );
  }
  if (glyph === 'range') {
    // Minimalist tactical target reticle (ring + 4 cardinal ticks + center pip).
    return (
      `<circle cx="24" cy="24" r="7.5" fill="none" stroke="${color}" stroke-width="2.4"/>` +
      `<line x1="24" y1="12.5" x2="24" y2="16.5" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/>` +
      `<line x1="24" y1="31.5" x2="24" y2="35.5" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/>` +
      `<line x1="12.5" y1="24" x2="16.5" y2="24" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/>` +
      `<line x1="31.5" y1="24" x2="35.5" y2="24" stroke="${color}" stroke-width="2.4" stroke-linecap="round"/>` +
      `<circle cx="24" cy="24" r="2.4" fill="${color}"/>`
    );
  }
  if (glyph === 'military_land') {
    // Minimalist tactical 5-point star for military bases and installations.
    return `<polygon points="24,13 27.1,19.8 34.5,20.7 29,25.8 30.5,33.2 24,29.5 17.5,33.2 19,25.8 13.5,20.7 20.9,19.8" fill="${color}"/>`;
  }
  if (glyph === 'places_candidate') {
    // Minimalist hollow diamond waypoint for candidate defense sites.
    return `<polygon points="24,14.5 33.5,24 24,33.5 14.5,24" fill="none" stroke="${color}" stroke-width="2.6" stroke-linejoin="round"/>`;
  }
  if (glyph === 'earthquake') {
    // Concentric seismic ring with solid epicenter core.
    return (
      `<circle cx="24" cy="24" r="9.5" fill="none" stroke="${color}" stroke-width="2.6" opacity="0.78"/>` +
      `<circle cx="24" cy="24" r="4.5" fill="${color}"/>`
    );
  }
  // Default crisp geometric dot for generic surface sites.
  return `<circle cx="24" cy="24" r="5" fill="${color}"/>`;
}

/**
 * A tactical badge glyph's SVG markup (datacenter, dam, airfield, naval base,
 * range, military land, candidate site, earthquake, or a plain dot), centred
 * on (24, 24) in a 48-unit square and drawn for a disc of radius 19.5; pass
 * `scale` to fit a smaller disc. Atlas badges (`data/atlasMarkers.js`) draw
 * these glyphs on their stems.
 * @param {string} glyph Glyph name.
 * @param {string} color Glyph colour.
 * @param {string} [discFill] The disc colour the glyph knocks out of.
 * @param {number} [scale=1] Scale about the centre.
 * @returns {string} SVG markup.
 */
export function tacticalGlyphMarkup(
  glyph,
  color,
  discFill = BADGE_DISC_FILL,
  scale = 1,
) {
  const markup = badgeGlyphMarkup(glyph, color, discFill);
  return scale === 1
    ? markup
    : `<g transform="translate(24 24) scale(${scale}) translate(-24 -24)">${markup}</g>`;
}

/**
 * Shared cached dark circular tactical badge SVG (48x48 source for crisp 24 px
 * display at 2x DPR). Unified dark-glass circle (`rgba(10,14,18,0.85)`, 1.5 px
 * drawn colored ring, crisp inner glyph) shared across Data Centers, Dams, and
 * Mapped Military Installations.
 * @param {object} options
 * @param {string} [options.glyph='site']
 * @param {string} [options.accent='#c9a36a']
 * @param {string} [options.glyphColor]
 * @param {string} [options.discFill='#0a0e12']
 * @returns {{svg: string}}
 */
export function tacticalBadgeSvg({
  glyph = 'site',
  accent = '#c9a36a',
  glyphColor = accent,
  discFill = BADGE_DISC_FILL,
} = {}) {
  const key = `badge:${glyph}:${accent}:${glyphColor}:${discFill}`;
  let cached = BADGE_SVG_CACHE.get(key);
  if (!cached) {
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">` +
      `<circle cx="24" cy="24" r="22.4" fill="${BADGE_HALO_STROKE}"/>` +
      `<circle cx="24" cy="24" r="19.5" fill="${discFill}" fill-opacity="${BADGE_DISC_ALPHA}" stroke="${accent}" stroke-opacity="0.94" stroke-width="3"/>` +
      badgeGlyphMarkup(glyph, glyphColor, discFill) +
      `</svg>`;
    cached = Object.freeze({ svg });
    BADGE_SVG_CACHE.set(key, cached);
  }
  return cached;
}

/**
 * Shared cached rimless luminous alpha-glow dot SVG (48x48 source drawn at
 * 24 px -> 2 source units = 1 CSS px). Renders a smooth 3-stop radial halo
 * behind a solid core and optional subtle white hot-spot pip, with zero dark
 * outline or backing ring.
 * @param {object} [options]
 * @param {string} [options.core='#5dff8f']
 * @param {string} [options.halo]
 * @param {boolean} [options.pip=false]
 * @param {number} [options.coreRadius=5.8]
 * @param {number} [options.haloRadius=17.5]
 * @param {number} [options.edgeOpacity=0.55]
 * @param {number} [options.midOpacity=0.22]
 * @param {number} [options.midStop=60]
 * @returns {{svg: string}}
 */
export function glowDotSvg({
  core = '#5dff8f',
  halo = core,
  pip = false,
  coreRadius = 5.8,
  haloRadius = 17.5,
  edgeOpacity = 0.55,
  midOpacity = 0.22,
  midStop = 60,
} = {}) {
  const key = `glow:${core}:${halo}:${pip ? 1 : 0}:${coreRadius}:${haloRadius}:${edgeOpacity}:${midOpacity}:${midStop}`;
  let cached = BADGE_SVG_CACHE.get(key);
  if (!cached) {
    const gradId = 'gd';
    const pipEl = pip
      ? `<circle cx="24" cy="24" r="2.0" fill="#ffffff" fill-opacity="0.92"/>`
      : '';
    const corePct = Math.round((coreRadius / Math.max(1, haloRadius)) * 100);
    const midPct = Math.max(corePct + 1, Math.min(99, midStop));
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">` +
      `<defs><radialGradient id="${gradId}" cx="50%" cy="50%" r="50%">` +
      `<stop offset="0%" stop-color="${halo}" stop-opacity="${edgeOpacity}"/>` +
      `<stop offset="${corePct}%" stop-color="${halo}" stop-opacity="${edgeOpacity}"/>` +
      `<stop offset="${midPct}%" stop-color="${halo}" stop-opacity="${midOpacity}"/>` +
      `<stop offset="100%" stop-color="${halo}" stop-opacity="0"/>` +
      `</radialGradient></defs>` +
      `<circle cx="24" cy="24" r="${haloRadius}" fill="url(#${gradId})"/>` +
      `<circle cx="24" cy="24" r="${coreRadius}" fill="${core}"/>` +
      pipEl +
      `</svg>`;
    cached = Object.freeze({ svg });
    BADGE_SVG_CACHE.set(key, cached);
  }
  return cached;
}

/**
 * Shared cached rimless crisp micro-dot SVG (48x48 source, zero dark rim,
 * zero halo) for orbital coverage fields.
 * @param {object} [options]
 * @param {string} [options.fill='#7dd3fc']
 * @param {number} [options.fillOpacity=0.92]
 * @param {number} [options.radius=7.5]
 * @returns {{svg: string}}
 */
export function crispDotSvg({
  fill = '#7dd3fc',
  fillOpacity = 0.92,
  radius = 7.5,
} = {}) {
  const key = `crisp:${fill}:${fillOpacity}:${radius}`;
  let cached = BADGE_SVG_CACHE.get(key);
  if (!cached) {
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">` +
      `<circle cx="24" cy="24" r="${radius}" fill="${fill}" fill-opacity="${fillOpacity}"/>` +
      `</svg>`;
    cached = Object.freeze({ svg });
    BADGE_SVG_CACHE.set(key, cached);
  }
  return cached;
}

/**
 * Shared cached rimless hollow ring SVG (48x48 source, zero dark backing,
 * zero fill, zero halo) for unverified/unknown CCTV feeds.
 * @param {object} [options]
 * @param {string} [options.stroke='#94a3b8']
 * @param {number} [options.strokeOpacity=0.85]
 * @param {number} [options.radius=5.5]
 * @param {number} [options.strokeWidth=2.0]
 * @returns {{svg: string}}
 */
export function cleanRingSvg({
  stroke = '#94a3b8',
  strokeOpacity = 0.85,
  radius = 5.5,
  strokeWidth = 2.0,
} = {}) {
  const key = `ring:${stroke}:${strokeOpacity}:${radius}:${strokeWidth}`;
  let cached = BADGE_SVG_CACHE.get(key);
  if (!cached) {
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">` +
      `<circle cx="24" cy="24" r="${radius}" fill="none" stroke="${stroke}" stroke-opacity="${strokeOpacity}" stroke-width="${strokeWidth}"/>` +
      `</svg>`;
    cached = Object.freeze({ svg });
    BADGE_SVG_CACHE.set(key, cached);
  }
  return cached;
}

/**
 * Shared cached solid micro-dot SVG (48x48 source, rasterised once per fill).
 * Scaled down by `scaleByDistance` with a crisp dark halo.
 * @param {object} [options]
 * @param {string} [options.fill='#ffffff']
 * @param {number} [options.fillOpacity=1]
 * @param {number} [options.radius=12]
 * @returns {{svg: string}}
 */
export function microDotSvg({
  fill = '#ffffff',
  fillOpacity = 1,
  radius = 12,
} = {}) {
  const key = `dot:${fill}:${fillOpacity}:${radius}`;
  let cached = BADGE_SVG_CACHE.get(key);
  if (!cached) {
    const haloRadius = Math.min(23, radius + 3.5);
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">` +
      `<circle cx="24" cy="24" r="${haloRadius}" fill="${BADGE_HALO_STROKE}"/>` +
      `<circle cx="24" cy="24" r="${radius}" fill="${fill}" fill-opacity="${fillOpacity}"/>` +
      `</svg>`;
    cached = Object.freeze({ svg });
    BADGE_SVG_CACHE.set(key, cached);
  }
  return cached;
}

/**
 * Shared cached hollow ring micro-dot SVG (48x48 source) for unknown feed states
 * so shape — not just muted colour — separates unknown from confirmed video/still.
 * @param {object} [options]
 * @param {string} [options.stroke='#7d8b99']
 * @param {number} [options.strokeOpacity=0.75]
 * @param {number} [options.radius=12]
 * @returns {{svg: string}}
 */
export function hollowDotSvg({
  stroke = '#7d8b99',
  strokeOpacity = 0.75,
  radius = 12,
} = {}) {
  const key = `hollow:${stroke}:${strokeOpacity}:${radius}`;
  let cached = BADGE_SVG_CACHE.get(key);
  if (!cached) {
    const strokeWidth = radius <= 9 ? 3.2 : radius <= 13 ? 4.2 : 5.5;
    const haloWidth = strokeWidth + 3.6;
    const svg =
      `<svg xmlns="http://www.w3.org/2000/svg" width="48" height="48" viewBox="0 0 48 48">` +
      `<circle cx="24" cy="24" r="${radius}" fill="none" stroke="${BADGE_HALO_STROKE}" stroke-width="${haloWidth}"/>` +
      `<circle cx="24" cy="24" r="${radius}" fill="#08121a" fill-opacity="0.45" stroke="${stroke}" stroke-opacity="${strokeOpacity}" stroke-width="${strokeWidth}"/>` +
      `</svg>`;
    cached = Object.freeze({ svg });
    BADGE_SVG_CACHE.set(key, cached);
  }
  return cached;
}
