/** Display quality sets a ceiling. A phone keeps its own admission and
 * reclamation rules even when the user selects Ultra. */
const TIERS = ['low', 'balanced', 'high', 'ultra'];
const DESKTOP = [6, 8, 10, 12];
const CONSTRAINED = [5, 6, 6, 6];
const SETTLE = [1150, 850, 700, 550];

export function layerLimits(profile, tier) {
  const i = TIERS.indexOf(tier);
  const mobile = profile === 'constrained';
  return {
    maxAuto: (mobile ? CONSTRAINED : DESKTOP)[i < 0 ? 2 : i],
    settleMs: i < 0 ? 1300 : mobile ? Math.max(1000, SETTLE[i]) : SETTLE[i],
  };
}

/**
 * Sample render work during camera motion only. Gaps between frames include
 * idle time and deliberate frame limiting, so they are never a cost signal.
 * Two bad windows lower the active tier one step (clamped to at most one tier
 * below the configured ceiling), four good ones restore it.
 * The controller reads the result on settle, never in the middle of motion.
 */
export function createLayerQuality() {
  let auto = false;
  let ceiling = -1;
  let tier = -1;
  let samples = 0;
  let expensive = 0;
  let cheap = 0;
  let streak = 0;
  function reset() {
    samples = expensive = cheap = streak = 0;
  }

  return {
    configure(quality) {
      const next = TIERS.indexOf(quality?.resolved);
      const enabled = quality?.preset === 'auto';
      if (next === ceiling && enabled === auto) return false;
      ceiling = tier = next;
      auto = enabled;
      reset();
      return true;
    },
    sample({ cpuMs, gpuMs }, fps = 60) {
      if (!auto || ceiling <= 0) return;
      const ms = Math.max(cpuMs ?? 0, gpuMs ?? 0);
      if (!(ms > 0) || !Number.isFinite(ms)) return;
      const budget = 1000 / (fps > 0 ? Math.min(60, fps) : 60);
      if (ms > budget * 1.4) expensive++;
      if (ms < budget * 0.8) cheap++;
      if (++samples < 30) return;
      if (expensive >= 10) streak = Math.min(streak, 0) - 1;
      else if (cheap >= 27) streak = Math.max(streak, 0) + 1;
      else streak = 0;
      samples = expensive = cheap = 0;
      if (streak <= -2 || streak >= 4) {
        const floor = Math.max(0, ceiling - 1);
        tier = Math.max(floor, Math.min(ceiling, tier + Math.sign(streak)));
        reset();
      }
    },
    adaptive: () => auto && ceiling > 0,
    steppedDown: () => auto && tier >= 0 && tier < ceiling,
    tier: () => TIERS[tier],
  };
}
