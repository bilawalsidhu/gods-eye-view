#!/usr/bin/env node

import fs from 'node:fs';
import path from 'node:path';
import puppeteer from 'puppeteer';

const argv = process.argv.slice(2);
const getFlag = (name) => argv.includes(name);
const getOpt = (name, dflt) => {
  const i = argv.indexOf(name);
  return i >= 0 && argv[i + 1] ? argv[i + 1] : dflt;
};

const APP_URL = getOpt('--url', 'http://localhost:4173');
const HEADFUL = getFlag('--headful');
const SHOT_DIR = path.resolve('qa-shots/b3');
const SHOT_DIR_V2 = path.resolve('qa-shots/heading-v2');

const CHROME_EXECUTABLE_CANDIDATES = [
  process.env.PUPPETEER_EXECUTABLE_PATH,

  (() => { try { return puppeteer.executablePath(); } catch { return null; } })(),
  '/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
  '/Applications/Google Chrome Canary.app/Contents/MacOS/Google Chrome Canary',
  '/Applications/Chromium.app/Contents/MacOS/Chromium',
].filter(Boolean);

function findChromeExecutable() {
  for (const candidate of CHROME_EXECUTABLE_CANDIDATES) {
    try { if (fs.existsSync(candidate)) return candidate; } catch {            }
  }
  return null;
}

const results = [];
function record(name, ok, detail) {
  results.push({ name, ok, detail });
  const tag = ok ? '\x1b[32mPASS\x1b[0m' : '\x1b[31mFAIL\x1b[0m';
  console.log(`  [${tag}] ${name}${detail ? `  — ${detail}` : ''}`);
}

async function observeTrackedHostPaint(page, timeoutMs = 5000) {
  return page.evaluate((boundedTimeoutMs) => new Promise((resolve) => {
    const viewer = window.__godsEyeView?.viewer;
    const scene = viewer?.scene;
    const history = [];
    const startedAt = performance.now();
    let removePostRender = null;
    let requestTimer = null;
    let timeoutTimer = null;
    let finished = false;
    const finish = (observed) => {
      if (finished) return;
      finished = true;
      removePostRender?.();
      clearInterval(requestTimer);
      clearTimeout(timeoutTimer);
      resolve({ observed, history, sample: history.at(-1) || null });
    };
    const sample = () => {
      const diagnostics = window.__gevWorldOverlay?.getDiagnostics?.() || {};
      const tracked = viewer?.trackedEntity;
      const current = {
        elapsedMs: Math.round(performance.now() - startedAt),
        entryId: tracked?.gevTrackedId || null,
        hasPresentationModel: Boolean(tracked?.gevLabelModel?.title),
        candidateCount: diagnostics.candidateCount || 0,
        projectedCount: diagnostics.projectedCount || 0,
        selectedCount: diagnostics.selectedCount || 0,
        entryCount: diagnostics.entriesBySource?.tracked || 0,
        painted: diagnostics.paintedBySource?.tracked || 0,
        paintedCount: diagnostics.paintedCount || 0,
      };
      history.push(current);
      if (history.length > 80) history.shift();
      if (current.entryCount === 1 && current.painted >= 1) finish(true);
    };
    if (!scene?.postRender?.addEventListener) {
      finish(false);
      return;
    }

    removePostRender = scene.postRender.addEventListener(sample);
    requestTimer = setInterval(() => scene.requestRender(), 100);
    timeoutTimer = setTimeout(() => finish(false), boundedTimeoutMs);
    scene.requestRender();
  }), timeoutMs);
}

const norm360 = (d) => ((d % 360) + 360) % 360;
const norm180 = (d) => { const n = norm360(d); return n > 180 ? n - 360 : n; };

const TURN = {
  timeOffsetSec: 0,
  flights: [
    { icao: 'aaa001', callsign: 'TRN001', cLon: -97.7431, cLat: 30.2672, radiusM: 2673, alphaDeg0: 0, turnDps: 3, altM: 3000 },
    { icao: 'aaa002', callsign: 'TRN002', cLon: -97.7800, cLat: 30.2900, radiusM: 2673, alphaDeg0: 120, turnDps: 3, altM: 3400 },
    { icao: 'aaa003', callsign: 'TRN003', cLon: -97.7100, cLat: 30.2400, radiusM: 2673, alphaDeg0: 240, turnDps: 3, altM: 2800 },
  ],
  military: [
    { hex: 'bbb201', flight: 'TRNMIL1', cLon: -97.7550, cLat: 30.2750, radiusM: 2947, alphaDeg0: 45, turnDps: 3, altFt: 12000, t: 'F16', r: 'AF-201' },
    { hex: 'bbb202', flight: 'TRNMIL2', cLon: -97.7250, cLat: 30.2500, radiusM: 2947, alphaDeg0: 200, turnDps: 3, altFt: 14000, t: 'F18', r: 'AF-202' },
  ],

  hover: { icao: 'aaa010', callsign: 'HOVER1', cLon: -97.7431, cLat: 30.2672, altM: 450, driftAmpM: 4, baseTrack: 90, trackFlipSec: 29, category: 8 },
  slow: { icao: 'aaa011', callsign: 'SLOW25', cLon: -97.7000, cLat: 30.2300, radiusM: 184.2, alphaDeg0: 0, turnDps: 4, altM: 900, category: 2 },

  heli65: { icao: 'aaa012', callsign: 'HELI65', cLon: -97.7750, cLat: 30.2150, radiusM: 958, alphaDeg0: 0, turnDps: 2, altM: 600, category: 8, active: false },
};

