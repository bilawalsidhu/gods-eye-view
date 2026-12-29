// control_time moves the world timeline through the timeline's own store, so
// voice seeks, plays, pauses, sets the speed and goes live exactly as the
// timeline's controls do, and says what the clock does afterwards.
import test from 'node:test';
import assert from 'node:assert/strict';
import { bindFakeCesiumCamera } from '../testSupport/fakeCameraPort.mjs';
import { createPinia } from 'pinia';
import { worldClock } from '../time/worldClock.js';
import { useWorldTimeStore } from '../ui/stores/worldTime.js';
import {
  controlTime,
  localIso,
  MAX_OFFSET_MINUTES,
  parseVoiceTime,
  TIME_SPEEDS,
} from './timeActions.js';
import { GEV_ACTION_SCHEMAS } from './actionSchemas.js';
import { validateArgs } from '../../scripts/voice-bench/grade.mjs';

const HOUR = 3_600_000;
// The wall clock and the clock play runs on, held still for each test.
const NOW = Date.UTC(2026, 10, 30, 17, 30);

/** Hold the wall clock at NOW and the monotonic clock at 0 for the test. */
function holdTime(t) {
  t.mock.timers.enable({ apis: ['Date'], now: NOW });
  t.mock.method(globalThis.performance, 'now', () => 0);
}

/** The world time store over the page's clock, reset after the test. */
function timeStore(t) {
  holdTime(t);
  const pinia = createPinia();
  const store = useWorldTimeStore(pinia);
  t.after(() => {
    store.$dispose();
    worldClock.goLive();
    worldClock.setRate(1);
  });
  return store;
}

/** A layer that moves with the clock and covers the `hours` before now. */
function timedLayer(t, hours = 6) {
  const release = worldClock.hold('voice-test-radar');
  const unregister = worldClock.register({
    id: 'voice-test-radar',
    coverage: () => ({ start: Date.now() - hours * HOUR, end: Date.now() }),
  });
  t.after(() => {
    unregister();
    release();
  });
}

test('times are read on the local clock unless they name a zone', () => {
  const now = new Date(2026, 10, 30, 9, 30).getTime();
  // A time of day is today, or dayOffset days away.
  assert.equal(
    parseVoiceTime('18:00', -1, now),
    new Date(2026, 10, 29, 18, 0).getTime(),
  );
  assert.equal(
    parseVoiceTime('12:00', 0, now),
    new Date(2026, 10, 30, 12, 0).getTime(),
  );
  // A local date-time, and a bare date at its midnight.
  assert.equal(
    parseVoiceTime('2026-11-29T18:00', 0, now),
    new Date(2026, 10, 29, 18, 0).getTime(),
  );
  assert.equal(
    parseVoiceTime('2026-11-29', 0, now),
    new Date(2026, 10, 29).getTime(),
  );
  // Z or an offset is that instant.
  assert.equal(
    parseVoiceTime('2026-11-29T18:00:00Z', 0, now),
    Date.UTC(2026, 10, 29, 18),
  );
  assert.equal(
    parseVoiceTime('2026-11-29T18:00:00-08:00', 0, now),
    Date.UTC(2026, 10, 30, 2),
  );
  assert.equal(
    parseVoiceTime('2026-11-29T18:00:00.5+05:30', 0, now),
    Date.UTC(2026, 10, 29, 12, 30, 0, 500),
  );
  for (const bad of [
    'tomorrow',
    '25:00',
    '2026-02-30',
    '2026-13-01',
    '',
    // Impossible dates are refused with a zone too.
    '2026-02-30T10:00:00Z',
    '2026-04-31T10:00:00+02:00',
    '2026-11-29T24:00:00Z',
    // Two-digit years would read as the 1900s.
    '0099-01-01',
    '0050-06-01T12:00:00Z',
  ])
    assert.equal(parseVoiceTime(bad, 0, now), null, bad);
  // The local form carries the offset the person's clock has.
  const iso = localIso(Date.UTC(2026, 10, 29, 18));
  assert.match(iso, /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}[+-]\d{2}:\d{2}$/);
  assert.equal(Date.parse(iso), Date.UTC(2026, 10, 29, 18));
});

