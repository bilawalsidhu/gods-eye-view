/** Graphics quality in the Display panel. Auto resolves once per renderer boot. */
const DEFAULT_QUALITY_PRESET = 'auto';
const STORAGE_KEY = 'godsEyeView.qualityPreset';
const PRESETS = {
  low: {
    dprCap: 1,
    msaa: 0,
    tiles3dDetail: 0.35,
    terrainDetail: 0.4,
    imageryDetail: 0.5,
    particles: 0.35,
    postFx: 'low',
    milkyWay: 'low',
  },
  balanced: {
    dprCap: 1.5,
    msaa: 2,
    tiles3dDetail: 0.55,
    terrainDetail: 0.6,
    particles: 0.65,
  },
  high: {
    dprCap: 2,
    msaa: 4,
    tiles3dDetail: 0.85,
    terrainDetail: 0.85,
    particles: 1,
  },
  ultra: {
    dprCap: Infinity,
    msaa: 4,
    tiles3dDetail: 1,
    terrainDetail: 1,
    particles: 1,
  },
};
/**
 * Auto takes Balanced where High would draw more pixels than this on a
 * full-screen canvas. Above density 1.5 Balanced also draws fewer pixels;
 * at or below it, only antialiasing and tile and terrain detail drop.
 */
const AUTO_HIGH_MAX_PIXELS = 4e6;

const isPreset = (value) =>
  typeof value === 'string' &&
  (value === 'auto' || Object.hasOwn(PRESETS, value));

/**
 * Resolve the automatic quality tier from boot-time browser/device facts.
 * - Touch-only devices (phones/tablets): `low` when memory/cores are modest or
 *   unknown, `balanced` on high-memory tablets.
 * - Desktops: `low` on <=4 GB or <=4-core machines, `balanced` on modest 6–8
 *   core / <=8 GB laptops (e.g. base Airs where Safari omits `deviceMemory`),
 *   `high` on capable desktops (or when neither memory nor core count is
 *   reported).
 */
export function resolveAutoQuality(browser) {
  if (!browser) return 'balanced';
  const mem = Number.isFinite(browser.deviceMemory)
    ? browser.deviceMemory
    : undefined;
  const cores = Number.isFinite(browser.hardwareConcurrency)
    ? browser.hardwareConcurrency
    : undefined;
  if (browser.touchOnly === true) {
    if ((mem !== undefined && mem <= 4) || (cores !== undefined && cores <= 4))
      return 'low';
    if (mem === undefined && cores === undefined) return 'low';
    return 'balanced';
  }
  if (browser.touchOnly === false) {
    if ((mem !== undefined && mem <= 4) || (cores !== undefined && cores <= 4))
      return 'low';
    if ((mem !== undefined && mem <= 8) || (cores !== undefined && cores <= 8))
      return 'balanced';
    return 'high';
  }
  return 'balanced';
}

function broadcastQuality(preset, resolved) {
  try {
    if (typeof document !== 'undefined' && document?.documentElement?.dataset) {
      document.documentElement.dataset.gevQuality = resolved;
    }
    if (
      typeof window !== 'undefined' &&
      typeof window.dispatchEvent === 'function' &&
      typeof CustomEvent === 'function'
    ) {
      window.dispatchEvent(
        new CustomEvent('gev:quality-change', { detail: { preset, resolved } }),
      );
    }
  } catch {
    // Non-DOM or restricted test environments ignore broadcast.
  }
}

/**
 * @param {object} options
 * @param {import('./render/contract/quality').QualityPort} [options.quality]
 * @param {object} options.store The Display store.
 * @param {Storage} [options.storage]
 */
export function createViewQuality({ quality, store, storage }) {
  let preset = DEFAULT_QUALITY_PRESET;
  try {
    storage ??= globalThis.localStorage;
    const saved = storage?.getItem(STORAGE_KEY);
    if (isPreset(saved)) preset = saved;
  } catch {
    // Storage can be inaccessible in embedded or private browsing.
  }

  let probe;
  try {
    probe = quality?.probe?.();
  } catch {
    // The device facts can be inaccessible even when quality can be set.
  }
  const browser = probe?.browser;
  const dpr = browser?.devicePixelRatio ?? globalThis.devicePixelRatio;
  const nativeDpr = Number.isFinite(dpr) && dpr > 0 ? dpr : 1;
  // High's full-screen buffer. Page zoom in Chromium and Safari leaves
  // screen.* in unzoomed pixels; the window's inner/outer width converts
  // it to this page's CSS pixels. An unknown screen size counts as 0 and
  // keeps High.
  const view = browser?.window;
  const toPage =
    view?.innerWidth > 0 && view?.outerWidth > 0
      ? view.innerWidth / view.outerWidth
      : 1;
  const highPixels =
    (browser?.screen?.width || 0) *
    (browser?.screen?.height || 0) *
    (toPage * Math.min(nativeDpr, PRESETS.high.dprCap)) ** 2;
  const tier = resolveAutoQuality(browser);
  const auto =
    tier === 'high' && highPixels > AUTO_HIGH_MAX_PIXELS ? 'balanced' : tier;
  const knobs = probe?.knobs ?? quality?.knobs?.();
  const canSet = typeof quality?.set === 'function';
  let available = canSet;

  // Some presets set more than Auto does. Restore only those extra settings
  // on reset, leaving independent controls such as targetFps alone.
  const resetDetails = {};
  const boot = quality?.get?.();
  for (const tier of Object.values(PRESETS)) {
    for (const key of Object.keys(tier)) {
      if (Object.hasOwn(PRESETS[auto], key)) continue;
      const value =
        boot?.[key] ?? knobs?.find((knob) => knob.key === key)?.default;
      if (value !== undefined) resetDetails[key] = value;
    }
  }

  function apply(reset = false) {
    const resolved = preset === 'auto' ? auto : preset;
    const { dprCap, ...details } = PRESETS[resolved];
    const patch = {
      pixelRatio: Math.min(nativeDpr, dprCap),
      ...details,
      ...(reset && resetDetails),
    };
    if (knobs) {
      for (const key of Object.keys(patch)) {
        const knob = knobs.find((item) => item.key === key);
        if (!knob) delete patch[key];
        else if (key === 'msaa' && knob.options) {
          const allowed = knob.options.filter((n) => n <= patch.msaa);
          if (allowed.length) patch.msaa = Math.max(...allowed);
          else delete patch.msaa;
        }
      }
    }
    const keys = Object.keys(patch);
    if (canSet && keys.length) {
      const ignored = quality.set(patch) ?? [];
      available = keys.some((key) => !ignored.includes(key));
    } else available = false;
    store.publishQuality({ preset, resolved, available });
    broadcastQuality(preset, resolved);
  }

  function choosePreset(next, reset = false) {
    if (!reset && preset === next) return;
    preset = next;
    apply(reset);
    try {
      storage?.setItem(STORAGE_KEY, preset);
    } catch {
      // The choice lasts this visit.
    }
  }

  const token = store.connect({
    setQualityPreset(next) {
      if (available && isPreset(next)) choosePreset(next);
    },
    resetQualityPreset() {
      choosePreset(DEFAULT_QUALITY_PRESET, true);
    },
  });
  apply();

  return {
    destroy() {
      store.detach(token);
      store.publishQuality(null);
    },
  };
}
