// TEMPORARY: two sliders to tune Flights thinning live (dev server only).
// Remove before merge, with its uses in thinning.js and icons.js.
import {
  FLEET_HEIGHT_SHRINK,
  THIN_OVERLAP,
  THIN_SHRINK_FROM_M,
  THIN_SHRINK_MIN,
  THIN_SHRINK_POWER,
} from './policy.js';

const STORE = 'gev-thin-tuning';

/** Drawn shrink = the thinning's shrink to the power `strength`:
 *  0 keeps full size, 1 draws icons as small as the thinning reads them. */
function drawnShrink(strength) {
  return Object.freeze({
    shrinkFromM: THIN_SHRINK_FROM_M,
    shrinkPower: THIN_SHRINK_POWER * strength,
    shrinkFloor: THIN_SHRINK_MIN ** strength,
  });
}

const DEFAULTS = Object.freeze({
  strength: FLEET_HEIGHT_SHRINK.shrinkPower / THIN_SHRINK_POWER,
  overlap: THIN_OVERLAP,
});

export const thinTuning = {
  strength: DEFAULTS.strength,
  overlap: DEFAULTS.overlap,
  version: 0,
  heightShrink: FLEET_HEIGHT_SHRINK,
};

function apply({ strength, overlap }) {
  thinTuning.strength = strength;
  thinTuning.overlap = overlap;
  thinTuning.heightShrink = drawnShrink(strength);
  thinTuning.version++;
  try {
    localStorage.setItem(STORE, JSON.stringify({ strength, overlap }));
  } catch {
    // no storage
  }
}

function mountPanel() {
  try {
    const saved = JSON.parse(localStorage.getItem(STORE) ?? 'null');
    if (saved) apply({ ...DEFAULTS, ...saved });
  } catch {
    // no storage
  }
  const panel = document.createElement('div');
  panel.style.cssText =
    'position:fixed;top:96px;left:16px;z-index:99999;width:250px;padding:10px 12px;' +
    'background:rgba(10,16,24,.88);color:#e6edf3;font:12px/1.4 system-ui,sans-serif;' +
    'border:1px solid rgba(120,170,220,.35);border-radius:8px;pointer-events:auto';
  panel.innerHTML = `
    <div data-k="head" style="font-weight:600;margin-bottom:6px;cursor:pointer">Flights · tuning (temporary) ▾</div><div data-k="body">
    <label style="display:block">Size: <b data-k="strength-v"></b>
      <input data-k="strength" type="range" min="0" max="1" step="0.05" style="width:100%">
    </label>
    <div data-k="strength-h" style="opacity:.7;margin:-2px 0 8px"></div>
    <label style="display:block">Density (thinning): <b data-k="overlap-v"></b>
      <input data-k="overlap" type="range" min="0" max="2" step="0.05" style="width:100%">
    </label>
    <div style="opacity:.7;margin:-2px 0 8px">min gap between centres, in icon sizes; lower = denser</div>
    <button data-k="reset" style="font:inherit;padding:2px 8px">Reset</button></div>`;
  const el = (k) => panel.querySelector(`[data-k="${k}"]`);
  const render = () => {
    const { strength, overlap, heightShrink } = thinTuning;
    el('strength').value = 1 - strength;
    el('overlap').value = overlap;
    el('strength-v').textContent = `${Math.round((1 - strength) * 100)}%`;
    el('strength-h').textContent =
      `on the globe ×${heightShrink.shrinkFloor.toFixed(2)} of full size`;
    el('overlap-v').textContent = `${overlap.toFixed(2)}×`;
  };
  const read = () => {
    apply({
      strength: 1 - Number(el('strength').value),
      overlap: Number(el('overlap').value),
    });
    render();
  };
  el('head').addEventListener('click', () => {
    const body = el('body');
    body.hidden = !body.hidden;
    el('head').textContent =
      `Flights · tuning (temporary) ${body.hidden ? '▸' : '▾'}`;
  });
  el('strength').addEventListener('input', read);
  el('overlap').addEventListener('input', read);
  el('reset').addEventListener('click', () => {
    apply(DEFAULTS);
    render();
  });
  for (const type of ['pointerdown', 'wheel', 'keydown'])
    panel.addEventListener(type, (e) => e.stopPropagation());
  render();
  document.body.append(panel);
}

if (import.meta.env?.DEV && typeof document !== 'undefined') {
  if (document.body) mountPanel();
  else addEventListener('DOMContentLoaded', mountPanel, { once: true });
}
