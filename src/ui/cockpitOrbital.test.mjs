// src/ui/cockpitOrbital.test.mjs — the orbital view HUD shows what the
// Cockpit controller publishes to the store, over happy-dom.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createPinia } from 'pinia';
import { createApp, nextTick } from 'vue';
import { useCockpitStore } from './stores/cockpit.js';
import CockpitOrbital from './views/panels/CockpitOrbital.vue';
import { ownerFlagStyle } from './ownerFlag.js';

/** Let a settled promise reach the view. */
async function settle() {
  await new Promise((resolve) => setTimeout(resolve, 0));
  await nextTick();
}

const VIEW = Object.freeze({
  name: 'ISS (ZARYA)',
  classLabel: 'STATION · ISS',
  altitudeM: 418_400,
  velocityMps: 7_662,
  latitude: 12.3456,
  longitude: -45.6789,
  zoom: 4,
  zoomSteps: [1, 2, 4, 8],
  footprintKm: 61.4,
  transition: { active: false, blurPx: 0, lockTick: false },
});

function fixture(t) {
  document.body.replaceChildren();
  const host = document.body.appendChild(document.createElement('div'));
  const pinia = createPinia();
  const app = createApp(CockpitOrbital).use(pinia);
  app.mount(host);
  t.after(() => app.unmount());
  const store = useCockpitStore(pinia);
  const section = () => document.getElementById('cockpit-orbital');
  const text = (selector) =>
    section().querySelector(selector)?.textContent.trim() ?? null;
  return { store, section, text };
}

test('the orbital HUD is hidden until a satellite view is published', async (t) => {
  const f = fixture(t);
  assert.equal(f.section().hidden, true);
  assert.equal(
    f.section().querySelector('#cockpit-orbital-zoom-in') === null,
    true,
  );
});

test('the orbital left panel folds its details independently of the zoom controls', async (t) => {
  const f = fixture(t);
  f.store.publishOrbital({ ...VIEW });
  await nextTick();
  const panel = f.section().querySelector('aside.cockpit-context-window');
  const details = panel.querySelector('#cockpit-orbital-details');
  const toggle = panel.querySelector(
    '[aria-controls="cockpit-orbital-details"]',
  );
  assert.ok(details.querySelector('.cockpit-orbital-altitude'));
  toggle.click();
  await nextTick();
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(details.style.display, 'none');
  assert.equal(
    f.section().querySelector('#cockpit-orbital-zoom-in').disabled,
    false,
  );
  toggle.click();
  await nextTick();
  assert.equal(details.style.display, '');
});

test('the orbital panel steps independently of the visible signal rows', async (t) => {
  const f = fixture(t);
  const rides = [];
  const owner = f.store.connect({
    rideOrbitalSatellite: (id) => rides.push(id),
  });
  t.after(() => f.store.detach(owner));
  f.store.publishOrbital({ ...VIEW });
  await nextTick();
  const previous = f.section().querySelector('button[aria-label="Previous"]');
  const next = f.section().querySelector('button[aria-label="Next"]');
  assert.equal(
    previous.closest('nav').getAttribute('aria-label'),
    'Step between satellites',
  );
  assert.equal(previous.disabled, true);
  assert.equal(next.disabled, true);
  f.store.publishOrbital({
    ...VIEW,
    navigation: {
      previous: { id: '100' },
      next: { id: '200' },
      closest: [
        { id: '300', label: 'Distant satellite', distance: '4,000 KM' },
      ],
    },
  });
  await nextTick();
  assert.equal(previous.disabled, false);
  assert.equal(next.disabled, false);
  next.click();
  previous.click();
  const closest = f.section().querySelector('.cockpit-orbital-contacts button');
  assert.match(closest.textContent, /Distant satellite.*4,000 KM/s);
  closest.click();
  assert.deepEqual(rides, ['200', '100', '300']);
});