test('the control_time schema offers the timeline speeds and both kinds of seek', () => {
  const schema = GEV_ACTION_SCHEMAS.find(
    (tool) => tool.name === 'control_time',
  ).parameters;
  assert.deepEqual(schema.properties.action.enum, [
    'status',
    'seek',
    'play',
    'pause',
    'speed',
    'live',
  ]);
  assert.deepEqual(schema.properties.speed.enum, [...TIME_SPEEDS]);
  assert.equal(schema.properties.offsetMinutes.maximum, MAX_OFFSET_MINUTES);
  assert.equal(schema.properties.offsetMinutes.minimum, -MAX_OFFSET_MINUTES);
  // The speeds are the timeline's own.
  assert.deepEqual(TIME_SPEEDS, ['real', 'minute', 'hour', 'day', 'week']);
  assert.deepEqual(
    validateArgs(schema, { action: 'seek', at: '18:00', dayOffset: -1 }),
    [],
  );
  assert.deepEqual(
    validateArgs(schema, {
      action: 'seek',
      offsetMinutes: -60,
      relativeTo: 'timeline',
    }),
    [],
  );
  assert.ok(validateArgs(schema, { action: 'rewind' }).length > 0);
  assert.ok(
    validateArgs(schema, { action: 'speed', speed: 'fast' }).length > 0,
  );
  assert.ok(validateArgs(schema, { action: 'seek', bogus: 1 }).length > 0);
});

test('with no layer that has time to show, a move is refused plainly and status says so', (t) => {
  const store = timeStore(t);
  assert.equal(store.time.supported, false);
  for (const args of [
    { action: 'seek', offsetMinutes: -60 },
    { action: 'play' },
    { action: 'pause' },
    { action: 'speed', speed: 'hour' },
  ]) {
    const result = controlTime(args, { store });
    assert.equal(result.ok, false, args.action);
    assert.equal(result.code, 'NO_TIMELINE', args.action);
    assert.match(result.say, /no layer that is on has time to show/i);
  }
  assert.equal(worldClock.isLive(), true, 'nothing moved');
  const status = controlTime({ action: 'status' }, { store });
  assert.equal(status.ok, true);
  assert.equal(status.supported, false);
  assert.equal(status.live, true);
  assert.match(status.say, /no layer that is on has time to show/i);
});

test('a relative seek moves from the time shown and pauses, as a slider drag does', (t) => {
  const store = timeStore(t);
  timedLayer(t);
  const back = controlTime({ action: 'seek', offsetMinutes: -60 }, { store });
  assert.equal(back.ok, true);
  assert.equal(back.applied, true);
  assert.equal(back.clamped, false);
  assert.equal(back.live, false);
  assert.equal(back.playing, false);
  assert.equal(worldClock.isLive(), false);
  const at = worldClock.now();
  assert.equal(at, NOW - HOUR, 'an hour back');
  assert.equal(Date.parse(back.timeIso), at);
  assert.match(back.say, /paused at/);
  // "Back another hour" moves from the time shown.
  controlTime({ action: 'seek', offsetMinutes: -60 }, { store });
  assert.equal(worldClock.now(), at - HOUR);
  // From now, whatever is shown.
  controlTime(
    { action: 'seek', offsetMinutes: -30, relativeTo: 'now' },
    { store },
  );
  assert.equal(worldClock.now(), NOW - HOUR / 2);
});