function arcState(p, tSec) {
  const alpha = p.alphaDeg0 + p.turnDps * tSec;
  const aRad = (alpha * Math.PI) / 180;
  const east = p.radiusM * Math.sin(aRad);
  const north = p.radiusM * Math.cos(aRad);
  const lat = p.cLat + north / 111320;
  const lon = p.cLon + east / (111320 * Math.cos((p.cLat * Math.PI) / 180));
  const course = norm360(alpha + 90);
  const speedMps = p.radiusM * ((p.turnDps * Math.PI) / 180);
  return { lon, lat, course, speedMps };
}

function analyze(label, samples, plan) {
  const { capDps = 60, tolFactor = 1.15, snapCeilDeg = 33.75, snapDtCeilMs = 500, minTotalDeg = 40 } = plan;
  const valid = samples.filter((s) => s && Number.isFinite(s.course));
  const windowSec = valid.length ? (valid[valid.length - 1].tMs - valid[0].tMs) / 1000 : 0;
  console.log(`\n  ${label}: ${valid.length}/${samples.length} valid frames over ${windowSec.toFixed(1)} s`);
  if (valid.length < 12 || windowSec < 30) {
    record(`${label}: >=12 sampled frames spanning >=30 s`, false, `${valid.length} frames over ${windowSec.toFixed(1)} s`);
    return;
  }
  record(`${label}: >=12 sampled frames spanning >=30 s`, true, `${valid.length} frames over ${windowSec.toFixed(1)} s`);

  const deltas = [];
  let total = 0;
  for (let i = 1; i < valid.length; i++) {
    const dtMs = valid[i].tMs - valid[i - 1].tMs;
    if (dtMs < 4 || dtMs > 10000) continue;
    const d = norm180(valid[i].course - valid[i - 1].course);
    total += d;
    deltas.push({ d, dtMs, rate: Math.abs(d) / (dtMs / 1000), tMs: valid[i].tMs });
  }
  const dts = deltas.map((x) => x.dtMs).sort((a, b) => a - b);
  const dtMed = dts[Math.floor(dts.length / 2)] || 0;

  const moving = deltas.filter((x) => Math.abs(x.d) > 1.5);
  const maxRate = moving.length ? Math.max(...moving.map((x) => x.rate)) : 0;
  const maxAbsD = Math.max(...deltas.map((x) => Math.abs(x.d)));
  const snapFrames = deltas.filter((x) => Math.abs(x.d) >= snapCeilDeg && x.dtMs <= snapDtCeilMs);
  const active = deltas.filter((x) => Math.abs(x.d) > 0.5);
  let maxRun = 0, run = 0;
  for (const x of deltas) { run = Math.abs(x.d) > 0.5 ? run + 1 : 0; if (run > maxRun) maxRun = run; }
  const top = [...deltas].sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 5);
  const t0 = valid[0].tMs;
  console.log(`    frame dt median=${dtMed.toFixed(0)} ms | max rate (|Δ|>1.5°)=${maxRate.toFixed(1)} °/s | max |Δ|=${maxAbsD.toFixed(2)}°`);
  console.log(`    active frames (|Δ|>0.5°): ${active.length} (longest consecutive run ${maxRun}) | total signed change=${total.toFixed(1)}°`);
  console.log(`    top deltas: ${top.map((x) => `${x.d.toFixed(1)}°/${x.dtMs.toFixed(0)}ms@t+${((x.tMs - t0) / 1000).toFixed(1)}s`).join('  ')}`);

  record(`${label} A1: per-frame course rate <= ${capDps}°/s cap (+${Math.round((tolFactor - 1) * 100)}%)`,
    maxRate <= capDps * tolFactor,
    `max ${maxRate.toFixed(1)} °/s vs ${(capDps * tolFactor).toFixed(0)} °/s (over ${moving.length} moving pairs)`);
  record(`${label} A2: no once-per-poll snap (no |Δ| >= ${snapCeilDeg}° in a <= ${snapDtCeilMs} ms frame; full step ~45°)`,
    snapFrames.length === 0,
    snapFrames.length ? `snap frames: ${snapFrames.map((x) => `${x.d.toFixed(1)}°/${x.dtMs.toFixed(0)}ms`).join(' ')}` : `max |Δ| ${maxAbsD.toFixed(2)}°`);
  record(`${label} A3: slew spread over frames (>=4 active, >=2 consecutive)`,
    active.length >= 4 && maxRun >= 2,
    `${active.length} active, run ${maxRun}`);
  record(`${label} A4: really turning (total change >= +${minTotalDeg}°)`,
    total >= minTotalDeg,
    `total ${total.toFixed(1)}° over ${((valid[valid.length - 1].tMs - t0) / 1000).toFixed(1)} s`);
}

function courseDeltas(samples) {
  const valid = samples.filter((s) => s && Number.isFinite(s.course));
  const deltas = [];
  for (let i = 1; i < valid.length; i++) {
    const dtMs = valid[i].tMs - valid[i - 1].tMs;
    if (dtMs < 4 || dtMs > 10000) continue;
    deltas.push({ d: norm180(valid[i].course - valid[i - 1].course), dtMs });
  }
  return { valid, deltas };
}

