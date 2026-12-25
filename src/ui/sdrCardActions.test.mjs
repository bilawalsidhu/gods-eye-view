// src/ui/sdrCardActions.test.mjs — the Local SDR card's controls call
// LocalSdrControls through the radio store, and its gain options read in the
// page language with numeric values.
import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { createApp, nextTick } from 'vue';
import { createPinia } from 'pinia';
import {
  localSdrCardView,
  localSdrGainOptionLabel,
} from './localSdrPresentation.js';
import { useRadioStore } from './stores/radio.js';
import SdrCard from './views/panels/SdrCard.vue';

function mount(t) {
  document.body.replaceChildren();
  const pinia = createPinia();
  const store = useRadioStore(pinia);
  const calls = [];
  store.connect(
    new Proxy(
      {},
      {
        get:
          (_, name) =>
          (...args) =>
            calls.push([name, ...args]),
      },
    ),
  );
  const app = createApp(SdrCard).use(pinia);
  app.mount(document.body.appendChild(document.createElement('div')));
  t.after(() => app.unmount());
  return calls;
}
const $ = (id) => document.getElementById(id);
const fire = (el, type, init) =>
  el.dispatchEvent(
    type === 'keydown'
      ? new KeyboardEvent(type, { bubbles: true, cancelable: true, ...init })
      : new Event(type, { bubbles: true }),
  );

test('the card’s buttons, gain, tuning and volume call LocalSdrControls', (t) => {
  const calls = mount(t);
  for (const id of [
    'sdr-connect-btn',
    'sdr-locate-btn',
    'sdr-change-device-btn',
    'sdr-mode-fm-btn',
    'sdr-mode-atc-btn',
    'sdr-mode-adsb-btn',
  ])
    $(id).click();
  $('sdr-gain-select').value = '20.7';
  fire($('sdr-gain-select'), 'change');
  $('sdr-frequency-input').value = '101.1';
  $('sdr-tune-btn').click();
  $('sdr-frequency-input').value = '95.3';
  const enter = fire($('sdr-frequency-input'), 'keydown', { key: 'Enter' });
  fire($('sdr-frequency-input'), 'keydown', { key: 'a' });
  $('sdr-volume').value = '40';
  fire($('sdr-volume'), 'input');
  assert.equal(enter, false, 'Enter is taken by the tune');
  assert.deepEqual(calls, [
    ['toggleSdrConnection'],
    ['locateSdr'],
    ['changeSdrDevice'],
    ['setSdrMode', 'fm'],
    ['setSdrMode', 'atc'],
    ['setSdrMode', 'adsb'],
    ['setSdrGain', '20.7'],
    ['tuneSdr', '101.1'],
    ['tuneSdr', '95.3'],
    ['setSdrVolume', 40],
  ]);
});

test('ATC accepts comma-decimal input and hides FM seek controls', async (t) => {
  const calls = mount(t);
  const store = useRadioStore();
  store.publishSdr({ atcActive: true, frequency: '118.005', stats: {} });
  await nextTick();
  assert.equal($('sdr-mode-atc-btn').getAttribute('aria-pressed'), 'true');
  assert.equal($('sdr-seek-back-btn'), null);
  assert.equal($('sdr-frequency-input').value, '118.005');
  $('sdr-frequency-input').value = '118,010';
  fire($('sdr-frequency-input'), 'keydown', { key: 'Enter' });
  assert.deepEqual(calls, [['tuneSdr', '118,010']]);

  store.publishSdr({ ...store.sdr, invalidAtcChannel: true });
  await nextTick();
  assert.equal($('sdr-frequency-input').getAttribute('aria-invalid'), 'true');
  assert.match($('sdr-atc-channel-error').textContent, /118\.005/);
});

test('mode buttons cannot dispatch a switch while connecting or tuning', async (t) => {
  const calls = mount(t);
  const store = useRadioStore();
  for (const status of ['connecting', 'tuning', 'streaming']) {
    store.publishSdr(
      localSdrCardView({
        status,
        webUsbSupported: true,
        mode: 'fm',
        gain: 'auto',
        frequencyHz: 98_500_000,
        volume: 0.8,
        connected: status !== 'connecting',
      }),
    );
    await nextTick();
    for (const mode of ['fm', 'atc', 'adsb']) {
      const button = $(`sdr-mode-${mode}-btn`);
      assert.equal(button.disabled, status !== 'streaming');
      if (button.disabled) button.click();
    }
  }
  assert.deepEqual(calls, []);
});

test('the seek buttons step down and up', (t) => {
  const calls = mount(t);
  for (const id of ['sdr-seek-back-btn', 'sdr-seek-forward-btn']) {
    $(id).disabled = false;
    $(id).click();
  }
  assert.deepEqual(calls, [
    ['seekSdr', -1],
    ['seekSdr', 1],
  ]);
});

test('gain options keep numeric values and read as decibels', (t) => {
  mount(t);
  const options = [...$('sdr-gain-select').options];
  assert.equal(options.length, 30);
  assert.equal(options[0].value, 'auto');
  assert.equal(options[2].value, '0.9');
  assert.equal(options[2].textContent, localSdrGainOptionLabel('0.9'));
  assert.match(options[2].textContent, /^0\.9\sdB$/u);
  assert.equal(options[2].getAttribute('translate'), 'no');
  assert.equal(options.at(-1).value, '49.6');
});

test('selecting HackRF exposes its three gain stages', async (t) => {
  const calls = mount(t);
  const store = useRadioStore();
  store.publishSdr({ receiverKind: 'rtl', receiverDisabled: false, stats: {} });
  await nextTick();
  const receiver = $('sdr-receiver-select');
  receiver.value = 'hackrf';
  fire(receiver, 'change');
  assert.deepEqual(calls, [['selectSdrReceiver', 'hackrf']]);
  store.publishSdr({
    ...store.sdr,
    receiverKind: 'hackrf',
    receiverDisabled: true,
    hackrfGain: { lna: 16, vga: 16, amp: false },
  });
  await nextTick();
  assert.equal(receiver.value, 'hackrf');
  assert.equal(receiver.disabled, true);
  assert.equal($('sdr-gain-select'), null);
  assert.deepEqual(
    Array.from($('sdr-hackrf-lna').options, (option) => Number(option.value)),
    [0, 8, 16, 24, 32, 40],
  );
  assert.deepEqual(
    Array.from($('sdr-hackrf-vga').options, (option) => Number(option.value)),
    Array.from({ length: 32 }, (_, step) => step * 2),
  );
  for (const [stage, value] of [
    ['lna', '24'],
    ['vga', '30'],
    ['amp', 'on'],
    ['amp', 'off'],
  ]) {
    const control = $('sdr-hackrf-' + stage);
    control.value = value;
    fire(control, 'change');
  }
  assert.deepEqual(calls.slice(1), [
    ['setHackrfGain', 'lna', '24'],
    ['setHackrfGain', 'vga', '30'],
    ['setHackrfGain', 'amp', true],
    ['setHackrfGain', 'amp', false],
  ]);
});