test('an absolute seek goes to that time; outside the timeline it is held to the nearest end', (t) => {
  const store = timeStore(t);
  timedLayer(t, 6);
  const target = NOW - 2 * HOUR;
  const to = controlTime(
    { action: 'seek', at: new Date(target).toISOString() },
    { store },
  );
  assert.equal(to.ok, true);
  assert.equal(to.clamped, false);
  assert.equal(worldClock.now(), target);
  assert.ok(to.earliestIso && to.latestIso, 'the reach is reported');

  // Before the earliest time the timeline reaches.
  const early = controlTime(
    { action: 'seek', offsetMinutes: -24 * 60, relativeTo: 'now' },
    { store },
  );
  assert.equal(early.ok, true);
  assert.equal(early.clamped, true);
  assert.equal(early.clampedTo, 'earliest');
  assert.equal(early.timeIso, early.earliestIso);
  assert.equal(early.live, false);
  assert.match(early.say, /outside the timeline/);
  assert.notEqual(early.requestedIso, early.timeIso);

  // Past now: held to the end, which is now, so the timeline goes live.
  const late = controlTime(
    { action: 'seek', offsetMinutes: 120, relativeTo: 'now' },
    { store },
  );
  assert.equal(late.clamped, true);
  assert.equal(late.clampedTo, 'latest');
  assert.equal(late.live, true);
  assert.equal(worldClock.isLive(), true);
  assert.match(late.say, /live/);

  for (const bad of [
    { action: 'seek' },
    { action: 'seek', at: '18:00', offsetMinutes: -60 },
    { action: 'seek', at: 'next week' },
  ]) {
    const result = controlTime(bad, { store });
    assert.equal(result.ok, false);
    assert.equal(result.code, 'BAD_VALUE');
  }
  // An unreadable at names the form that does read: a time of day plus dayOffset.
  const unread = controlTime(
    { action: 'seek', at: 'yesterday 18:00' },
    { store },
  );
  assert.equal(unread.ok, false);
  assert.match(unread.say, /"18:00" with dayOffset -1/);
});

test('play, pause, speed and live go through the timeline store and report the result', (t) => {
  const store = timeStore(t);
  timedLayer(t);
  // Live: there is nothing to play from or pause.
  const livePlay = controlTime({ action: 'play' }, { store });
  assert.equal(livePlay.ok, true);
  assert.equal(livePlay.applied, false);
  assert.equal(livePlay.code, 'LIVE');
  assert.equal(livePlay.playing, false);
  assert.equal(worldClock.isPlaying(), false);
  const livePause = controlTime({ action: 'pause' }, { store });
  assert.equal(livePause.applied, false);
  assert.equal(livePause.live, true);
  const already = controlTime({ action: 'live' }, { store });
  assert.equal(already.applied, false);
  assert.match(already.say, /^Already live/);

  controlTime({ action: 'seek', offsetMinutes: -180 }, { store });
  const play = controlTime({ action: 'play', speed: 'hour' }, { store });
  assert.equal(play.ok, true);
  assert.equal(play.applied, true);
  assert.equal(play.playing, true);
  assert.equal(play.speed, 'hour');
  assert.equal(store.speed, 'hour');
  assert.equal(worldClock.getRate(), 3_600);
  assert.match(play.say, /playing at one hour per second/);
  // Play while playing does not toggle it off.
  const again = controlTime({ action: 'play' }, { store });
  assert.equal(again.playing, true);
  assert.equal(worldClock.isPlaying(), true);

  const speed = controlTime({ action: 'speed', speed: 'day' }, { store });
  assert.equal(speed.speed, 'day');
  assert.equal(speed.playing, true, 'a speed change keeps playing');
  assert.equal(worldClock.getRate(), 86_400);

  const pause = controlTime({ action: 'pause' }, { store });
  assert.equal(pause.applied, true);
  assert.equal(pause.playing, false);
  assert.equal(worldClock.isPlaying(), false);
  const paused = controlTime({ action: 'pause' }, { store });
  assert.equal(paused.applied, false);
  assert.match(paused.say, /^Already paused/);

  const status = controlTime({ action: 'status' }, { store });
  assert.equal(status.ok, true);
  assert.equal(status.applied, false);
  assert.equal(status.live, false);
  assert.equal(status.playing, false);
  assert.equal(status.speed, 'day');
  assert.ok(status.nowLocal && status.nowWeekday);
  assert.ok(status.earliestLocal && status.latestLocal);

  const live = controlTime({ action: 'live' }, { store });
  assert.equal(live.applied, true);
  assert.equal(live.live, true);
  assert.equal(worldClock.isLive(), true);
  assert.equal(
    live.speed,
    'day',
    'the speed stays chosen, as the clock keeps it',
  );

  const badSpeed = controlTime({ action: 'speed', speed: 'warp' }, { store });
  assert.equal(badSpeed.ok, false);
  assert.deepEqual(badSpeed.speeds, [...TIME_SPEEDS]);
});