test('a published orbital view renders its readouts and zoom controls', async (t) => {
  const f = fixture(t);
  f.store.publishOrbital({ ...VIEW });
  await nextTick();
  assert.equal(f.section().hidden, false);
  assert.equal(f.text('.cockpit-orbital-kicker'), 'ORBITAL VIEW · NADIR');
  assert.equal(f.text('.cockpit-orbital-name'), 'ISS (ZARYA)');
  assert.equal(f.text('.cockpit-orbital-class'), 'STATION · ISS');
  assert.equal(f.text('.cockpit-orbital-altitude'), '418 KM');
  assert.equal(f.text('.cockpit-orbital-velocity'), '7.66 KM/S');
  assert.match(f.text('.cockpit-orbital-subpoint'), /12\.346°N.*45\.679°W/);
  assert.equal(f.text('.cockpit-orbital-north'), 'NORTH UP');
  assert.equal(f.text('.cockpit-orbital-zoom'), 'ZOOM 4×');
  assert.equal(f.text('.cockpit-orbital-swath'), 'SWATH 61 KM');

  const zoomIn = document.getElementById('cockpit-orbital-zoom-in');
  const zoomOut = document.getElementById('cockpit-orbital-zoom-out');
  assert.equal(zoomIn.getAttribute('aria-label'), 'Zoom in');
  assert.equal(zoomOut.getAttribute('aria-label'), 'Zoom out');
  assert.equal(zoomIn.disabled, false);
  assert.equal(zoomOut.disabled, false);
  assert.ok(f.section().querySelector('.cockpit-orbital-reticle'));
});

test('zoom buttons stop at the ends of the zoom steps', async (t) => {
  const f = fixture(t);
  f.store.publishOrbital({ ...VIEW, zoom: 8, footprintKm: 7.25 });
  await nextTick();
  assert.equal(
    document.getElementById('cockpit-orbital-zoom-in').disabled,
    true,
  );
  assert.equal(f.text('.cockpit-orbital-swath'), 'SWATH 7.3 KM');
  f.store.publishOrbital({ ...VIEW, zoom: 1 });
  await nextTick();
  assert.equal(
    document.getElementById('cockpit-orbital-zoom-out').disabled,
    true,
  );
  assert.equal(
    document.getElementById('cockpit-orbital-zoom-in').disabled,
    false,
  );
});

test('an unknown velocity leaves its row out', async (t) => {
  const f = fixture(t);
  f.store.publishOrbital({ ...VIEW, velocityMps: null });
  await nextTick();
  assert.equal(
    f.section().querySelector('.cockpit-orbital-velocity') === null,
    true,
  );
  assert.equal(f.text('.cockpit-orbital-altitude'), '418 KM');
});

test('a zoom step reflects its blur and lock tick', async (t) => {
  const f = fixture(t);
  f.store.publishOrbital({
    ...VIEW,
    transition: { active: true, blurPx: 4.5, lockTick: false },
  });
  await nextTick();
  assert.ok(f.section().classList.contains('cockpit-orbital-focusing'));
  assert.equal(
    f.section().style.getPropertyValue('--cockpit-orbital-blur'),
    '4.50px',
  );
  const reticle = f.section().querySelector('.cockpit-orbital-reticle');
  assert.equal(
    reticle.classList.contains('cockpit-orbital-reticle-lock'),
    false,
  );

  f.store.publishOrbital({
    ...VIEW,
    transition: { active: false, blurPx: 0, lockTick: true },
  });
  await nextTick();
  assert.ok(!f.section().classList.contains('cockpit-orbital-focusing'));
  assert.equal(
    f.section().style.getPropertyValue('--cockpit-orbital-blur'),
    '0px',
  );
  assert.ok(
    f
      .section()
      .querySelector('.cockpit-orbital-reticle')
      .classList.contains('cockpit-orbital-reticle-lock'),
  );
});

