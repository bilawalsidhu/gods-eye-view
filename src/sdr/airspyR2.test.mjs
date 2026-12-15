import assert from 'node:assert/strict';
import test from 'node:test';
import { AIRSPY_R2_USB_FILTERS, openAirspyR2 } from './airspyR2.js';

const config = {
  sampleRate: 2_500_000,
  frequencyHz: 1090_000_000,
  gain: { mode: 'linearity', step: 10 },
};

function words(...values) {
  const data = new DataView(new ArrayBuffer(values.length * 4));
  values.forEach((value, i) => data.setUint32(4 * i, value, true));
  return data;
}

function usbFixture(rates = [10_000_000, 2_500_000]) {
  const calls = [];
  const device = {
    ...AIRSPY_R2_USB_FILTERS[0],
    opened: false,
    async open() {
      calls.push('open');
      this.opened = true;
    },
    async selectConfiguration(configurationValue) {
      calls.push(['configuration', configurationValue]);
      this.configuration = { configurationValue };
    },
    async claimInterface(index) {
      calls.push(['claim', index]);
    },
    async close() {
      calls.push('close');
      this.opened = false;
    },
    async clearHalt(direction, endpoint) {
      calls.push(['clear', direction, endpoint]);
    },
    async controlTransferOut(setup, data) {
      const { request, value, index } = setup;
      assert.equal(setup.requestType, 'vendor');
      assert.equal(setup.recipient, 'device');
      calls.push([
        'out',
        request,
        value,
        index,
        ...(data ? [data.getUint32(0, true)] : []),
      ]);
      return { status: 'ok', bytesWritten: data?.byteLength ?? 0 };
    },
    async controlTransferIn(setup, size) {
      const { request, value, index } = setup;
      assert.equal(setup.requestType, 'vendor');
      assert.equal(setup.recipient, 'device');
      assert.equal(value, 0);
      calls.push(['in', request, index, size]);
      const data =
        request === 25
          ? index === 0
            ? words(rates.length)
            : words(...rates)
          : new DataView(
              Uint8Array.of(Number(request === 12 || request === 26)).buffer,
            );
      return { status: 'ok', data };
    },
    async transferIn(endpoint, length) {
      calls.push(['read', endpoint, length]);
      const data = new DataView(new ArrayBuffer(length + 4), 2, length);
      data.setUint16(0, 0xabc, true);
      return { status: 'ok', data };
    },
  };
  return { calls, device };
}

test('Airspy configures advertised rates by index and reads unpacked real ADC samples', async () => {
  assert.deepEqual(AIRSPY_R2_USB_FILTERS, [
    { vendorId: 0x1d50, productId: 0x60a1 },
  ]);
  const { calls, device } = usbFixture();
  const rx = await openAirspyR2(device);
  assert.deepEqual(rx.sampleRates, [10_000_000, 2_500_000]);
  assert.ok(Object.isFrozen(rx.sampleRates));
  await assert.rejects(rx.readRawBlock(), /not receiving/);
  await assert.rejects(
    rx.configure({ ...config, sampleRate: 2_000_000 }),
    /unsupported/i,
  );
  await rx.configure(config);
  const data = await rx.readRawBlock();
  assert.equal(data.byteOffset, 2);
  assert.equal(data.getUint16(0, true), 0xabc);
  await Promise.all([rx.close(), rx.close()]);
  assert.deepEqual(calls, [
    'open',
    ['configuration', 1],
    ['claim', 0],
    ['in', 25, 0, 4],
    ['in', 25, 2, 8],
    ['out', 1, 0, 0],
    ['out', 21, 0, 45],
    ['in', 26, 0, 1],
    ['clear', 'in', 1],
    ['in', 12, 1, 1],
    ['out', 13, 0, 0, 1090_000_000],
    ['in', 18, 0, 1],
    ['in', 17, 0, 1],
    ['in', 16, 10, 1],
    ['in', 15, 1, 1],
    ['in', 14, 6, 1],
    ['out', 1, 1, 0],
    ['read', 1, 262_144],
    ['out', 1, 0, 0],
    'close',
  ]);
});

