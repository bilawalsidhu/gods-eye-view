/**
 * @module geo/karneyInverse
 * @description WGS84 inverse geodesic solution by Karney's series, reduced to
 * the inverse result this package needs. Vincenty remains the primary solver
 * in `geodesic.js`; this is the antipode-robust fallback for the cases where
 * that iteration does not converge.
 *
 * This is a compact JavaScript port of the inverse method in GeographicLib
 * 1.52. See Charles F. F. Karney, "Algorithms for geodesics", J. Geodesy
 * 87, 43-55 (2013), https://doi.org/10.1007/s00190-012-0578-z
 *
 * GeographicLib is copyright (c) 2008-2021, Charles Karney, and is licensed
 * under the MIT license:
 *
 * Permission is hereby granted, free of charge, to any person obtaining a copy
 * of this software and associated documentation files (the "Software"), to
 * deal in the Software without restriction, including without limitation the
 * rights to use, copy, modify, merge, publish, distribute, sublicense, and/or
 * sell copies of the Software, and to permit persons to whom the Software is
 * furnished to do so, subject to the following conditions:
 *
 * The above copyright notice and this permission notice shall be included in
 * all copies or substantial portions of the Software.
 *
 * THE SOFTWARE IS PROVIDED "AS IS", WITHOUT WARRANTY OF ANY KIND, EXPRESS OR
 * IMPLIED, INCLUDING BUT NOT LIMITED TO THE WARRANTIES OF MERCHANTABILITY,
 * FITNESS FOR A PARTICULAR PURPOSE AND NONINFRINGEMENT. IN NO EVENT SHALL THE
 * AUTHORS OR COPYRIGHT HOLDERS BE LIABLE FOR ANY CLAIM, DAMAGES OR OTHER
 * LIABILITY, WHETHER IN AN ACTION OF CONTRACT, TORT OR OTHERWISE, ARISING
 * FROM, OUT OF OR IN CONNECTION WITH THE SOFTWARE OR THE USE OR OTHER
 * DEALINGS IN THE SOFTWARE.
 */

const MAJOR = 6378137.0;
const FLATTENING = 1 / 298.257223563;
const ORDER = 6;
const DEGREE = Math.PI / 180;
const EPSILON = Math.pow(0.5, 52);
const TINY = Math.sqrt(Number.MIN_VALUE);
const TOL0 = EPSILON;
const TOL1 = 200 * EPSILON;
const TOL2 = Math.sqrt(EPSILON);
const TOLB = EPSILON * TOL1;
const XTHRESH = 1000 * TOL2;
const MAXIT1 = 20;
const MAXIT2 = MAXIT1 + 53 + 10;
const F1 = 1 - FLATTENING;
const EP2 = (FLATTENING * (2 - FLATTENING)) / (F1 * F1);
const N = FLATTENING / (2 - FLATTENING);
const ETOL2 =
  (0.1 * TOL2) /
  Math.sqrt(
    (Math.max(0.001, Math.abs(FLATTENING)) *
      Math.min(1.0, 1 - FLATTENING / 2)) /
      2,
  );

function sq(x) {
  return x * x;
}

function hypot(x, y) {
  return Math.sqrt(x * x + y * y);
}

function polyval(order, coefficients, offset, x) {
  let y = order < 0 ? 0 : coefficients[offset++];
  while (--order >= 0) y = y * x + coefficients[offset++];
  return y;
}

function sum(u, v) {
  const s = u + v;
  let up = s - v;
  let vpp = s - up;
  up -= u;
  vpp -= v;
  return { s, t: -(up + vpp) };
}

function angRound(x) {
  if (x === 0) return x;
  const z = 1 / 16;
  let y = Math.abs(x);
  y = y < z ? z - (z - y) : y;
  return x < 0 ? -y : y;
}

function remainder(x, y) {
  x %= y;
  return x < -y / 2 ? x + y : x < y / 2 ? x : x - y;
}

