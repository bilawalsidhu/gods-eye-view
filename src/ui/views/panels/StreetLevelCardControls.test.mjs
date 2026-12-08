import '../../../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import { useStreetLevelStore } from '../../stores/streetLevel.js';
import { useStreetLevelPhotoStore } from '../../stores/streetLevelPhoto.js';
import { useEntityCardStore } from '../../stores/entityCard.js';
import StreetLevelCardControls from './StreetLevelCardControls.vue';

function mount(t, photoId, providerId = 'mapillary') {
  const pinia = createPinia();
  const app = createApp(StreetLevelCardControls, { providerId, photoId }).use(pinia);
  const street = useStreetLevelStore(pinia);
  const fake = {
    playingNow: false,
    canPlay: () => true,
    isPlaying: () => fake.playingNow,
    togglePlayback: () => (fake.playingNow = !fake.playingNow),
    canStep: () => true,
  };
  useEntityCardStore(pinia).layerModule = () => fake;
  const publish = (id) => street.publish({ viewer: { open: Boolean(id), photo: id ? { id } : null } });
  publish('mapillary:1');
  const host = document.body.appendChild(document.createElement('div'));
  app.mount(host);
  t.after(() => { app.unmount(); host.remove(); });
  return { fake, publish, photo: useStreetLevelPhotoStore(pinia), host, buttons: [...host.querySelectorAll('[data-street-step], [data-street-play]')], play: host.querySelector('[data-street-play]') };
}

test("Mapillary's sequence buttons act only on the viewer showing the card's photo", async (t) => {
  const { publish, buttons } = mount(t, 'mapillary:2');
  assert.equal(buttons.length, 3);
  assert.ok(buttons.every((button) => button.disabled));
  publish('mapillary:2');
  await nextTick();
  assert.ok(buttons.every((button) => !button.disabled));
  publish(null);
  await nextTick();
  assert.ok(buttons.every((button) => button.disabled));
});

test("the play button follows the viewer's state on each publish", async (t) => {
  const { fake, publish, play } = mount(t, 'mapillary:1');
  play.click();
  publish('mapillary:1');
  await nextTick();
  assert.match(play.textContent, /Pause/);
  fake.playingNow = false;
  publish('mapillary:1');
  await nextTick();
  assert.match(play.textContent, /Play/);
  assert.equal(play.getAttribute('aria-pressed'), 'false');
});

test("a Mapillary card cannot step another provider's open viewer", async (t) => {
  const { photo, publish, host } = mount(t, 'mapillary:2');
  publish('kartaview:1');
  photo.publish({ providerId: 'kartaview', prevDisabled: false, nextDisabled: false });
  await nextTick();
  const buttons = host.querySelectorAll('[data-street-step], [data-street-play]');
  assert.equal(buttons.length, 3);
  assert.ok([...buttons].every((button) => button.disabled));
});

test("the app viewer steps only while it shows the card's photo", async (t) => {
  const { photo, publish, buttons } = mount(t, 'kartaview:2', 'kartaview');
  const steps = [];
  photo.publish({ providerId: 'kartaview', prevDisabled: false, nextDisabled: false, actions: { step: (delta) => steps.push(delta) } });
  publish('kartaview:1');
  await nextTick();
  assert.ok(buttons.every((button) => button.disabled));
  buttons[1].click();
  assert.deepEqual(steps, []);
  publish('kartaview:2');
  await nextTick();
  assert.ok(buttons.every((button) => !button.disabled));
  buttons[1].click();
  assert.deepEqual(steps, [1]);
});
