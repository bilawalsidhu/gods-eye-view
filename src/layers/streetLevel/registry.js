import { encodeIdSwitches } from '../../data/idSwitches.js';

const IMAGERY_FILTERS = Object.freeze(['pano', 'since']);

export function filtersOf(provider) {
  return provider?.filters ?? IMAGERY_FILTERS;
}

/**
 * The contract an imagery provider registers with the Street Level layer.
 *
 * @typedef {object} StreetLevelProvider
 * @property {string} id            Stable id, e.g. 'mapillary'; also the share-link option key.
 * @property {string} name          Human name for captions, e.g. 'Mapillary'.
 * @property {string} label         Chip text and link label, e.g. 'MAPILLARY'.
 * @property {string|null} requiresKeyId  Key-setup id the provider needs, or null when keyless.
 * @property {string} pickPrefix    Every primitive id the provider creates starts with it.
 * @property {{coverage: string}} colors   The source's one colour, from policy.js PROVIDER_COLORS.
 * @property {{html: string}} credit   On-globe attribution while the provider is active.
 * @property {boolean} [groundClick]   No coverage: a ground click at street zoom opens its nearest image.
 * @property {boolean} [openOnGroundClick]   Coverage, and a ground click at street zoom opens its nearest image too; nothing else that `groundClick` changes.
 * @property {string} [requiresMapStack]   Usable only on this map stack.
 * @property {boolean} [defaultOn]     Default true; the first that defaults on is lit.
 * @property {boolean} [billedPerImage]   Every image load costs the key's owner: a link never opens one without a click.
 * @property {() => boolean} [keyReady] False when its key is missing now; the
 *   first keyless provider is lit instead of a default that cannot draw.
 * @property {{kind: 'view-cone', color: string}} [marker]   Default: GEV's pin.
 * @property {Array<'pano'|'since'>} [filters]   Filters it honours (default both).
 * @property {{noun: string, action: string}} [coverageLabel]   How Data Layers counts its lines and says what a click does (default: sequences, "click a line for its photos").
 * @property {'capture'|'upload'} [sinceBasis]   What SINCE compares (default 'capture'); 'upload' notes "(by upload date)" beside the SINCE value while the provider is lit.
 * @property {(context: ProviderContext) => ProviderInstance} create
 *
 * @typedef {object} ProviderContext   Handed to `create()` once by the core.
 * @property {object} services         Scene services: picking, input, render.
 * @property {() => {pano: string, sinceMs: number|null}} getFilter   Filter resolved against now; read it on every use so "since N days" keeps up.
 * @property {() => boolean} isActive  Layer enabled and this provider switched on.
 * @property {() => void} notify       Ask the core to publish a new UI snapshot.
 * @property {{openImage: (imageId: string, options?: {frame?: boolean}) => Promise<boolean>, openNearest: (point: {lon: number, lat: number}, sequenceId?: string) => Promise<boolean>, cancelNearest: () => void, reportError: (message: string|null, imageId?: string) => void, closeViewer: () => void}} actions
 *   `openNearest` opens this provider's image nearest a point the user picked
 *   (needs `nearestImage`); `cancelNearest` withdraws an overtaken pick.
 *   An image id on `reportError` limits the error to that displayed image.
 *   `closeViewer` closes this provider's image and destroys its viewer.
 *
 * @typedef {object} ProviderInstance
 * @property {(options?: {signal?: AbortSignal}) => Promise<{configured: boolean}>} status   Whether a usable key is set; the core gives up on a hung answer through `signal`.
 * @property {(viewer: object) => void} init         Create collections, hidden.
 * @property {(viewer: object) => void} activate     Start drawing coverage for the camera.
 * @property {() => void} deactivate                 Detach, clear coverage and selection, hide.
 * @property {(viewer: object) => void} destroy
 * @property {(filter: {pano: string, sinceMs: number|null}) => void} setFilter   The filter changed: redraw (reading `getFilter()`).
 * @property {() => {count: number, loading: boolean, hint: string, error: string|null, keyRequired: boolean, keyRejected?: boolean, consentRequired?: boolean, tooHigh?: boolean, drawnVersion?: number, loadedAt?: number|null}} coverageStats
 * @property {(point: {lat: number, lon: number}, radiusKm: number, rect?: ?{west: number, east: number, south: number, north: number}, clip?: ?{visible: ?function, crossing?: ?function, key: string}) => Array<{sequenceId: string, lat: number, lon: number, km: number, capturedAt: number, isPano: boolean}>} [coverageNear]   One result per drawn sequence within the radius, nearest first. With rect, use the nearest point inside the viewport and any supplied screen clip.
 * @property {(pickId: string, click?: {groundPoint: () => {lon: number, lat: number}|null}) => boolean} handlePick   The id carries the provider's own prefix; `groundPoint` is where the click met the ground.
 * @property {(sequenceId: string) => Promise<void>} [selectSequence]
 * @property {() => void} [clearSequence]
 * @property {() => {selectedId: string|null, images: number, loading: boolean, error?: string|null}} [sequenceStats]
 * @property {(point: {lat: number, lon: number}, options?: {signal?: AbortSignal, radiusM?: number, sequenceId?: string}) => Promise<string|null>} [nearestImage]   For ground clicks and `openNearest`; an aborted lookup gives up (it may reject with an AbortError). `radiusM` asks for a wider search than NEAREST_RADIUS_M; a provider that cannot search wider ignores it.
 * @property {ViewerAdapter} viewer
 *
 * @typedef {object} ViewerAdapter
 * @property {(host: HTMLElement) => Promise<void>} mount     Idempotent; may lazy-load a library.
 * @property {(imageId: string) => Promise<string|void>} open Resolves once the image is on screen and a pose was emitted. Its result, when available, identifies the image confirmed by the adapter.
 * @property {(imageId: string) => boolean} [cancelOpenKeeping]
 *   Cancel an unshown replacement if this image is still drawn.
 * @property {() => void} close                               Drop the image, keep the instance warm.
 * @property {() => void} unmount                             Destroy the instance (host handed to another provider).
 * @property {() => void} resize
 * @property {(mode: 'letterbox'|'fill') => void} [setRenderMode]
 * @property {() => boolean} [supportsRenderModes]   False while the image has no frame to fit (a panorama): FIT / FILL hide.
 * @property {(listener: (pose: StreetPose|null) => void) => () => void} onPose
 *   A null pose reports that the adapter lost its displayed frame.
 * @property {(listener: (view: ?object) => void) => () => void} [subscribeView]
 *   An adapter that draws nothing itself presents its viewer here, for the
 *   layer's `subscribePhotoViewer()` (see photoViewer.js): its current
 *   presentation at once, then each new one, null while unmounted. One view
 *   draws one viewer (photoViewers.js picks it), reading two fields:
 *   `mountKey`, a number larger for each later mount (the later mount is
 *   drawn; a presentation without one counts as mounted when it began
 *   presenting), and `actions.supersede()`, called on a mount that is not
 *   drawn because a later one is (it should unmount, failing a mount still
 *   waiting to be drawn; an adapter without it is simply not drawn).
 *
 * @typedef {object} StreetPose
 * @property {string} providerId
 * @property {string} imageId
 * @property {{lon: number, lat: number}} position
 * @property {number|null} bearing
 * @property {number|null} tilt
 * @property {number|null} altitude
 * @property {boolean} isPano
 * @property {number|null} capturedAt   Epoch milliseconds.
 * @property {'added'|null} [capturedAtSource]   An upload time used when the capture time is unknown.
 * @property {'day'|'month'} [capturedAtPrecision]   How exactly the provider dates images (default 'day').
 * @property {string|null} [title]     A place name for the caption, e.g. the address.
 * @property {string|null} creator
 * @property {string|null} [via]   A hosting instance credited when the author is unknown.
 * @property {string|null} [license]   The image's licence when it is per image, e.g. 'CC BY-SA 4.0'.
 * @property {string|null} sequenceId
 * @property {string} externalUrl      Deep link to the image on the provider's site.
 */