function angNormalize(x) {
  x = remainder(x, 360);
  return x === -180 ? 180 : x;
}

function angDiff(x, y) {
  const r = sum(angNormalize(-x), angNormalize(y));
  const d = angNormalize(r.s);
  return sum(d === 180 && r.t > 0 ? -180 : d, r.t);
}

function sincosd(x) {
  let r = x % 360;
  const q = 0 + Math.round(r / 90);
  r -= 90 * q;
  r *= DEGREE;
  const s = Math.sin(r);
  const c = Math.cos(r);
  let sine;
  let cosine;
  switch (q & 3) {
    case 0:
      sine = s;
      cosine = c;
      break;
    case 1:
      sine = c;
      cosine = -s;
      break;
    case 2:
      sine = -s;
      cosine = -c;
      break;
    default:
      sine = -c;
      cosine = s;
      break;
  }
  if (x !== 0) {
    sine += 0;
    cosine += 0;
  }
  return { s: sine, c: cosine };
}

function atan2d(y, x) {
  let q = 0;
  if (Math.abs(y) > Math.abs(x)) {
    const t = x;
    x = y;
    y = t;
    q = 2;
  }
  if (x < 0) {
    x = -x;
    q += 1;
  }
  let angle = Math.atan2(y, x) / DEGREE;
  if (q === 1) angle = (y >= 0 ? 180 : -180) - angle;
  else if (q === 2) angle = 90 - angle;
  else if (q === 3) angle = -90 + angle;
  return angle;
}

function sinCosSeries(sineSeries, sinx, cosx, coefficients) {
  let k = coefficients.length;
  let n = k - (sineSeries ? 1 : 0);
  const ar = 2 * (cosx - sinx) * (cosx + sinx);
  let y0 = n & 1 ? coefficients[--k] : 0;
  let y1 = 0;
  n = Math.floor(n / 2);
  while (n--) {
    y1 = ar * y0 - y1 + coefficients[--k];
    y0 = ar * y1 - y0 + coefficients[--k];
  }
  return sineSeries ? 2 * sinx * cosx * y0 : cosx * (y0 - y1);
}

function astroid(x, y) {
  const p = sq(x);
  const q = sq(y);
  const r = (p + q - 1) / 6;
  let k = 0;
  if (!(q === 0 && r <= 0)) {
    const s = (p * q) / 4;
    const r2 = sq(r);
    const r3 = r * r2;
    const discriminant = s * (s + 2 * r3);
    let u = r;
    if (discriminant >= 0) {
      let t3 = s + r3;
      t3 += t3 < 0 ? -Math.sqrt(discriminant) : Math.sqrt(discriminant);
      const t = Math.cbrt(t3);
      u += t + (t !== 0 ? r2 / t : 0);
    } else {
      const angle = Math.atan2(Math.sqrt(-discriminant), -(s + r3));
      u += 2 * r * Math.cos(angle / 3);
    }
    const v = Math.sqrt(sq(u) + q);
    const uv = u < 0 ? q / (v - u) : u + v;
    const w = (uv - q) / (2 * v);
    k = uv / (Math.sqrt(uv + sq(w)) + w);
  }
  return k;
}

const A1M1F_COEFF = [1, 4, 64, 0, 256];
const C1F_COEFF = [
  -1, 6, -16, 32, -9, 64, -128, 2048, 9, -16, 768, 3, -5, 512, -7, 1280, -7,
  2048,
];
const A2M1F_COEFF = [-11, -28, -192, 0, 256];
const C2F_COEFF = [
  1, 2, 16, 32, 35, 64, 384, 2048, 15, 80, 768, 7, 35, 512, 63, 1280, 77, 2048,
];
const A3_COEFF = [
  -3, 128, -2, -3, 64, -1, -3, -1, 16, 3, -1, -2, 8, 1, -1, 2, 1, 1,
];
const C3_COEFF = [
  3, 128, 2, 5, 128, -1, 3, 3, 64, -1, 0, 1, 8, -1, 1, 4, 5, 256, 1, 3, 128, -3,
  -2, 3, 64, 1, -3, 2, 32, 7, 512, -10, 9, 384, 5, -9, 5, 192, 7, 512, -14, 7,
  512, 21, 2560,
];