test('publishing null hides the orbital HUD again', async (t) => {
  const f = fixture(t);
  f.store.publishOrbital({ ...VIEW });
  await nextTick();
  assert.equal(f.section().hidden, false);
  f.store.publishOrbital(null);
  await nextTick();
  assert.equal(f.section().hidden, true);
  assert.equal(
    f.section().querySelector('.cockpit-orbital-name') === null,
    true,
  );
});

const ISS_TLE = Object.freeze({
  line1:
    '1 25544U 98067A   26308.34166667  .00016717  00000-0  30306-3 0  9993',
  line2:
    '2 25544  51.6416 247.4627 0006703 130.5360 325.0288 15.50377579477310',
  epochMs: Date.UTC(2026, 10, 4, 8, 12, 0),
});

test('the place below shows at the top once known', async (t) => {
  const f = fixture(t);
  f.store.publishOrbital({ ...VIEW, place: undefined });
  await nextTick();
  assert.equal(
    f.section().querySelector('#cockpit-orbital-over') === null,
    true,
  );
  const over = () =>
    f.section().querySelector('#cockpit-orbital-over strong')?.textContent;
  f.store.publishOrbital({
    ...VIEW,
    place: { kind: 'country', name: 'France', countryCode: 'FR' },
  });
  await nextTick();
  assert.match(f.text('#cockpit-orbital-over'), /^CURRENTLY OVER/);
  assert.equal(over(), 'France');
  // The division as Natural Earth names it, the country localized.
  const sichuan = {
    kind: 'country',
    name: 'China',
    countryCode: 'CN',
    division: 'Sichuan',
    near: null,
  };
  f.store.publishOrbital({ ...VIEW, place: sichuan });
  await nextTick();
  assert.equal(over(), 'Sichuan, China');
  // From 8x, the populated place in view.
  f.store.publishOrbital({ ...VIEW, place: { ...sichuan, near: 'Chengdu' } });
  await nextTick();
  assert.equal(over(), 'Sichuan, China · near Chengdu');
  f.store.publishOrbital({
    ...VIEW,
    place: { kind: 'sea', name: 'Caspian Sea', countryCode: null },
  });
  await nextTick();
  assert.equal(over(), 'Caspian Sea');
  // No feature holds the point (a gap at a simplified coastline): the band
  // says nothing rather than call land open ocean.
  f.store.publishOrbital({ ...VIEW, place: null });
  await nextTick();
  assert.equal(document.querySelector('#cockpit-orbital-over') === null, true);
});

test('over water the banner names the land ahead, how far and how soon', async (t) => {
  const f = fixture(t);
  const sea = { kind: 'sea', name: 'Arabian Sea', countryCode: null };
  f.store.publishOrbital({
    ...VIEW,
    place: sea,
    landfall: {
      name: 'Somalia',
      countryCode: 'SO',
      island: null,
      distanceKm: 968.6,
      etaS: 137.4,
      eta: 'T−2:17',
    },
  });
  await nextTick();
  const landfall = () =>
    f
      .section()
      .querySelector('#cockpit-orbital-over .cockpit-orbital-landfall');
  assert.equal(f.text('#cockpit-orbital-over strong'), 'Arabian Sea');
  assert.equal(landfall().querySelector('span').textContent, 'LAND AHEAD');
  assert.equal(
    landfall().querySelector('em').textContent,
    'Somalia · 969 KM · T−2:17',
  );
  // An island it names comes first.
  f.store.publishOrbital({
    ...VIEW,
    place: sea,
    landfall: {
      name: 'Yemen',
      countryCode: 'YE',
      island: 'Socotra',
      distanceKm: 621.9,
      etaS: null,
      eta: '',
    },
  });
  await nextTick();
  assert.equal(
    landfall().querySelector('em').textContent,
    'Socotra, Yemen · 622 KM',
  );
  // Over land, none.
  f.store.publishOrbital({
    ...VIEW,
    place: { kind: 'country', name: 'Somalia', countryCode: 'SO' },
    landfall: null,
  });
  await nextTick();
  assert.equal(landfall(), null);
});

