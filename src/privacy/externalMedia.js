/**
 * A host's say over third-party players and scripts (YouTube, Facebook, X,
 * Google's Maps JavaScript API); the contract is in
 * docs/APPLICATION.md#third-party-media. No policy: everything is allowed.
 * Load allows a provider for this page; Always allow hands it to the host,
 * whose `allowed` then decides. When the host reports a change, a provider it
 * refuses loses its page Load too.
 */

/** The providers an embed names, and the name each notice shows. */
const EXTERNAL_MEDIA_PROVIDERS = Object.freeze({
  youtube: 'YouTube',
  facebook: 'Facebook',
  x: 'X',
  google: 'Google',
});

/**
 * @typedef {object} ExternalMediaPolicy
 * @property {(provider: string) => boolean} allowed `true` when `provider`
 *   may load now without asking; any other value, or a throw, refuses.
 * @property {(provider: string) => (void|Promise<void>)} [allowAlways]
 *   Remember that `provider` may always load (the viewer pressed Always allow).
 *   Without it, notices offer Load alone.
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
/** Always allow calls in flight: what the host reports meanwhile waits. */
let asking = 0;
/** Host changes heard while an Always allow was in flight. */
let heldChanges = 0;

function notify() {
  for (const listener of [...listeners]) {
    // One embed's listener never stops the others.
    try {
      listener();
    } catch (error) {
      console.warn('[externalMedia] listener failed', error);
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

function dropRefused() {
  for (const provider of [...loaded])
    if (!hostAllows(provider)) loaded.delete(provider);
}

// The host's choice changed (its settings, or a withdrawal): what it refuses
// now is refused on this page too, Load or not.
function hostChanged(from) {
  if (policy !== from) return;
  // A change the host reports while it remembers an Always allow waits for
  // that call to settle (allowExternalMedia): it may be the answer.
  if (asking) heldChanges += 1;
  else dropRefused();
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
  // Subscribed first: if that throws, the policy in place stays.
  const stop = next.subscribe?.(() => hostChanged(next));
  stopPolicy?.();
  stopPolicy = typeof stop === 'function' ? stop : null;
  policy = next;
  // A new policy starts afresh: the old one's page Loads go with it.
  loaded.clear();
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
 * @param {string} provider youtube, facebook, x or google.
 * @returns {boolean}
 */
export function externalMediaAllowed(provider) {
  if (!policy || loaded.has(provider)) return true;
  return hostAllows(provider);
}

/**
 * Whether the host remembers an Always allow (its policy has
 * `allowAlways`); without it a notice offers Load alone.
 * @returns {boolean}
 */
export function externalMediaRemembers() {
  return typeof policy?.allowAlways === 'function';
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
  let withdrawn = false;
  if (always && policy?.allowAlways) {
    const held = heldChanges;
    asking += 1;
    try {
      await policy.allowAlways(provider);
    } catch {
      // The host could not remember it: this page still loads it.
    } finally {
      asking -= 1;
    }
    // The host spoke meanwhile and still refuses this provider: that was a
    // withdrawal, not the answer, and it holds.
    withdrawn =
      Boolean(policy) && heldChanges !== held && !hostAllows(provider);
  }
  // A page Load only while the host refuses: once the host allows it, a
  // later withdrawal there must hold.
  if (withdrawn) dropRefused();
  else if (policy && !hostAllows(provider)) loaded.add(provider);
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

/**
 * The name a notice shows for `provider`.
 * @param {string} provider youtube, facebook, x or google.
 * @returns {string|undefined}
 */
export function externalMediaProviderName(provider) {
  return EXTERNAL_MEDIA_PROVIDERS[provider];
}