function a1m1f(eps) {
  const p = Math.floor(ORDER / 2);
  const t = polyval(p, A1M1F_COEFF, 0, sq(eps)) / A1M1F_COEFF[p + 1];
  return (t + eps) / (1 - eps);
}

function c1f(eps, coefficients) {
  const eps2 = sq(eps);
  let d = eps;
  let offset = 0;
  for (let l = 1; l <= ORDER; l += 1) {
    const p = Math.floor((ORDER - l) / 2);
    coefficients[l] =
      (d * polyval(p, C1F_COEFF, offset, eps2)) / C1F_COEFF[offset + p + 1];
    offset += p + 2;
    d *= eps;
  }
}

function a2m1f(eps) {
  const p = Math.floor(ORDER / 2);
  const t = polyval(p, A2M1F_COEFF, 0, sq(eps)) / A2M1F_COEFF[p + 1];
  return (t - eps) / (1 + eps);
}

function c2f(eps, coefficients) {
  const eps2 = sq(eps);
  let d = eps;
  let offset = 0;
  for (let l = 1; l <= ORDER; l += 1) {
    const p = Math.floor((ORDER - l) / 2);
    coefficients[l] =
      (d * polyval(p, C2F_COEFF, offset, eps2)) / C2F_COEFF[offset + p + 1];
    offset += p + 2;
    d *= eps;
  }
}

function makeA3Coefficients() {
  const coefficients = new Array(ORDER);
  let offset = 0;
  let k = 0;
  for (let j = ORDER - 1; j >= 0; j -= 1) {
    const p = Math.min(ORDER - j - 1, j);
    coefficients[k++] =
      polyval(p, A3_COEFF, offset, N) / A3_COEFF[offset + p + 1];
    offset += p + 2;
  }
  return coefficients;
}

function makeC3Coefficients() {
  const coefficients = new Array((ORDER * (ORDER - 1)) / 2);
  let offset = 0;
  let k = 0;
  for (let l = 1; l < ORDER; l += 1) {
    for (let j = ORDER - 1; j >= l; j -= 1) {
      const p = Math.min(ORDER - j - 1, j);
      coefficients[k++] =
        polyval(p, C3_COEFF, offset, N) / C3_COEFF[offset + p + 1];
      offset += p + 2;
    }
  }
  return coefficients;
}

const A3X = makeA3Coefficients();
const C3X = makeC3Coefficients();

function a3f(eps) {
  return polyval(ORDER - 1, A3X, 0, eps);
}

function c3f(eps, coefficients) {
  let mult = 1;
  let offset = 0;
  for (let l = 1; l < ORDER; l += 1) {
    const p = ORDER - l - 1;
    mult *= eps;
    coefficients[l] = mult * polyval(p, C3X, offset, eps);
    offset += p + 1;
  }
}

function lengths(eps, sig12, ssig1, csig1, dn1, ssig2, csig2, dn2, c1a, c2a) {
  const a1m1 = a1m1f(eps);
  const a2m1 = a2m1f(eps);
  c1f(eps, c1a);
  c2f(eps, c2a);
  const m0x = a1m1 - a2m1;
  const a1 = 1 + a1m1;
  const a2 = 1 + a2m1;
  const b1 =
    sinCosSeries(true, ssig2, csig2, c1a) -
    sinCosSeries(true, ssig1, csig1, c1a);
  const b2 =
    sinCosSeries(true, ssig2, csig2, c2a) -
    sinCosSeries(true, ssig1, csig1, c2a);
  const j12 = m0x * sig12 + (a1 * b1 - a2 * b2);
  return {
    s12b: a1 * (sig12 + b1),
    m12b: dn2 * (csig1 * ssig2) - dn1 * (ssig1 * csig2) - csig1 * csig2 * j12,
  };
}