test('Airspy restarts RX on retune and applies Free-mode gain live', async (t) => {
  const { calls, device } = usbFixture([2_500_000, 10_000_000]);
  const rx = await openAirspyR2(device);
  t.after(() => rx.close());
  await rx.configure(config);
  assert.ok(
    calls.some(
      ([type, request, index]) =>
        type === 'in' && request === 12 && index === 0,
    ),
  );
  calls.length = 0;
  await rx.setCenterFrequency(99_500_000);
  await rx.setRxGain({
    mode: 'free',
    lna: 14,
    mixer: 0,
    vga: 15,
    lnaAgc: true,
    mixerAgc: false,
  });
  assert.deepEqual(calls, [
    ['out', 1, 0, 0],
    ['clear', 'in', 1],
    ['out', 13, 0, 0, 99_500_000],
    ['out', 1, 1, 0],
    ['in', 18, 0, 1],
    ['in', 17, 1, 1],
    ['in', 16, 15, 1],
    ['in', 15, 0, 1],
    ['in', 14, 14, 1],
  ]);
});

test('Airspy rejects a Mini rate profile and malformed firmware replies, then closes USB', async () => {
  for (const [rates, error] of [
    [[6_000_000, 3_000_000], /does not advertise the R2 sample rate/],
    [[10_000_000, 0], /invalid sample rate table/],
    [[10_000_000, 10_000_000], /invalid sample rate table/],
    [Array(65).fill(10_000_000), /invalid sample rate count/],
  ]) {
    const { calls, device } = usbFixture(rates);
    await assert.rejects(openAirspyR2(device), error);
    assert.equal(calls.at(-1), 'close');
    assert.equal(
      calls.some(([type]) => type === 'out'),
      false,
    );
  }
});

test('Airspy releases WebUSB when the firmware stalls during setup', async () => {
  const { calls, device } = usbFixture();
  device.controlTransferIn = () => new Promise(() => {});
  await assert.rejects(openAirspyR2(device, { timeoutMs: 20 }), {
    name: 'TimeoutError',
    message: 'Airspy R2 USB request 25 stalled',
  });
  assert.equal(calls.at(-1), 'close');
});

test('Airspy leaves unrelated and already open devices alone', async () => {
  const { calls, device } = usbFixture();
  await assert.rejects(
    openAirspyR2({ ...device, productId: 0x6089 }),
    /Airspy One family/,
  );
  await assert.rejects(
    openAirspyR2({ ...device, opened: true }),
    /already open/,
  );
  assert.deepEqual(calls, []);
});

test('Airspy stops applying gain after a rejected tuner register write', async (t) => {
  const { calls, device } = usbFixture();
  const rx = await openAirspyR2(device);
  t.after(() => rx.close());
  const transfer = device.controlTransferIn.bind(device);
  device.controlTransferIn = async (setup, length) => {
    const result = await transfer(setup, length);
    if (setup.request === 16) result.data.setUint8(0, 0xff);
    return result;
  };
  await assert.rejects(rx.configure(config), /rejected USB request 16/);
  assert.deepEqual(calls.at(-1), ['in', 16, 10, 1]);
});

test('Airspy rejects short raw sample blocks and attempts RX off after a failed start', async () => {
  const { calls, device } = usbFixture();
  const rx = await openAirspyR2(device);
  await rx.configure(config);
  device.transferIn = async () => ({ status: 'ok', data: words(0) });
  await assert.rejects(rx.readRawBlock(), /raw sample transfer failed/);
  const transfer = device.controlTransferOut.bind(device);
  device.controlTransferOut = async (setup, data) => {
    const result = await transfer(setup, data);
    return setup.request === 1 && setup.value === 1
      ? { status: 'stall' }
      : result;
  };
  await assert.rejects(rx.configure(config), /USB request 1 failed/);
  await rx.close();
  assert.deepEqual(calls.slice(-2), [['out', 1, 0, 0], 'close']);
});

test('a fenced Airspy close leaves the same USB device open for its next session', async () => {
  const { calls, device } = usbFixture();
  const rx = await openAirspyR2(device);
  await rx.configure(config);
  const stopStarted = Promise.withResolvers();
  const finishStop = Promise.withResolvers();
  const transfer = device.controlTransferOut.bind(device);
  device.controlTransferOut = (setup, data) => {
    device.controlTransferOut = transfer;
    assert.equal(setup.request, 1);
    assert.equal(setup.value, 0);
    stopStarted.resolve();
    return finishStop.promise;
  };

  const closing = rx.close();
  await stopStarted.promise;
  rx.fenceUsb();
  await device.close();
  const reopened = await openAirspyR2(device);
  finishStop.resolve({ status: 'ok', bytesWritten: 0 });
  await closing;
  assert.equal(device.opened, true);
  assert.equal(calls.filter((call) => call === 'close').length, 1);
  await reopened.close();
});
