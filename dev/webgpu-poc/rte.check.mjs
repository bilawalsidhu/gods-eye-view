// Self-check of the RTE math: node dev/webgpu-poc/rte.check.mjs
import assert from 'node:assert/strict';
import { splitDouble, rteAxis, naiveAxis } from './rte.js';

// Lisbon in ECEF (m), and points 1 m .. 2 km away on each axis.
const cam = [4918753.6, -791633.1, 3969858.4];
let worstRte = 0;
let worstNaive = 0;
for (const d of [1.234, 17.89, 250.5, 2003.7]) {
  for (let k = 0; k < 3; k++) {
    const p = cam[k] + d + 0.0123;
    const [h, l] = splitDouble(p);
    const [ch, cl] = splitDouble(cam[k]);
    const exact = p - cam[k];
    worstRte = Math.max(worstRte, Math.abs(rteAxis(h, l, ch, cl) - exact));
    worstNaive = Math.max(worstNaive, Math.abs(naiveAxis(h, l, ch, cl) - exact));
  }
}
assert.ok(worstRte < 1e-3, `RTE error ${worstRte} m should be under 1 mm`);
assert.ok(worstNaive > 0.05, `naive error ${worstNaive} m should show float32 loss`);
console.log(`ok: RTE worst ${(worstRte * 1000).toFixed(4)} mm, naive worst ${(worstNaive * 100).toFixed(1)} cm`);
