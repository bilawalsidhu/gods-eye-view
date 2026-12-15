/**
 * @module ui/styleOrder
 * @description The visual modes in their one order: the Look panel's
 * buttons, the 1-6 keys and the Cockpit vision selector's < PREV | NEXT >
 * all follow it (Normal, FLIR, NVG, CRT, Noir, Anime). The ids are the
 * serialized ones (share links, voice, telemetry), so the order changes here
 * and nowhere else. No imports: the keyboard and Cockpit read it without
 * loading the shaders.
 */

/** The style ids in display order. */
export const STYLE_ORDER = Object.freeze([
  'normal',
  'thermal',
  'surveillance',
  'retro',
  'noir',
  'anime',
]);

/** The 1-6 key that selects each style. */
export const STYLE_KEYS = Object.freeze(
  Object.fromEntries(STYLE_ORDER.map((name, i) => [String(i + 1), name])),
);
