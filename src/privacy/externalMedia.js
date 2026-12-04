/**
 * Third-party embeds and the host's say over them. Some media comes in the
 * provider's own player or script, which can set the provider's cookies and
 * sees the viewer's IP address: YouTube (the LIVE player and event clips),
 * Facebook's video player, X posts, and Google's Maps JavaScript API behind
 * Google Street View. A host that must ask before any of these loads (a site
 * under the EU ePrivacy rules) gives a policy with `configureExternalMedia`.
 * Each embed then shows a notice with Load and Always allow in its place
 * until its provider is allowed, and loads nothing from the provider before.
 * Without a policy every provider is allowed, as before.
 *
 * Load allows the provider for the rest of the page; Always allow asks the
 * host to remember it, and from then on the host's answer decides (Load for
 * the page only if the host could not remember it). The host has the last
 * word: when it reports a change, a provider it refuses loses its Load too,
 * so a withdrawal holds from then on. Embeds follow `onExternalMediaChange`:
 * one that waits loads as soon as its provider is allowed, and one that
 * plays gives way to its notice once its provider is refused.
 */

/** The providers an embed names, and the name each notice shows. */
export const EXTERNAL_MEDIA_PROVIDERS = Object.freeze({
  youtube: 'YouTube',
  facebook: 'Facebook',
  x: 'X',
  google: 'Google',
});

/**
 * @typedef {object} ExternalMediaPolicy
 * @property {(provider: string) => boolean} allowed Whether `provider` may
 *   load now without asking.
 * @property {(provider: string) => (void|Promise<void>)} [allowAlways]
 *   Remember that `provider` may always load (the viewer pressed Always allow).
 * @property {(listener: () => void) => (() => void)} [subscribe] Calls
 *   `listener` when what `allowed` answers may have changed; returns the
 *   unsubscribe.
 */

/** @type {ExternalMediaPolicy|null} */
let policy = null;
let stopPolicy = null;
/** Providers the viewer loaded on this page. */
const loaded = new Set();
const listeners = new Set();

function notify() {
  for (const listener of [...listeners]) {
    try {
      listener();
    } catch {
      // One embed's listener never stops the others.
    }
  }
}

function hostAllows(provider) {
  try {
    return policy.allowed(provider) === true;
  } catch {
    return false;
  }
}

// The host's choice changed (its settings, or a withdrawal): what it refuses
// now is refused on this page too, Load or not.
function hostChanged(from) {
  if (policy !== from) return;
  for (const provider of [...loaded])
    if (!hostAllows(provider)) loaded.delete(provider);
  notify();
}

/**
 * Give the host's policy. Embeds that wait load as soon as it allows them.
 * @param {ExternalMediaPolicy} next
 * @returns {() => void} Removes the policy (every provider allowed again).
 */
export function configureExternalMedia(next) {
  if (typeof next?.allowed !== 'function')
    throw new TypeError('An external media policy needs allowed(provider)');
  stopPolicy?.();
  policy = next;
  stopPolicy = next.subscribe?.(() => hostChanged(next)) ?? null;
  notify();
  return () => {
    if (policy !== next) return;
    stopPolicy?.();
    stopPolicy = null;
    policy = null;
    loaded.clear();
    notify();
  };
}

/**
 * Whether `provider`'s player or script may load now.
 * @param {string} provider A key of `EXTERNAL_MEDIA_PROVIDERS`.
 * @returns {boolean}
 */
export function externalMediaAllowed(provider) {
  if (!policy || loaded.has(provider)) return true;
  return hostAllows(provider);
}

/**
 * The viewer pressed Load (`always`: Always allow) on a notice: `provider`
 * loads from now on this page, until the host refuses it. With `always` the
 * host remembers it and its answer decides; if it could not, the page still
 * loads it.
 * @param {string} provider
 * @param {{always?: boolean}} [options]
 * @returns {Promise<void>} Settles once the embeds were told.
 */
export async function allowExternalMedia(provider, { always = false } = {}) {
  if (!Object.hasOwn(EXTERNAL_MEDIA_PROVIDERS, provider))
    throw new TypeError(`Unknown external media provider: ${provider}`);
  if (always && policy?.allowAlways) {
    try {
      await policy.allowAlways(provider);
    } catch {
      // The host could not remember it: this page still loads it.
    }
  }
  // Remembered by the host, a later withdrawal there must hold: no Load.
  if (policy && !hostAllows(provider)) loaded.add(provider);
  notify();
}

/**
 * Calls `listener()` when a provider may have been allowed or refused.
 * @param {() => void} listener
 * @returns {() => void} The unsubscribe.
 */
export function onExternalMediaChange(listener) {
  listeners.add(listener);
  return () => listeners.delete(listener);
}

/** The name a notice shows for `provider`. */
export function externalMediaProviderName(provider) {
  return EXTERNAL_MEDIA_PROVIDERS[provider] ?? String(provider ?? '');
}