const REQUIRED = Object.freeze([
  'id',
  'name',
  'label',
  'pickPrefix',
  'colors',
  'credit',
  'create',
]);

const ID_GRAMMAR = /^[a-z][a-z0-9-]*$/;

/**
 * Validate providers and freeze their order, which is also the chip order.
 * @param {Array<StreetLevelProvider>} providers
 * @returns {ReadonlyArray<StreetLevelProvider>}
 */
export function validateProviders(providers) {
  if (!Array.isArray(providers))
    throw new TypeError('Street Level providers must be an array');
  const ids = new Set();
  const prefixes = [];
  for (const provider of providers) {
    const label = provider?.id ?? '(unnamed)';
    for (const key of REQUIRED)
      if (provider?.[key] === undefined || provider?.[key] === null)
        throw new TypeError(`Street Level provider ${label} lacks ${key}`);
    if (typeof provider.id !== 'string' || !ID_GRAMMAR.test(provider.id))
      throw new TypeError(`Street Level provider id ${label} is not a slug`);
    if (ids.has(provider.id))
      throw new TypeError(`Duplicate Street Level provider ${provider.id}`);
    if (typeof provider.create !== 'function')
      throw new TypeError(
        `Street Level provider ${label}: create is not a function`,
      );
    if (typeof provider.pickPrefix !== 'string' || !provider.pickPrefix)
      throw new TypeError(`Street Level provider ${label} needs a pick prefix`);
    for (const other of prefixes)
      if (
        other.startsWith(provider.pickPrefix) ||
        provider.pickPrefix.startsWith(other)
      )
        throw new TypeError(
          `Street Level provider ${label}: pick prefix ${provider.pickPrefix} overlaps ${other}`,
        );
    if (!provider.credit?.html)
      throw new TypeError(`Street Level provider ${label} needs a credit`);
    if (
      typeof provider.colors?.coverage !== 'string' ||
      !provider.colors.coverage
    )
      throw new TypeError(
        `Street Level provider ${label} needs a coverage colour`,
      );
    if (
      provider.marker !== undefined &&
      !(
        provider.marker?.kind === 'view-cone' &&
        typeof provider.marker.color === 'string'
      )
    )
      throw new TypeError(
        `Street Level provider ${label}: marker must be {kind: 'view-cone', color}`,
      );
    if (
      provider.filters !== undefined &&
      !(
        Array.isArray(provider.filters) &&
        provider.filters.every((key) => IMAGERY_FILTERS.includes(key))
      )
    )
      throw new TypeError(
        `Street Level provider ${label}: filters must list ${IMAGERY_FILTERS.join(' or ')}`,
      );
    if (
      provider.sinceBasis !== undefined &&
      provider.sinceBasis !== 'capture' &&
      provider.sinceBasis !== 'upload'
    )
      throw new TypeError(
        `Street Level provider ${label}: sinceBasis must be 'capture' or 'upload'`,
      );
    ids.add(provider.id);
    prefixes.push(provider.pickPrefix);
  }
  // Validate the complete bounded share field once, before any instance exists.
  try {
    encodeIdSwitches(
      providers
        .filter(({ id }) => id !== 'mapillary')
        .map(({ id }) => [id, true]),
    );
  } catch (error) {
    if (!(error instanceof RangeError)) throw error;
    throw new RangeError(
      'Street Level provider IDs cannot fit in the 256-character share-link field; use shorter IDs or fewer providers',
    );
  }
  return Object.freeze([...providers]);
}

/**
 * The key id every provider shares, or null if any is keyless or they differ
 * (then each chip reports its own need).
 * @param {ReadonlyArray<StreetLevelProvider>} providers
 * @returns {string|null}
 */
export function requiresKeyIdFor(providers) {
  const keys = new Set(providers.map((p) => p.requiresKeyId || null));
  if (keys.size !== 1) return null;
  return [...keys][0];
}
