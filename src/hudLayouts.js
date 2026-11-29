import {
  HUD_LAYOUTS,
  HUD_STYLES,
  LEGACY_SONAR_HUD_LAYOUTS,
} from './hudLayoutPolicy.js';
export {
  HUD_LAYOUTS,
  HUD_STYLES,
  LEGACY_SONAR_HUD_LAYOUTS,
} from './hudLayoutPolicy.js';

/** Canonical HUD layouts and styles shared by the UI, voice schema and HUD renderer. */

export const DEFAULT_HUD_LAYOUT = 'tactical';
export const DEFAULT_HUD_STYLE = 'dual-reg';
export const HUD_STYLE_STORAGE_KEY = 'gev-hud-style';

const HUD_LAYOUT_SET = new Set(HUD_LAYOUTS);
const HUD_STYLE_SET = new Set(HUD_STYLES);

/** @param {unknown} value */
export function isHudLayout(value) {
  return HUD_LAYOUT_SET.has(String(value ?? '').toLowerCase());
}

/** @param {unknown} value */
export function normalizeHudLayout(value) {
  const normalized = String(value ?? '').toLowerCase();
  return isHudLayout(normalized) ? normalized : DEFAULT_HUD_LAYOUT;
}

/** @param {unknown} value */
export function isHudStyle(value) {
  return HUD_STYLE_SET.has(String(value ?? '').toLowerCase());
}

/** @param {unknown} value */
export function normalizeHudStyle(value) {
  const normalized = String(value ?? '').toLowerCase();
  return isHudStyle(normalized) ? normalized : DEFAULT_HUD_STYLE;
}

/**
 * Read the persisted HUD style preference, falling back to {@link DEFAULT_HUD_STYLE}.
 * @param {Storage|null} [storage]
 * @returns {string}
 */
export function readSavedHudStyle(storage) {
  try {
    const store = storage ?? globalThis.localStorage;
    const saved = store?.getItem?.(HUD_STYLE_STORAGE_KEY);
    return saved ? normalizeHudStyle(saved) : DEFAULT_HUD_STYLE;
  } catch {
    return DEFAULT_HUD_STYLE;
  }
}

/**
 * Persist the HUD style preference.
 * @param {unknown} value
 * @param {Storage|null} [storage]
 * @returns {string} The normalized style written.
 */
export function saveHudStyle(value, storage) {
  const normalized = normalizeHudStyle(value);
  try {
    const store = storage ?? globalThis.localStorage;
    store?.setItem?.(HUD_STYLE_STORAGE_KEY, normalized);
  } catch {
    /* unavailable storage */
  }
  return normalized;
}

/**
 * Whether a layout name is a removed layout that now means "Sonar on".
 * @param {unknown} value
 */
export function isLegacySonarHudLayout(value) {
  return LEGACY_SONAR_HUD_LAYOUTS.includes(String(value ?? '').toLowerCase());
}