function inverseStart(
  sbet1,
  cbet1,
  dn1,
  sbet2,
  cbet2,
  dn2,
  lam12,
  slam12,
  clam12,
) {
  const vals = {};
  const sbet12 = sbet2 * cbet1 - cbet2 * sbet1;
  const cbet12 = cbet2 * cbet1 + sbet2 * sbet1;
  let sbet12a = sbet2 * cbet1;
  sbet12a += cbet2 * sbet1;

  const shortline = cbet12 >= 0 && sbet12 < 0.5 && cbet2 * lam12 < 0.5;
  let somg12;
  let comg12;
  if (shortline) {
    let sbetm2 = sq(sbet1 + sbet2);
    sbetm2 /= sbetm2 + sq(cbet1 + cbet2);
    vals.dnm = Math.sqrt(1 + EP2 * sbetm2);
    const omg12 = lam12 / (F1 * vals.dnm);
    somg12 = Math.sin(omg12);
    comg12 = Math.cos(omg12);
  } else {
    somg12 = slam12;
    comg12 = clam12;
  }

  vals.salp1 = cbet2 * somg12;
  vals.calp1 =
    comg12 >= 0
      ? sbet12 + (cbet2 * sbet1 * sq(somg12)) / (1 + comg12)
      : sbet12a - (cbet2 * sbet1 * sq(somg12)) / (1 - comg12);

  const ssig12 = hypot(vals.salp1, vals.calp1);
  const csig12 = sbet1 * sbet2 + cbet1 * cbet2 * comg12;
  vals.sig12 = -1;
  if (shortline && ssig12 < ETOL2) {
    vals.salp2 = cbet1 * somg12;
    vals.calp2 =
      sbet12 -
      cbet1 * sbet2 * (comg12 >= 0 ? sq(somg12) / (1 + comg12) : 1 - comg12);
    const t = hypot(vals.salp2, vals.calp2);
    vals.salp2 /= t;
    vals.calp2 /= t;
    vals.sig12 = Math.atan2(ssig12, csig12);
  } else if (
    Math.abs(N) > 0.1 ||
    csig12 >= 0 ||
    ssig12 >= 6 * Math.abs(N) * Math.PI * sq(cbet1)
  ) {
    // The zeroth-order spherical approximation is enough away from the cut.
  } else {
    const lam12x = Math.atan2(-slam12, -clam12);
    const k2 = sq(sbet1) * EP2;
    const eps = k2 / (2 * (1 + Math.sqrt(1 + k2)) + k2);
    const lamscale = FLATTENING * cbet1 * a3f(eps) * Math.PI;
    const betscale = lamscale * cbet1;
    const x = lam12x / lamscale;
    const y = sbet12a / betscale;

    if (y > -TOL1 && x > -1 - XTHRESH) {
      vals.salp1 = Math.min(1, -x);
      vals.calp1 = -Math.sqrt(1 - sq(vals.salp1));
    } else {
      const k = astroid(x, y);
      const omg12a = lamscale * ((-x * k) / (1 + k));
      somg12 = Math.sin(omg12a);
      comg12 = -Math.cos(omg12a);
      vals.salp1 = cbet2 * somg12;
      vals.calp1 = sbet12a - (cbet2 * sbet1 * sq(somg12)) / (1 - comg12);
    }
  }

  if (!(vals.salp1 <= 0.0)) {
    const t = hypot(vals.salp1, vals.calp1);
    vals.salp1 /= t;
    vals.calp1 /= t;
  } else {
    vals.salp1 = 1;
    vals.calp1 = 0;
  }
  return vals;
}