test('the map overlay layers sit under the reticle, and not in a station view', async (t) => {
  const f = fixture(t);
  f.store.publishOrbital({ ...VIEW, mount: null });
  await nextTick();
  const canvas = f.section().querySelector('canvas#cockpit-orbital-geo');
  const labels = f.section().querySelector('#cockpit-orbital-geo-labels');
  assert.ok(canvas && labels);
  assert.equal(canvas.getAttribute('aria-hidden'), 'true');
  assert.equal(labels.getAttribute('aria-hidden'), 'true');
  // Painted first, so the reticle and readouts draw over it.
  const order = [...f.section().children].map((node) => node.className);
  assert.ok(
    order.indexOf('cockpit-orbital-geo') <
      order.indexOf('cockpit-orbital-reticle'),
    order.join(),
  );
  f.store.publishOrbital({ ...VIEW, mount: 'From the Cupola' });
  await nextTick();
  assert.equal(f.section().querySelector('#cockpit-orbital-geo'), null);
  assert.equal(f.section().querySelector('#cockpit-orbital-geo-labels'), null);
});

test('an owner country shows its flag from the sheet, or its code if the sheet will not load', async (t) => {
  // The sheet loads through an Image; this one answers when told.
  const images = [];
  const RealImage = globalThis.Image;
  globalThis.Image = class {
    constructor() {
      images.push(this);
    }
  };
  t.after(() => {
    globalThis.Image = RealImage;
  });
  const f = fixture(t);
  f.store.publishOrbital({
    ...VIEW,
    owner: { countryCode: 'US', label: 'USA' },
  });
  await nextTick();
  assert.equal(
    f.section().querySelector('.cockpit-orbital-flag') === null,
    true,
  );
  assert.equal(images.length, 1, 'the sheet is asked for');
  images[0].onerror();
  await settle();
  // No sheet: the code, so the owner never disappears.
  assert.equal(f.text('.cockpit-orbital-owner-badge'), 'US');
  // Another satellite of the same country asks again.
  f.store.publishOrbital({ ...f.store.orbital, noradId: 43013 });
  await nextTick();
  assert.equal(images.length, 2, 'a new ride asks again');
  images[1].onerror();
  await settle();
  // The next flag asks again; this time the sheet comes.
  f.store.publishOrbital({
    ...f.store.orbital,
    owner: { countryCode: 'FR', label: 'France' },
  });
  await nextTick();
  assert.equal(images.length, 3);
  images[2].onload();
  await settle();
  const flag = f.section().querySelector('.cockpit-orbital-flag');
  assert.equal(flag.getAttribute('role'), 'img');
  assert.equal(flag.getAttribute('aria-label'), 'France');
  assert.equal(
    flag.style.backgroundPosition,
    ownerFlagStyle('FR').backgroundPosition,
  );
  assert.equal(
    f.section().querySelector('.cockpit-orbital-owner-badge') === null,
    true,
  );
});

