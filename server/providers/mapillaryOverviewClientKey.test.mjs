import assert from 'node:assert/strict';
import test from 'node:test';
import { handleOverview } from './mapillary.js';
import { clientNetworkKey } from './common/rate-limit.js';

const fakeRes = () => ({ setHeader() {}, end() {}, statusCode: 0 });

test('overview limiter keys peers like clientNetworkKey (/64 grouping, mapped IPv4)', async () => {
  for (const address of [
    '2001:db8:1:2::a',
    '2001:db8:1:2::b',
    '2001:db8:1:3::a',
    '::ffff:192.0.2.1',
    '192.0.2.1',
  ]) {
    let seen;
    await handleOverview(
      { method: 'GET', socket: { remoteAddress: address } },
      fakeRes(),
      async () => ({}),
      (key) => {
        seen = key;
        return false;
      },
    );
    assert.equal(
      seen,
      clientNetworkKey({ socket: { remoteAddress: address } }),
      address,
    );
  }
});
