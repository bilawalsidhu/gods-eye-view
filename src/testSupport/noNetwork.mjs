/**
 * Unit tests have no network: a connection to anywhere but this machine
 * fails at once, as offline, and says which address the test reached for.
 * A test answers its fetches itself (a stub, or a fixture), so what it sees
 * never depends on a service being up, and it never waits on one that is
 * slow. `npm test` loads this into every test process
 * (scripts/run-unit-tests.mjs).
 */
import net from 'node:net';

const LOCAL = /^(localhost|127\.\d+\.\d+\.\d+|::1|\[::1\])$/i;

/** Whether a host is this machine. */
export const isLocalHost = (host) =>
  host == null || host === '' || LOCAL.test(String(host));

const connect = net.Socket.prototype.connect;
net.Socket.prototype.connect = function connectLocally(...args) {
  const options =
    typeof args[0] === 'object' && args[0] !== null
      ? args[0]
      : { port: args[0], host: args[1] };
  if (options.path || isLocalHost(options.host))
    return connect.apply(this, args);
  const error = Object.assign(
    new Error(`unit tests have no network: ${options.host}:${options.port}`),
    { code: 'ECONNREFUSED' },
  );
  process.nextTick(() => this.destroy(error));
  return this;
};
