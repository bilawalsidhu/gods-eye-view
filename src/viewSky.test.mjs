import assert from 'node:assert/strict';
import { test } from 'node:test';

import { bindRenderer } from './render/rendererOf.js';
import { createStubRenderer } from './render/stub/index.js';
import { createViewSky } from './viewSky.js';

function setup(saved = new Map()) {
  const renderer = createStubRenderer();
  const host = {};
  const unbind = bindRenderer(host, renderer);
  const published = [];
  const owners = [];
  const store = {
    publishSky: (view) => published.push(view),
    connect: (actions) => (owners.push(actions), actions),
    detach: (token) => owners.splice(owners.indexOf(token), 1),
  };
  const storage = {
    getItem: (k) => saved.get(k) ?? null,
    setItem: (k, v) => saved.set(k, v),
  };
  const act = (name, ...args) => owners.at(-1)?.[name](...args);
  const sky = createViewSky(host, { store, storage });
  return {
    renderer,
    published,
    owners,
    act,
    saved,
    sky,
    done() {
      sky.destroy();
      unbind();
      renderer.destroy();
    },
  };
}

test('the Sky group shows the renderer’s sky, untouched until the user sets it', (t) => {
  const s = setup();
  t.after(() => s.done());
  const before = s.renderer.globe.sky.get();
  const shown = s.published.at(-1);
  assert.equal(shown.switches.atmosphere, before.atmosphere);
  assert.equal(shown.switches.lighting, before.lighting);
  assert.equal(shown.milkyWay, Math.round(before.milkyWay * 100));
  assert.equal(s.saved.size, 0, 'nothing saved before a change');
});

test('a switch or the Milky Way slider sets the sky, shows it and is kept for the next visit', (t) => {
  const s = setup();
  t.after(() => s.done());
  s.act('setSkySwitch', 'lighting', true);
  s.act('setSkySwitch', 'stars', false);
  s.act('setSkyMilkyWay', 40);
  const sky = s.renderer.globe.sky.get();
  assert.equal(sky.lighting, true);
  assert.equal(sky.stars, false);
  assert.equal(sky.milkyWay, 0.4);
  const shown = s.published.at(-1);
  assert.equal(shown.switches.lighting, true);
  assert.equal(shown.switches.stars, false);
  assert.equal(shown.milkyWay, 40);
  // External dimming (Anime fade) does not replace the published slider value.
  s.renderer.globe.sky.set({ milkyWay: 0 });
  s.act('setSkySwitch', 'moon', !sky.moon);
  assert.equal(s.published.at(-1).milkyWay, 40);
  s.act('setSkySwitch', 'fog', false);
  assert.equal(
    s.renderer.globe.sky.get().fog,
    sky.fog,
    'fog is not a panel switch',
  );
  s.act('setSkyMilkyWay', 'x');
  assert.equal(
    s.renderer.globe.sky.get().milkyWay,
    0,
    'a bad value changes nothing',
  );
  const saved = s.saved;

  const next = setup(saved);
  t.after(() => next.done());
  const again = next.renderer.globe.sky.get();
  assert.equal(again.lighting, true);
  assert.equal(again.stars, false);
  assert.equal(again.milkyWay, 0.4);
});

test('resetSky restores the boot sky and clears choices across visits', (t) => {
  const first = setup();
  t.after(() => first.done());
  const boot = first.renderer.globe.sky.get();
  const shown = first.published.at(-1);
  first.act('setSkySwitch', 'lighting', !boot.lighting);

  const next = setup(first.saved);
  t.after(() => next.done());
  assert.equal(next.renderer.globe.sky.get().lighting, !boot.lighting);
  next.act('setSkySwitch', 'stars', !boot.stars);
  next.act('setSkyMilkyWay', 20);
  next.renderer.globe.sky.set({ fog: !boot.fog });
  const before = next.published.length;
  next.act('resetSky');
  assert.deepEqual(next.renderer.globe.sky.get(), { ...boot, fog: !boot.fog });
  assert.deepEqual(next.published.slice(before), [shown]);
  assert.deepEqual(JSON.parse(next.saved.get('godsEyeView.viewSky')), {});

  const reload = setup(next.saved);
  t.after(() => reload.done());
  assert.deepEqual(reload.renderer.globe.sky.get(), boot);
});

test('destroy hides the group and stops answering its controls', () => {
  const s = setup();
  s.done();
  assert.equal(s.published.at(-1), null);
  assert.equal(s.owners.length, 0);
});

test('milkyWayScale scales renderer writes while keeping the chosen slider value', (t) => {
  const renderer = createStubRenderer();
  const host = {};
  const unbind = bindRenderer(host, renderer);
  const published = [];
  let action = null;
  let scale = 0;
  const store = {
    publishSky: (view) => published.push(view),
    connect: (actions) => ((action = actions), actions),
    detach: () => (action = null),
  };
  const saved = new Map();
  const storage = {
    getItem: (k) => saved.get(k) ?? null,
    setItem: (k, v) => saved.set(k, v),
  };
  const boot = renderer.globe.sky.get();
  const sky = createViewSky(host, {
    store,
    storage,
    milkyWayScale: () => scale,
  });
  t.after(() => {
    sky.destroy();
    unbind();
    renderer.destroy();
  });

  action.setSkyMilkyWay(80);
  assert.equal(renderer.globe.sky.get().milkyWay, 0);
  assert.equal(published.at(-1).milkyWay, 80);
  assert.equal(JSON.parse(saved.get('godsEyeView.viewSky')).milkyWay, 0.8);

  action.resetSky();
  assert.equal(renderer.globe.sky.get().milkyWay, 0);
  assert.equal(published.at(-1).milkyWay, Math.round(boot.milkyWay * 100));

  scale = 0.5;
  action.resetSky();
  assert.ok(
    Math.abs(renderer.globe.sky.get().milkyWay - boot.milkyWay * 0.5) < 1e-9,
  );
});