function analyzeHover(label, samples, { maxTotalAbsDeg = 25, maxExcursionDeg = 60 } = {}) {
  const { valid, deltas } = courseDeltas(samples);
  const windowSec = valid.length ? (valid[valid.length - 1].tMs - valid[0].tMs) / 1000 : 0;
  console.log(`\n  ${label}: ${valid.length}/${samples.length} valid frames over ${windowSec.toFixed(1)} s`);
  const covered = valid.length >= 12 && windowSec >= 30;
  record(`${label} H1: >=12 sampled frames spanning >=30 s`, covered, `${valid.length} frames over ${windowSec.toFixed(1)} s`);
  if (!covered) return;
  let totalAbs = 0, cum = 0, maxExcursion = 0;
  for (const x of deltas) {
    totalAbs += Math.abs(x.d);
    cum += x.d;
    maxExcursion = Math.max(maxExcursion, Math.abs(cum));
  }
  console.log(`    total |Δcourse|=${totalAbs.toFixed(1)}° | max excursion from start=${maxExcursion.toFixed(1)}° | start=${valid[0].course.toFixed(0)}° end=${valid[valid.length - 1].course.toFixed(0)}°`);
  record(`${label} H2: displayed course stays put (total |Δ| <= ${maxTotalAbsDeg}° over ${windowSec.toFixed(0)} s)`,
    totalAbs <= maxTotalAbsDeg, `total |Δ| ${totalAbs.toFixed(1)}°`);
  record(`${label} H3: no spins (max excursion from initial course <= ${maxExcursionDeg}°)`,
    maxExcursion <= maxExcursionDeg, `max excursion ${maxExcursion.toFixed(1)}°`);
}

function analyzeSlowTurn(label, samples, {
  maxRateDps = 20,
  maxReversalDeg = 8,
  expectDps = 4,
  minSamples = 12,
  minWindowSec = 30,
  minProgressFraction = 0.4,
  scoreProgress = true,
} = {}) {
  const { valid, deltas } = courseDeltas(samples);
  const windowSec = valid.length ? (valid[valid.length - 1].tMs - valid[0].tMs) / 1000 : 0;
  console.log(`\n  ${label}: ${valid.length}/${samples.length} valid frames over ${windowSec.toFixed(1)} s`);
  const covered = valid.length >= minSamples && windowSec >= minWindowSec;
  record(`${label} S0: >=${minSamples} frames spanning >=${minWindowSec} s`, covered, `${valid.length} frames over ${windowSec.toFixed(1)} s`);
  if (!covered) return;
  const moving = deltas.filter((x) => Math.abs(x.d) > 1.5);
  const maxRate = moving.length ? Math.max(...moving.map((x) => Math.abs(x.d) / (x.dtMs / 1000))) : 0;
  let total = 0, reversal = 0;
  for (const x of deltas) { total += x.d; if (x.d < 0) reversal += x.d; }
  const top = [...deltas].sort((a, b) => Math.abs(b.d) - Math.abs(a.d)).slice(0, 4);
  console.log(`    max rate (|Δ|>1.5°)=${maxRate.toFixed(1)} °/s | total=${total.toFixed(1)}° | counter-turn sum=${reversal.toFixed(1)}°`);
  console.log(`    top deltas: ${top.map((x) => `${x.d.toFixed(1)}°/${x.dtMs.toFixed(0)}ms`).join('  ')}`);
  record(`${label} S1: smooth slow turn (max per-frame rate <= ${maxRateDps}°/s; real turn ${expectDps}°/s)`,
    maxRate <= maxRateDps, `max ${maxRate.toFixed(1)} °/s (over ${moving.length} moving pairs)`);

  if (!scoreProgress) return;
  record(`${label} S2: monotonic in the turn direction (counter-turn sum >= -${maxReversalDeg}°)`,
    reversal >= -maxReversalDeg, `counter-turn ${reversal.toFixed(1)}°`);

  const minTotal = minProgressFraction * expectDps * windowSec;
  record(`${label} S3: really turning (total >= ${minTotal.toFixed(0)}°)`,
    total >= minTotal, `total ${total.toFixed(1)}° over ${windowSec.toFixed(1)} s`);
}

function analyzeHandoff(label, { samples, actionTMs }, {
  truthDps = 2, stepExcessTolDeg = 12, rateTolDps = 12, postWindowMs = 4000,
  minSamples = 30, pairDtCeilMs = 3000, rateDtFloorMs = 0,
} = {}) {
  const valid = samples.filter((s) => s && Number.isFinite(s.course));
  const t0 = valid.length ? valid[0].tMs : 0;
  console.log(`\n  ${label}: ${valid.length}/${samples.length} valid frames; action at t+${Number.isFinite(actionTMs) ? ((actionTMs - t0) / 1000).toFixed(1) : '?'} s`);
  if (valid.length < minSamples || !Number.isFinite(actionTMs)) {
    record(`${label}: enough samples around the transition`, false,
      `valid=${valid.length} (need ${minSamples}) actionTMs=${actionTMs}`);
    return;
  }
  let maxExcess = 0;
  let maxExcessAtMs = 0;
  let maxRate = 0;
  let boundaryPairs = 0;
  for (let i = 1; i < valid.length; i++) {
    const dtMs = valid[i].tMs - valid[i - 1].tMs;
    if (dtMs < 4 || dtMs > pairDtCeilMs) continue;

    const nearAction = valid[i].tMs >= actionTMs - 1000 && valid[i - 1].tMs <= actionTMs + postWindowMs;
    if (!nearAction) continue;
    boundaryPairs += 1;
    const d = Math.abs(norm180(valid[i].course - valid[i - 1].course));
    const excess = d - truthDps * (dtMs / 1000);
    if (excess > maxExcess) { maxExcess = excess; maxExcessAtMs = valid[i].tMs - actionTMs; }

    if (d > 1.5) maxRate = Math.max(maxRate, d / (Math.max(dtMs, rateDtFloorMs) / 1000));
  }
  console.log(`    boundary pairs=${boundaryPairs} | max step excess=${maxExcess.toFixed(1)}° @ action+${(maxExcessAtMs / 1000).toFixed(2)} s | max rate=${maxRate.toFixed(1)} °/s`);
  record(`${label}: no course flip across the handoff (step excess <= ${stepExcessTolDeg}°, rate <= ${rateTolDps}°/s near the boundary)`,
    boundaryPairs > 0 && maxExcess <= stepExcessTolDeg && maxRate <= rateTolDps,
    `maxExcess=${maxExcess.toFixed(1)}° maxRate=${maxRate.toFixed(1)}°/s over ${boundaryPairs} pairs (truth ${truthDps}°/s)`);
}