test('play at the end of the track starts again from the start, as the Play button does', (t) => {
  const store = timeStore(t);
  // A track that runs into the future (a satellite's), so its end is not now.
  const release = worldClock.hold('voice-test-future');
  const start = NOW - HOUR;
  const end = NOW + 2 * HOUR;
  const unregister = worldClock.register({
    id: 'voice-test-future',
    coverage: () => ({ start, end }),
  });
  t.after(() => {
    unregister();
    release();
  });
  const atEnd = controlTime(
    { action: 'seek', offsetMinutes: 600, relativeTo: 'now' },
    { store },
  );
  assert.equal(atEnd.clampedTo, 'latest');
  assert.equal(atEnd.live, false);
  assert.equal(worldClock.now(), end);
  const play = controlTime({ action: 'play' }, { store });
  assert.equal(play.playing, true);
  assert.ok(worldClock.now() < end - HOUR, 'from the start');
  assert.match(play.say, /plays again from the start/);
});

test('while a scene plays it owns the clock: moves are refused, status still answers', (t) => {
  const store = timeStore(t);
  timedLayer(t);
  const scenePlaying = () => true;
  for (const action of ['seek', 'play', 'pause', 'speed', 'live']) {
    const result = controlTime(
      { action, offsetMinutes: -60, speed: 'hour' },
      { store, scenePlaying },
    );
    assert.equal(result.ok, false, action);
    assert.equal(result.code, 'SCENE_PLAYING', action);
    assert.match(result.say, /scene is playing/i);
  }
  assert.equal(worldClock.isLive(), true, 'nothing moved');
  assert.equal(store.speed, 'real');
  assert.equal(
    controlTime({ action: 'status' }, { store, scenePlaying }).ok,
    true,
  );
});

test('the voice runner moves the page timeline, and refuses while a scene plays', async (t) => {
  const { createGevActionRunner } = await import('./gevActions.js');
  const { applicationPinia } = await import('../ui/vueRuntime.js');
  const { fakeVoiceManager, fakeVoiceViewer, installVoiceWindow } =
    await import('../testSupport/voiceRunnerFakes.mjs');
  installVoiceWindow();
  holdTime(t);
  const store = useWorldTimeStore(applicationPinia());
  t.after(() => {
    worldClock.goLive();
    worldClock.setRate(1);
  });
  timedLayer(t);
  const sceneDirector = { running: false };
  const viewer = fakeVoiceViewer();
  bindFakeCesiumCamera(viewer);
  const runner = createGevActionRunner({
    viewer,
    dataManager: fakeVoiceManager(),
    sceneDirector,
  });
  t.after(() => runner.dispose());
  const back = await runner('control_time', {
    action: 'seek',
    offsetMinutes: -60,
  });
  assert.equal(back.ok, true);
  assert.equal(back.action, 'control_time');
  assert.equal(back.live, false);
  assert.equal(store.time.live, false, 'the timeline store shows it');
  assert.equal(worldClock.now(), NOW - HOUR);

  sceneDirector.running = true;
  const refused = await runner('control_time', { action: 'live' });
  assert.equal(refused.ok, false);
  assert.equal(refused.code, 'SCENE_PLAYING');
  assert.equal(worldClock.isLive(), false);
  sceneDirector.running = false;

  assert.equal(worldClock.isLive(), false);
  const live = await runner('control_time', { action: 'live' });
  assert.equal(live.live, true);
});

test('a day offset alone ("yesterday") moves back whole days from now', (t) => {
  const store = timeStore(t);
  timedLayer(t);
  const back = controlTime(
    { action: 'seek', dayOffset: -1, relativeTo: 'now' },
    { store },
  );
  assert.equal(back.ok, true, back.error);
  assert.equal(back.applied, true);
  const expected = NOW - 24 * HOUR;
  const at = back.clamped ? null : worldClock.now();
  if (at !== null) assert.equal(at, expected, 'a day back');
  assert.equal(
    Date.parse(back.requestedIso),
    expected,
    'a day back was asked for',
  );
});