test('the readout names the owner, operator and element set', async (t) => {
  const f = fixture(t);
  f.store.publishOrbital({
    ...VIEW,
    noradId: 25544,
    cosparId: '1998-067A',
    tle: ISS_TLE,
    // A country with no flag on the sheet shows as a badge, named in the
    // reader's language.
    owner: { countryCode: 'IS', label: 'Ísland' },
    operator: 'NASA',
  });
  await nextTick();
  assert.equal(f.text('.cockpit-orbital-name'), 'ISS (ZARYA)');
  assert.equal(f.text('.cockpit-orbital-owner-badge'), 'Ísland');
  assert.equal(
    f.section().querySelector('.cockpit-orbital-owner-badge').title,
    'Iceland',
  );
  assert.equal(f.text('.cockpit-orbital-operator'), 'NASA');
  assert.equal(
    f.text('.cockpit-orbital-ident-text'),
    'NORAD 25544 · 1998-067A · EPOCH 2026-11-04 08:12Z',
  );
  // The element set's age, as the controller reads it on each publish.
  f.store.publishOrbital({
    ...f.store.orbital,
    tleAgeMs: 13.5 * 3_600_000,
  });
  await nextTick();
  assert.equal(
    f.text('.cockpit-orbital-ident-text'),
    'NORAD 25544 · 1998-067A · EPOCH 2026-11-04 08:12Z · 13 H OLD',
  );
  f.store.publishOrbital({ ...f.store.orbital, tleAgeMs: 50 * 3_600_000 });
  await nextTick();
  assert.match(f.text('.cockpit-orbital-ident-text'), / · 2 D OLD$/);
  f.store.publishOrbital({ ...f.store.orbital, tleAgeMs: 10 * 60_000 });
  await nextTick();
  assert.match(f.text('.cockpit-orbital-ident-text'), / · <1 H OLD$/);
  f.store.publishOrbital({ ...f.store.orbital, tleAgeMs: null });
  await nextTick();
  const toggle = document.getElementById('cockpit-orbital-tle-toggle');
  const tle = document.getElementById('cockpit-orbital-tle');
  assert.equal(toggle.getAttribute('aria-expanded'), 'false');
  assert.equal(tle.style.display, 'none', 'folded');
  toggle.click();
  await nextTick();
  assert.equal(toggle.getAttribute('aria-expanded'), 'true');
  assert.notEqual(tle.style.display, 'none');
  assert.equal(tle.textContent, `${ISS_TLE.line1}\n${ISS_TLE.line2}`);
  // Another satellite starts folded.
  f.store.publishOrbital({ ...VIEW, noradId: 48274, tle: ISS_TLE });
  await nextTick();
  assert.equal(
    document
      .getElementById('cockpit-orbital-tle-toggle')
      .getAttribute('aria-expanded'),
    'false',
  );
});

test('unknown identity fields leave their rows out', async (t) => {
  const f = fixture(t);
  f.store.publishOrbital({
    ...VIEW,
    noradId: null,
    cosparId: null,
    tle: null,
    owner: null,
    operator: null,
  });
  await nextTick();
  for (const selector of [
    '.cockpit-orbital-flag',
    '.cockpit-orbital-owner-badge',
    '.cockpit-orbital-operator',
    '.cockpit-orbital-ident',
    '#cockpit-orbital-tle',
  ])
    assert.equal(f.section().querySelector(selector) === null, true, selector);
  // An element set with no NORAD id still dates itself.
  f.store.publishOrbital({ ...VIEW, tle: ISS_TLE });
  await nextTick();
  assert.equal(
    f.text('.cockpit-orbital-ident-text'),
    'EPOCH 2026-11-04 08:12Z',
  );
});

test('SENSOR hands focus past a collapsed NADIR to a visible control', async (t) => {
  const f = fixture(t);
  const viewSwitch = document.body.appendChild(
    document.createElement('button'),
  );
  viewSwitch.id = 'map-view-switch';
  const withSensor = { ...VIEW, sensor: { zoom: 2 } };
  f.store.publishOrbital(withSensor);
  await nextTick();
  f.section()
    .querySelector('[aria-controls="cockpit-orbital-details"]')
    .click();
  await nextTick();
  f.section().querySelector('#cockpit-orbital-sensor').focus();
  f.store.publishOrbital({ ...withSensor, look: { offset: true } });
  await settle();
  assert.equal(document.activeElement, viewSwitch);
});

test('a Next button with nothing left to ride hands focus to the panel toggle', async (t) => {
  const f = fixture(t);
  const publish = (next) =>
    f.store.publishOrbital({
      ...VIEW,
      navigation: { previous: null, next, closest: [] },
    });
  publish({ id: 1, label: 'A' });
  await nextTick();
  f.section().querySelector('button[aria-label="Next"]').focus();
  publish(null);
  await settle();
  assert.equal(
    document.activeElement,
    f.section().querySelector('[aria-controls="cockpit-orbital-details"]'),
  );
});