function sleep(ms) { return new Promise((r) => setTimeout(r, ms)); }

async function main() {
  console.log(`\nTurning-plane heading QA (Batch 3 / skylight Task 4)`);
  console.log(`  App URL : ${APP_URL}\n`);

  try {
    const res = await fetch(APP_URL, { method: 'GET' });
    if (!res.ok) throw new Error(`HTTP ${res.status}`);
  } catch (e) {
    console.error(`\x1b[31mDev server not reachable at ${APP_URL} (${e.message}).\x1b[0m`);
    process.exit(2);
  }

  fs.mkdirSync(SHOT_DIR, { recursive: true });
  fs.mkdirSync(SHOT_DIR_V2, { recursive: true });

  const chromeExecutable = findChromeExecutable();
  const browser = await puppeteer.launch({
    headless: HEADFUL ? false : 'new',
    ...(chromeExecutable ? { executablePath: chromeExecutable } : {}),
    args: [
      '--no-sandbox',
      '--disable-setuid-sandbox',
      ...(HEADFUL ? [] : ['--use-gl=angle', '--use-angle=swiftshader']),
      '--disable-dev-shm-usage',
      '--disable-web-security',
      '--disable-background-timer-throttling',
      '--disable-renderer-backgrounding',
      '--window-size=1280,800',
    ],
  });

  const consoleErrors = [];
  const failedResponses = [];
  try {
    const page = await browser.newPage();
    await page.setViewport({ width: 1280, height: 800 });
    page.on('console', (msg) => {
      if (msg.type() === 'error') {
        const text = msg.text();
        if (!/Failed to load resource.*404/i.test(text)) consoleErrors.push(text);
      }
    });
    page.on('pageerror', (err) => consoleErrors.push(`pageerror: ${err.message}`));
    page.on('response', (response) => {
      if (response.status() >= 500) failedResponses.push(`${response.status()} ${response.url()}`);
    });

    await page.evaluateOnNewDocument((turn) => {
      window.__TURN = turn;
      window.__TURN.epochMs = Date.now();
      window.__TURN_HITS = { opensky: 0, mil: 0 };

      const norm360 = (d) => ((d % 360) + 360) % 360;

      window.__TURN.stateAt = (p, tSec) => {
        const alpha = p.alphaDeg0 + p.turnDps * tSec;
        const aRad = (alpha * Math.PI) / 180;
        const east = p.radiusM * Math.sin(aRad);
        const north = p.radiusM * Math.cos(aRad);
        const lat = p.cLat + north / 111320;
        const lon = p.cLon + east / (111320 * Math.cos((p.cLat * Math.PI) / 180));
        return {
          lon, lat,
          course: norm360(alpha + 90),
          speedMps: p.radiusM * ((p.turnDps * Math.PI) / 180),
        };
      };

      window.__TURN.hoverAt = (p, tSec) => {
        const east = p.driftAmpM * (Math.sin(2 * Math.PI * tSec / 41) + 0.6 * Math.sin(2 * Math.PI * tSec / 13.7));
        const north = p.driftAmpM * (Math.sin(2 * Math.PI * tSec / 53 + 1.3) + 0.6 * Math.sin(2 * Math.PI * tSec / 17.3 + 0.7));
        const lat = p.cLat + north / 111320;
        const lon = p.cLon + east / (111320 * Math.cos((p.cLat * Math.PI) / 180));
        const flip = Math.sin(2 * Math.PI * tSec / p.trackFlipSec) >= 0 ? 1 : -1;
        return { lon, lat, course: norm360(p.baseTrack + flip * 45), speedMps: 1.0 };
      };

      const realFetch = window.fetch.bind(window);
      const jsonResponse = (obj) => new Response(JSON.stringify(obj), {
        status: 200, headers: { 'Content-Type': 'application/json' },
      });

      window.fetch = (input, init) => {
        const url = typeof input === 'string' ? input : (input && input.url) || '';
        const T = window.__TURN;
        if (url.includes('/api/openai/hud-summary')) {
          return Promise.resolve(jsonResponse({ summary: 'Turning-flight QA' }));
        }

        const nowSec = Date.now() / 1000 + (T.timeOffsetSec || 0);
        const tRel = nowSec - T.epochMs / 1000;

        if (url.includes('/api/opensky-track')) return Promise.resolve(jsonResponse({ path: [] }));
        if (url.includes('/api/adsblol/trace')) {
          return Promise.resolve(jsonResponse({ timestamp: Math.floor(nowSec), trace: [] }));
        }
        if (url.includes('/api/opensky')) {
          T.__hitsGuard = ++window.__TURN_HITS.opensky;
          const row = (id, callsign, s, altM, category) => [
            id, callsign, 'Synthetica',
            Math.floor(nowSec),
            Math.floor(nowSec),
            s.lon, s.lat, altM,
            false,
            s.speedMps,
            s.course,
            0, null, null, null, false, 0,
            category ?? null,
          ];
          const states = T.flights.map((f) => row(f.icao, f.callsign, T.stateAt(f, tRel), f.altM, null));
          states.push(row(T.hover.icao, T.hover.callsign, T.hoverAt(T.hover, tRel), T.hover.altM, T.hover.category));
          states.push(row(T.slow.icao, T.slow.callsign, T.stateAt(T.slow, tRel), T.slow.altM, T.slow.category));
          if (T.heli65.active) states.push(row(T.heli65.icao, T.heli65.callsign, T.stateAt(T.heli65, tRel), T.heli65.altM, T.heli65.category));
          return Promise.resolve(jsonResponse({ time: Math.floor(nowSec), states }));
        }
        if (url.includes('/api/adsblol/mil')) {
          window.__TURN_HITS.mil++;
          const ac = T.military.map((m) => {
            const s = T.stateAt(m, tRel);
            return {
              hex: m.hex, flight: m.flight,
              lon: s.lon, lat: s.lat, alt_baro: m.altFt,
              track: s.course, gs: s.speedMps * 1.9438,
              t: m.t, r: m.r, ownOp: 'SYNTH AF',
              seen_pos: Math.max(0, -(T.timeOffsetSec || 0)),
            };
          });
          return Promise.resolve(jsonResponse({ msg: 'No error', now: Date.now(), ac }));
        }

        if (url.includes('/api/adsbdb/')) return Promise.resolve(jsonResponse({ found: false }));
        return realFetch(input, init);
      };
    }, TURN);

    console.log('Loading app...');
    await page.goto(APP_URL, { waitUntil: 'domcontentloaded', timeout: 60000 });
    await page.waitForFunction(
      () => window.__godsEyeView && window.__godsEyeView.viewer && window.__godsEyeView.dataManager,
      { timeout: 60000, polling: 200 }
    );
    console.log('  App globals ready.');

    await page.evaluate(() => {

      window.__findTrackedModel = function (icao) {
        const v = window.__godsEyeView.viewer;
        const out = [];
        const walk = (coll) => {
          const n = coll.length;
          for (let i = 0; i < n; i++) {
            const p = coll.get(i);
            if (!p) continue;
            if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }
            if (p.modelMatrix && typeof p.ready !== 'undefined') {
              if (icao && p.id !== icao) continue;
              out.push(p);
            }
          }
        };
        walk(v.scene.primitives);
        const shown = out.filter((m) => m.show && m.ready);
        if (icao) return shown[0] || null;
        const pool = shown.length ? shown : out;
        if (!pool.length) return null;
        const ent = v.trackedEntity;
        let tracked = null;
        if (ent && typeof ent.gevDisplayPosition === 'function') tracked = ent.gevDisplayPosition();
        if (!tracked) return pool[0];
        let best = null, bestD = Infinity;
        for (const m of pool) {
          const mm = m.modelMatrix;
          const dx = mm[12] - tracked.x, dy = mm[13] - tracked.y, dz = mm[14] - tracked.z;
          const d = dx * dx + dy * dy + dz * dz;
          if (d < bestD) { bestD = d; best = m; }
        }
        return best;
      };

      window.__courseFromModelMatrix = function (mm, headingOffsetDeg) {
        const v = window.__godsEyeView.viewer;
        const C3 = v.camera.position.constructor;
        const Carto = v.camera.positionCartographic.constructor;
        const carto = Carto.fromCartesian(new C3(mm[12], mm[13], mm[14]));
        if (!carto) return null;
        const sLat = Math.sin(carto.latitude), cLat = Math.cos(carto.latitude);
        const sLon = Math.sin(carto.longitude), cLon = Math.cos(carto.longitude);
        const ex = -sLon, ey = cLon, ez = 0;
        const nx = -sLat * cLon, ny = -sLat * sLon, nz = cLat;
        const xe = mm[0] * ex + mm[1] * ey + mm[2] * ez;
        const xn = mm[0] * nx + mm[1] * ny + mm[2] * nz;
        const hDeg = (Math.atan2(-xn, xe) * 180) / Math.PI;
        return (((hDeg - headingOffsetDeg) % 360) + 360) % 360;
      };

      window.__sampleModelCourse = async function (icao, headingOffsetDeg, windowMs, stepMs = 100) {
        const v = window.__godsEyeView.viewer;
        const tileset = window.__godsEyeView.tileset;
        const out = [];
        const start = performance.now();
        const priorDefaultLoop = v.useDefaultRenderLoop;
        const priorTilesetShow = tileset?.show;
        v.useDefaultRenderLoop = false;

        if (tileset) tileset.show = false;
        try {
          await new Promise((resolve) => {
            const remove = v.scene.preRender.addEventListener(() => {
              const m = window.__findTrackedModel(icao);
              const c = m ? window.__courseFromModelMatrix(m.modelMatrix, headingOffsetDeg) : null;
              out.push({ tMs: performance.now(), course: c, epochMs: Date.now() });
            });
            const step = () => {
              if (performance.now() - start >= windowMs) {
                remove();
                resolve();
                return;
              }
              v.render();
              setTimeout(step, stepMs);
            };
            step();
          });
        } finally {
          if (tileset) tileset.show = priorTilesetShow;
          v.useDefaultRenderLoop = priorDefaultLoop;
          v.scene.requestRender();
        }
        return out;
      };
    });

    console.log('Priming turning history through the render delay (30 s / 15 s)...');
    const primed = await page.evaluate(async () => {
      const dm = window.__godsEyeView.dataManager;
      const v = window.__godsEyeView.viewer;
      window.__TURN.timeOffsetSec = -32;
      await dm.setEnabled('flights', true);
      await dm.setEnabled('military', true);
      const fl = dm.layers.get('flights').module;
      const mil = dm.layers.get('military').module;
      fl.setParams({ models3d: true });
      mil.setParams({ models3d: true });
      for (const off of [-24, -16, -8, 0]) {
        window.__TURN.timeOffsetSec = off;
        await fl.update(v);
        await mil.update(v);
      }
      window.__TURN.timeOffsetSec = 0;

      window.__TURN_DRIVER = setInterval(() => { fl.update(v); mil.update(v); }, 15000);
      return { fl: fl.getStats().count, mil: mil.getStats().count, hits: window.__TURN_HITS };
    });
    console.log(`  flights count=${primed.fl} military count=${primed.mil} | shim hits opensky=${primed.hits.opensky} mil=${primed.hits.mil}`);
    record('inject: turning synthetic planes ingested (both layers)', primed.fl > 0 && primed.mil > 0,
      `flights=${primed.fl} military=${primed.mil}`);
    if (!(primed.fl > 0 && primed.mil > 0)) { finish(); return; }

    console.log('\nPhase 1 — flights layer (airplane.glb, heading offset 180°)');
    await page.evaluate((icao) => {
      window.__godsEyeView.dataManager.layers.get('flights').module.trackById(icao);
    }, TURN.flights[0].icao);

    const flModelUp = await page.waitForFunction((icao) => {
      const m = window.__findTrackedModel(icao);
      return !!(m && m.ready && m.show);
    }, { timeout: 40000, polling: 250 }, TURN.flights[0].icao).then(() => true).catch(() => false);
    record('flights: tracked 3D model rendered (ready+shown)', flModelUp, flModelUp ? 'model up' : 'model never became ready');
    if (!flModelUp) { finish(); return; }
    await sleep(1500);

    const readoutObservation = await observeTrackedHostPaint(page);
    const readoutHost = await page.evaluate(() => ({
      dedicatedCanvas: Boolean(document.getElementById('tracked-readout')),
      hostCanvas: Boolean(document.getElementById('world-overlay-canvas')),
    }));
    const readoutSample = readoutObservation.sample || {};
    record(
      'tracked readout: host-painted model with no dedicated canvas',
      !readoutHost.dedicatedCanvas && readoutHost.hostCanvas
        && readoutObservation.observed
        && readoutSample.hasPresentationModel
        && readoutSample.entryCount === 1
        && readoutSample.painted >= 1,
      readoutObservation.observed
        ? `id=${readoutSample.entryId} entries=${readoutSample.entryCount} hostPainted=${readoutSample.painted} legacy=${readoutHost.dedicatedCanvas}`
        : `timeout history=${JSON.stringify(readoutObservation.history)} legacy=${readoutHost.dedicatedCanvas}`,
    );

    const flSamples = await page.evaluate(
      (icao) => window.__sampleModelCourse(icao, 180, 40000),
      TURN.flights[0].icao,
    );
    analyze('flights', flSamples, {});

    {
      const last = [...flSamples].reverse().find((s) => Number.isFinite(s.course));
      const epochMs = await page.evaluate(() => window.__TURN.epochMs);
      if (last) {
        const tDispRel = (last.epochMs - epochMs) / 1000 - 30;
        const expected = arcState(TURN.flights[0], tDispRel).course;
        const err = Math.abs(norm180(last.course - expected));
        record('flights A5: displayed course aligned with arc tangent at displayed time (±35°)',
          err <= 35, `sampled ${last.course.toFixed(1)}° vs tangent ${expected.toFixed(1)}° (|err| ${err.toFixed(1)}°)`);
      } else {
        record('flights A5: displayed course aligned with arc tangent', false, 'no valid sample');
      }
    }

    console.log('\n  Screenshots (turning plane tracked in 3D) → qa-shots/b3/');
    await page.evaluate(() => {
      window.__godsEyeView.styleManager._setDetectionMode('DENSE');
    });
    await sleep(800);
    const shots = [
      ['flights-far-orbitA.png', async () => {                              }],
      ['flights-far-orbitB.png', () => page.evaluate(() => { window.__godsEyeView.viewer.camera.rotateRight(1.9); })],
      ['flights-near-orbitA.png', () => page.evaluate(() => {
        const cam = window.__godsEyeView.viewer.camera;

        cam.rotateRight(-1.9); cam.zoomIn(5200);
      })],
      ['flights-near-orbitB.png', () => page.evaluate(() => { window.__godsEyeView.viewer.camera.rotateLeft(1.2); })],
    ];
    for (const [name, move] of shots) {
      try { await move(); } catch (e) { console.log(`    (camera move for ${name} failed: ${e.message})`); }
      await sleep(1200);
      await page.screenshot({ path: path.join(SHOT_DIR, name) });
      console.log(`    saved ${name}`);
    }
    await page.evaluate(() => {
      window.__godsEyeView.styleManager._setDetectionMode('OFF');
    });

    console.log('\nPhase 2 — military layer (jet.glb, heading offset 180°)');
    await page.evaluate((hex) => {
      window.__godsEyeView.dataManager.layers.get('military').module.trackById(hex);
    }, TURN.military[0].hex);

    const milModelUp = await page.waitForFunction((hex) => {
      const m = window.__findTrackedModel(hex);
      return !!(m && m.ready && m.show);
    }, { timeout: 40000, polling: 250 }, TURN.military[0].hex).then(() => true).catch(() => false);
    record('military: tracked 3D model rendered (ready+shown)', milModelUp, milModelUp ? 'model up' : 'model never became ready');
    if (milModelUp) {
      await sleep(1500);
      const milSamples = await page.evaluate(
        (icao) => window.__sampleModelCourse(icao, 180, 40000),
        TURN.military[0].hex,
      );
      analyze('military', milSamples, {});
      {
        const last = [...milSamples].reverse().find((s) => Number.isFinite(s.course));
        const epochMs = await page.evaluate(() => window.__TURN.epochMs);
        if (last) {
          const tDispRel = (last.epochMs - epochMs) / 1000 - 15;
          const expected = arcState(TURN.military[0], tDispRel).course;
          const err = Math.abs(norm180(last.course - expected));
          record('military A5: displayed course aligned with arc tangent at displayed time (±35°)',
            err <= 35, `sampled ${last.course.toFixed(1)}° vs tangent ${expected.toFixed(1)}° (|err| ${err.toFixed(1)}°)`);
        } else {
          record('military A5: displayed course aligned with arc tangent', false, 'no valid sample');
        }
      }
      await page.evaluate(() => {
        window.__godsEyeView.styleManager._setDetectionMode('DENSE');
      });
      await sleep(800);
      for (const [name, move] of [
        ['military-orbitA.png', async () => { }],
        ['military-orbitB.png', () => page.evaluate(() => { window.__godsEyeView.viewer.camera.rotateRight(1.6); })],
        ['military-near-orbitA.png', () => page.evaluate(() => {
          const cam = window.__godsEyeView.viewer.camera;

          cam.rotateLeft(1.6); cam.zoomIn(5700);
        })],
        ['military-near-orbitB.png', () => page.evaluate(() => {
          window.__godsEyeView.viewer.camera.rotateRight(1.2);
        })],
      ]) {
        try { await move(); } catch (e) { console.log(`    (camera move for ${name} failed: ${e.message})`); }
        await sleep(1200);
        await page.screenshot({ path: path.join(SHOT_DIR, name) });
        console.log(`    saved ${name}`);
      }
      await page.evaluate(() => {
        window.__godsEyeView.styleManager._setDetectionMode('OFF');
      });
    }

    const sampleCourse = (offsetDeg, windowMs, icao, stepMs = 100) => page.evaluate(
      ({ id, offset, duration, step }) => window.__sampleModelCourse(id, offset, duration, step),
      { id: icao, offset: offsetDeg, duration: windowMs, step: stepMs },
    );

    const trackFlightsAndWaitModel = async (icao, label) => {
      await page.evaluate((id) => {
        window.__godsEyeView.dataManager.layers.get('flights').module.trackById(id);
      }, icao);
      const up = await page.waitForFunction((id) => {
        const m = window.__findTrackedModel(id);
        return !!(m && m.ready && m.show);
      }, { timeout: 40000, polling: 250 }, icao).then(() => true).catch(() => false);
      record(`${label}: tracked 3D model rendered (ready+shown)`, up, up ? 'model up' : 'model never became ready');
      return up;
    };

    console.log('\nPhase 3 — hovering helicopter (klass=helicopter, drift ~4 m, track flips ±45°)');
    if (await trackFlightsAndWaitModel(TURN.hover.icao, 'hover-heli')) {
      await sleep(1500);
      const heliSamples = await sampleCourse(180, 35000, TURN.hover.icao);
      analyzeHover('hover-heli', heliSamples, {});
      for (const [name, waitMs] of [['hover-heli-T0.png', 0], ['hover-heli-T8s.png', 8000]]) {
        if (waitMs) await sleep(waitMs);
        await page.screenshot({ path: path.join(SHOT_DIR_V2, name) });
        console.log(`    saved ${name}`);
      }
    }

    console.log('\nPhase 4 — slow plane in a tight turn (25 kt, 4°/s, R=184 m)');
    if (await trackFlightsAndWaitModel(TURN.slow.icao, 'slow-turn')) {
      await sleep(1500);
      const slowSamples = await sampleCourse(180, 40000, TURN.slow.icao);
      analyzeSlowTurn('slow-turn', slowSamples, { scoreProgress: false });

      const slowCadenceSamples = await sampleCourse(180, 18000, TURN.slow.icao, 600);
      analyzeSlowTurn('slow-turn / 600 ms cadence', slowCadenceSamples, {
        minSamples: 6,
        minWindowSec: 12,
        maxRateDps: 20,
        maxReversalDeg: 8,
      });
      for (const [name, move] of [
        ['slowturn-far.png', async () => {                              }],
        ['slowturn-near.png', () => page.evaluate(() => { window.__godsEyeView.viewer.camera.zoomIn(2500); })],
      ]) {
        try { await move(); } catch (e) { console.log(`    (camera move for ${name} failed: ${e.message})`); }
        await sleep(1200);
        await page.screenshot({ path: path.join(SHOT_DIR_V2, name) });
        console.log(`    saved ${name}`);
      }
    }

    console.log('\nPhase 5 — 65 kt helicopter: tracked↔fleet course handoff (click / click-away)');
    await page.evaluate(() => {
      window.__findModelByIcao = function (icao) {
        const v = window.__godsEyeView.viewer;
        const out = [];
        const walk = (coll) => {
          const n = coll.length;
          for (let i = 0; i < n; i++) {
            let p;
            try { p = coll.get(i); } catch { continue; }
            if (!p) continue;
            if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }
            if (p.modelMatrix && typeof p.ready !== 'undefined' && p.id === icao && p.show && p.ready) out.push(p);
          }
        };
        walk(v.scene.primitives);
        return out[0] || null;
      };
    });

    await page.evaluate(async () => {
      window.__TURN.heli65.active = true;
      const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
      fl.setParams({ models3d: false });
      await fl.update(window.__godsEyeView.viewer);
    });
    await sleep(4000);
    await page.evaluate((icao) => {
      window.__godsEyeView.dataManager.layers.get('flights').module.trackById(icao);
    }, TURN.heli65.icao);
    const heliTracked = await page.waitForFunction((icao) => {
      const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
      const ti = fl.getTrackedInfo();
      return !!(ti && ti.icao24 === icao && window.__godsEyeView.viewer.trackedEntity);
    }, { timeout: 15000, polling: 250 }, TURN.heli65.icao).then(() => true).catch(() => false);
    record('heli65: tracking engaged (2D billboard mode)', heliTracked,
      heliTracked ? 'tracked' : 'tracking never engaged');

    if (heliTracked) {

      console.log('  accumulating tracked time (60 s) so a frozen fleet entry would diverge ~120°...');
      await sleep(60000);

      const c1 = await page.evaluate(async ({ icao, actionAtMs, windowMs }) => {
        const v = window.__godsEyeView.viewer;
        const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
        const findFleetBillboard = (id) => {
          const out = [];
          const walk = (coll) => {
            const n = coll.length;
            for (let i = 0; i < n; i++) {
              let p;
              try { p = coll.get(i); } catch { continue; }
              if (!p) continue;
              if (typeof p.length === 'number' && typeof p.get === 'function') { walk(p); continue; }
              if (p.image !== undefined && p.alignedAxis !== undefined && p.id === id && p.show) out.push(p);
            }
          };
          walk(v.scene.primitives);
          return out[0] || null;
        };
        const out = [];
        const start = performance.now();
        let actionTMs = null;
        setTimeout(() => { actionTMs = performance.now(); fl.stopTracking(); }, actionAtMs);
        await new Promise((resolve) => {
          const remove = v.scene.preRender.addEventListener(() => {
            let rotRad = null;
            const ent = v.trackedEntity;
            if (ent && ent.billboard && ent.billboard.rotation) {
              try { rotRad = ent.billboard.rotation.getValue(v.clock.currentTime); } catch { rotRad = null; }
            } else {
              const bb = findFleetBillboard(icao);
              if (bb) rotRad = bb.rotation;
            }
            out.push({ tMs: performance.now(), course: rotRad == null ? null : (rotRad * 180) / Math.PI });
            if (performance.now() - start >= windowMs) { remove(); resolve(); }
          });
          v.scene.requestRender();
        });
        return { samples: out, actionTMs };
      }, { icao: TURN.heli65.icao, actionAtMs: 14000, windowMs: 40000 });
      analyzeHandoff('heli65 C1 (click-away, screen rotation)', c1, {
        truthDps: TURN.heli65.turnDps, stepExcessTolDeg: 15, rateTolDps: 15,

        postWindowMs: 10000, minSamples: 12, pairDtCeilMs: 8000, rateDtFloorMs: 1000,
      });

      await page.evaluate(() => {
        window.__godsEyeView.dataManager.layers.get('flights').module.setParams({ models3d: true });
      });
      const fleetModelUp = await page.evaluate(async (icao) => {
        const v = window.__godsEyeView.viewer;
        const tileset = window.__godsEyeView.tileset;
        const priorDefaultLoop = v.useDefaultRenderLoop;
        const priorTilesetShow = tileset?.show;
        v.useDefaultRenderLoop = false;
        if (tileset) tileset.show = false;
        try {
          const deadline = performance.now() + 40000;
          while (performance.now() < deadline) {
            v.render();
            if (window.__findModelByIcao(icao)) return true;
            await new Promise((resolve) => setTimeout(resolve, 100));
          }
          return false;
        } finally {
          if (tileset) tileset.show = priorTilesetShow;
          v.useDefaultRenderLoop = priorDefaultLoop;
          v.scene.requestRender();
        }
      }, TURN.heli65.icao);
      if (!fleetModelUp) {
        record('heli65 C2 (click): fleet model rendered before re-track', false, 'fleet model never became ready');
      } else {
        const c2 = await page.evaluate(async ({ icao, offsetDeg, actionAtMs, windowMs }) => {
          const v = window.__godsEyeView.viewer;
          const fl = window.__godsEyeView.dataManager.layers.get('flights').module;
          const out = [];
          const start = performance.now();
          let actionTMs = null;
          setTimeout(() => { actionTMs = performance.now(); fl.trackById(icao); }, actionAtMs);
          await new Promise((resolve) => {
            const remove = v.scene.preRender.addEventListener(() => {
              const m = window.__findModelByIcao(icao);
              const c = m ? window.__courseFromModelMatrix(m.modelMatrix, offsetDeg) : null;
              out.push({ tMs: performance.now(), course: c });
              if (performance.now() - start >= windowMs) { remove(); resolve(); }
            });
            v.scene.requestRender();
          });
          return { samples: out, actionTMs };
        }, { icao: TURN.heli65.icao, offsetDeg: 180, actionAtMs: 12000, windowMs: 35000 });
        analyzeHandoff('heli65 C2 (click, model course)', c2, {
          truthDps: TURN.heli65.turnDps, stepExcessTolDeg: 15, rateTolDps: 15,
          postWindowMs: 10000, minSamples: 12, pairDtCeilMs: 8000,
        });
      }

      await page.evaluate(() => {
        window.__godsEyeView.dataManager.layers.get('flights').module.stopTracking();
      });
    }

    record('no console errors during QA run', consoleErrors.length === 0,
      consoleErrors.length
        ? `${consoleErrors.length}: ${consoleErrors.slice(0, 3).join(' | ')}; responses=${failedResponses.slice(0, 3).join(' | ') || 'unidentified'}`
        : 'clean');

    finish();
  } finally {
    await browser.close();
  }

  function finish() {
    const failed = results.filter((r) => r.ok === false);
    const passed = results.filter((r) => r.ok === true);
    console.log(`\n${'─'.repeat(60)}`);
    console.log(`  RESULT: ${passed.length} passed, ${failed.length} failed`);
    console.log(`${'─'.repeat(60)}\n`);
    process.exitCode = failed.length > 0 ? 1 : 0;
  }
}

main().catch((err) => {
  console.error('\n\x1b[31mQA harness error:\x1b[0m', err && err.stack ? err.stack : err);
  process.exit(2);
});
