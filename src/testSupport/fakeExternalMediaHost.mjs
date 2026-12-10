/**
 * A host that asks before third-party media loads, for
 * `configureExternalMedia`: `allowed` answers from the providers it allows,
 * `allowAlways` remembers one and allows it, and `change(provider, on)`
 * allows or refuses one and calls the listeners, as the host's settings do.
 * @param {{allowed?: string[]}} [options] The providers allowed at first.
 */
export function fakeExternalMediaHost({ allowed = [] } = {}) {
  const granted = new Set(allowed);
  const listeners = new Set();
  const remembered = [];
  return {
    remembered,
    policy: {
      allowed: (provider) => granted.has(provider),
      allowAlways: (provider) => {
        remembered.push(provider);
        granted.add(provider);
      },
      subscribe: (listener) => {
        listeners.add(listener);
        return () => listeners.delete(listener);
      },
    },
    change(provider, on) {
      if (on) granted.add(provider);
      else granted.delete(provider);
      for (const listener of [...listeners]) listener();
    },
    listening: () => listeners.size,
  };
}