function lambda12(
  sbet1,
  cbet1,
  dn1,
  sbet2,
  cbet2,
  dn2,
  salp1,
  calp1,
  slam120,
  clam120,
  differentiate,
  c1a,
  c2a,
  c3a,
) {
  const vals = {};
  if (sbet1 === 0 && calp1 === 0) calp1 = -TINY;

  const salp0 = salp1 * cbet1;
  const calp0 = hypot(calp1, salp1 * sbet1);

  vals.ssig1 = sbet1;
  const somg1 = salp0 * sbet1;
  vals.csig1 = calp1 * cbet1;
  const comg1 = vals.csig1;
  let t = hypot(vals.ssig1, vals.csig1);
  vals.ssig1 /= t;
  vals.csig1 /= t;

  vals.salp2 = cbet2 !== cbet1 ? salp0 / cbet2 : salp1;
  vals.calp2 =
    cbet2 !== cbet1 || Math.abs(sbet2) !== -sbet1
      ? Math.sqrt(
          sq(calp1 * cbet1) +
            (cbet1 < -sbet1
              ? (cbet2 - cbet1) * (cbet1 + cbet2)
              : (sbet1 - sbet2) * (sbet1 + sbet2)),
        ) / cbet2
      : Math.abs(calp1);

  vals.ssig2 = sbet2;
  const somg2 = salp0 * sbet2;
  vals.csig2 = vals.calp2 * cbet2;
  const comg2 = vals.csig2;
  t = hypot(vals.ssig2, vals.csig2);
  vals.ssig2 /= t;
  vals.csig2 /= t;

  vals.sig12 = Math.atan2(
    Math.max(0, vals.csig1 * vals.ssig2 - vals.ssig1 * vals.csig2),
    vals.csig1 * vals.csig2 + vals.ssig1 * vals.ssig2,
  );

  const somg12 = Math.max(0, comg1 * somg2 - somg1 * comg2);
  const comg12 = comg1 * comg2 + somg1 * somg2;
  const eta = Math.atan2(
    somg12 * clam120 - comg12 * slam120,
    comg12 * clam120 + somg12 * slam120,
  );
  const k2 = sq(calp0) * EP2;
  vals.eps = k2 / (2 * (1 + Math.sqrt(1 + k2)) + k2);
  c3f(vals.eps, c3a);
  const b312 =
    sinCosSeries(true, vals.ssig2, vals.csig2, c3a) -
    sinCosSeries(true, vals.ssig1, vals.csig1, c3a);
  vals.domg12 = -FLATTENING * a3f(vals.eps) * salp0 * (vals.sig12 + b312);
  vals.lam12 = eta + vals.domg12;
  if (differentiate) {
    if (vals.calp2 === 0) {
      vals.dlam12 = (-2 * F1 * dn1) / sbet1;
    } else {
      const length = lengths(
        vals.eps,
        vals.sig12,
        vals.ssig1,
        vals.csig1,
        dn1,
        vals.ssig2,
        vals.csig2,
        dn2,
        c1a,
        c2a,
      );
      vals.dlam12 = (length.m12b * F1) / (vals.calp2 * cbet2);
    }
  }
  return vals;
}

function inverseDegrees(lat1, lon1, lat2, lon2) {
  let lon12;
  let lon12s;
  let t;
  const diff = angDiff(lon1, lon2);
  lon12 = diff.s;
  lon12s = diff.t;
  let lonsign = lon12 >= 0 ? 1 : -1;
  lon12 = lonsign * angRound(lon12);
  lon12s = angRound(180 - lon12 - lonsign * lon12s);
  const lam12 = lon12 * DEGREE;
  t = sincosd(lon12 > 90 ? lon12s : lon12);
  const slam12 = t.s;
  const clam12 = (lon12 > 90 ? -1 : 1) * t.c;

  lat1 = angRound(lat1);
  lat2 = angRound(lat2);
  let swapp = Math.abs(lat1) < Math.abs(lat2) ? -1 : 1;
  if (swapp < 0) {
    lonsign *= -1;
    t = lat1;
    lat1 = lat2;
    lat2 = t;
  }
  const latsign = lat1 < 0 ? 1 : -1;
  lat1 *= latsign;
  lat2 *= latsign;

  t = sincosd(lat1);
  let sbet1 = F1 * t.s;
  let cbet1 = t.c;
  t = hypot(sbet1, cbet1);
  sbet1 /= t;
  cbet1 /= t;
  cbet1 = Math.max(TINY, cbet1);

  t = sincosd(lat2);
  let sbet2 = F1 * t.s;
  let cbet2 = t.c;
  t = hypot(sbet2, cbet2);
  sbet2 /= t;
  cbet2 /= t;
  cbet2 = Math.max(TINY, cbet2);

  if (cbet1 < -sbet1) {
    if (cbet2 === cbet1) sbet2 = sbet2 < 0 ? sbet1 : -sbet1;
  } else if (Math.abs(sbet2) === -sbet1) {
    cbet2 = cbet1;
  }

  const dn1 = Math.sqrt(1 + EP2 * sq(sbet1));
  const dn2 = Math.sqrt(1 + EP2 * sq(sbet2));
  const c1a = new Array(ORDER + 1);
  const c2a = new Array(ORDER + 1);
  const c3a = new Array(ORDER);

  let calp1;
  let salp1;
  let calp2;
  let salp2;
  let sig12;
  let s12;
  let ssig1;
  let csig1;
  let ssig2;
  let csig2;
  let eps;
  let meridian = lat1 === -90 || slam12 === 0;

  if (meridian) {
    calp1 = clam12;
    salp1 = slam12;
    calp2 = 1;
    salp2 = 0;
    ssig1 = sbet1;
    csig1 = calp1 * cbet1;
    ssig2 = sbet2;
    csig2 = calp2 * cbet2;
    sig12 = Math.atan2(
      Math.max(0, csig1 * ssig2 - ssig1 * csig2),
      csig1 * csig2 + ssig1 * ssig2,
    );
    const length = lengths(
      N,
      sig12,
      ssig1,
      csig1,
      dn1,
      ssig2,
      csig2,
      dn2,
      c1a,
      c2a,
    );
    s12 = length.s12b;
    let m12 = length.m12b;
    if (sig12 < 1 || m12 >= 0) {
      if (sig12 < 3 * TINY || (sig12 < TOL0 && (s12 < 0 || m12 < 0))) {
        sig12 = 0;
        m12 = 0;
        s12 = 0;
      }
      s12 *= MAJOR * F1;
    } else {
      meridian = false;
    }
  }

  if (
    !meridian &&
    sbet1 === 0 &&
    (FLATTENING <= 0 || lon12s >= FLATTENING * 180)
  ) {
    calp1 = 0;
    calp2 = 0;
    salp1 = 1;
    salp2 = 1;
    s12 = MAJOR * lam12;
  } else if (!meridian) {
    const start = inverseStart(
      sbet1,
      cbet1,
      dn1,
      sbet2,
      cbet2,
      dn2,
      lam12,
      slam12,
      clam12,
    );
    sig12 = start.sig12;
    salp1 = start.salp1;
    calp1 = start.calp1;

    if (sig12 >= 0) {
      salp2 = start.salp2;
      calp2 = start.calp2;
      s12 = sig12 * MAJOR * F1 * start.dnm;
    } else {
      let numit = 0;
      const salp1a = TINY;
      const calp1a = 1;
      const salp1b = TINY;
      const calp1b = -1;
      let tripn = false;
      let tripb = false;
      let currentSalp1a = salp1a;
      let currentCalp1a = calp1a;
      let currentSalp1b = salp1b;
      let currentCalp1b = calp1b;
      for (; numit < MAXIT2; numit += 1) {
        const values = lambda12(
          sbet1,
          cbet1,
          dn1,
          sbet2,
          cbet2,
          dn2,
          salp1,
          calp1,
          slam12,
          clam12,
          numit < MAXIT1,
          c1a,
          c2a,
          c3a,
        );
        const v = values.lam12;
        salp2 = values.salp2;
        calp2 = values.calp2;
        sig12 = values.sig12;
        ssig1 = values.ssig1;
        csig1 = values.csig1;
        ssig2 = values.ssig2;
        csig2 = values.csig2;
        eps = values.eps;

        if (tripb || !(Math.abs(v) >= (tripn ? 8 : 1) * TOL0)) break;
        if (
          v > 0 &&
          (numit < MAXIT1 || calp1 / salp1 > currentCalp1b / currentSalp1b)
        ) {
          currentSalp1b = salp1;
          currentCalp1b = calp1;
        } else if (
          v < 0 &&
          (numit < MAXIT1 || calp1 / salp1 < currentCalp1a / currentSalp1a)
        ) {
          currentSalp1a = salp1;
          currentCalp1a = calp1;
        }
        if (numit < MAXIT1 && values.dlam12 > 0) {
          const dalp1 = -v / values.dlam12;
          const sdalp1 = Math.sin(dalp1);
          const cdalp1 = Math.cos(dalp1);
          const nsalp1 = salp1 * cdalp1 + calp1 * sdalp1;
          if (nsalp1 > 0 && Math.abs(dalp1) < Math.PI) {
            calp1 = calp1 * cdalp1 - salp1 * sdalp1;
            salp1 = nsalp1;
            t = hypot(salp1, calp1);
            salp1 /= t;
            calp1 /= t;
            tripn = Math.abs(v) <= 16 * TOL0;
            continue;
          }
        }
        salp1 = (currentSalp1a + currentSalp1b) / 2;
        calp1 = (currentCalp1a + currentCalp1b) / 2;
        t = hypot(salp1, calp1);
        salp1 /= t;
        calp1 /= t;
        tripn = false;
        tripb =
          Math.abs(currentSalp1a - salp1) + (currentCalp1a - calp1) < TOLB ||
          Math.abs(salp1 - currentSalp1b) + (calp1 - currentCalp1b) < TOLB;
      }
      const length = lengths(
        eps,
        sig12,
        ssig1,
        csig1,
        dn1,
        ssig2,
        csig2,
        dn2,
        c1a,
        c2a,
      );
      s12 = length.s12b * MAJOR * F1;
    }
  }

  if (swapp < 0) {
    t = salp1;
    salp1 = salp2;
    salp2 = t;
    t = calp1;
    calp1 = calp2;
    calp2 = t;
  }

  salp1 *= swapp * lonsign;
  calp1 *= swapp * latsign;

  return {
    distance: 0 + s12,
    startHeading: atan2d(salp1, calp1) * DEGREE,
  };
}

/**
 * Karney's inverse geodesic for two WGS84 longitude/latitude pairs in
 * radians. The return shape is the part of the inverse solution shared with
 * Vincenty's caller: metres, initial heading in radians, and the cosine-
 * squared-alpha term needed by the renderer-compatible direct series.
 */
export function karneyInverse(lon1, lat1, lon2, lat2) {
  const result = inverseDegrees(
    lat1 / DEGREE,
    lon1 / DEGREE,
    lat2 / DEGREE,
    lon2 / DEGREE,
  );
  const beta1 = Math.atan(F1 * Math.tan(lat1));
  const sbet1 = Math.sin(beta1);
  const cbet1 = Math.cos(beta1);
  const salp1 = Math.sin(result.startHeading);
  const calp1 = Math.cos(result.startHeading);
  const cosineAlpha0 = hypot(calp1, salp1 * sbet1);
  return {
    distance: result.distance,
    startHeading: result.startHeading,
    uSquared: cosineAlpha0 * cosineAlpha0 * EP2,
  };
}
