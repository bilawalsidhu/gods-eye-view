import {
  COMMONS_PAGE_HOST,
  httpsUrlOn,
  IMO,
} from '../../data/wikidataVesselPhoto.js';
import { MMSI, parseOpenVesselPhoto } from '../../data/openVesselPhoto.js';

/** How long to wait after a failed lookup. */
const PHOTO_RETRY_MS = 5 * 60 * 1000;
/** Lookups remembered per session, oldest dropped first. */
const PHOTO_CACHE_LIMIT = 500;

/** Limit distinct IMO lookups for a single MMSI with a changing identity. */
const PHOTO_KEYS_PER_MMSI = 3;

const fromCommons = (photo) =>
  Boolean(httpsUrlOn(COMMONS_PAGE_HOST, photo.link));

/**
 * An Open Vessel Photos match by MMSI survives a later IMO. Commons matches
 * are checked again with the IMO when it arrives.
 * The answer is read with `parseOpenVesselPhoto` whatever shape the source
 * returns, so only a checked photo is ever kept. A source without
 * `getEnrichment` has no photos.
 */
export function createPhotos({ vesselState }) {
  /** MMSI and IMO → photo, final miss (null), {failedAtMs}, or {pending}. */
  const answers = new Map();
  const mmsiOnly = (mmsi) => `${mmsi}:`;
  const lastImos = new Map();
  let active = null;

  function cancelVesselPhoto() {
    if (!active) return;
    const { key, controller } = active;
    active = null;
    answers.delete(key);
    controller.abort();
  }

  function photoKey(record, rememberImo = false) {
    const mmsi = String(record?.mmsi || '');
    const imo = String(record?.imo || '');
    const id = String(record?.id ?? '');
    const name = String(record?.name ?? '')
      .trim()
      .toLowerCase();
    // The standalone feed falls back to using the MMSI as its record ID.
    // Require a matching hull name when there is no independent ID.
    const vessel =
      id && id !== mmsi
        ? JSON.stringify([mmsi, id])
        : name && name !== mmsi
          ? JSON.stringify([mmsi, id, name])
          : null;
    if (IMO.test(imo)) {
      if (rememberImo && vessel) {
        lastImos.delete(vessel);
        lastImos.set(vessel, imo);
        if (lastImos.size > PHOTO_CACHE_LIMIT)
          lastImos.delete(lastImos.keys().next().value);
      }
      return mmsiOnly(mmsi) + imo;
    }
    return mmsiOnly(mmsi) + (lastImos.get(vessel) || '');
  }

  function remember(key, answer) {
    answers.delete(key);
    answers.set(key, answer);
    if (answers.size > PHOTO_CACHE_LIMIT)
      answers.delete(answers.keys().next().value);
  }

  /** Ask for the record's photo unless it is known, asked or cooling down. */
  function requestVesselPhoto(record, now = Date.now()) {
    const mmsi = String(record?.mmsi || '');
    const source = vesselState._source;
    if (!MMSI.test(mmsi) || typeof source?.getEnrichment !== 'function') return;
    const key = photoKey(record, true);
    const imo = key.slice(mmsi.length + 1);
    if (active?.mmsi === mmsi) active.latestRecord = record;
    const known = answers.get(key);
    if (known !== undefined) {
      if (known?.pending || known === null || known.found) return;
      if (now - known.failedAtMs < PHOTO_RETRY_MS) return;
    } else {
      const prefix = mmsiOnly(mmsi);
      const byMmsi = answers.get(prefix);
      if (byMmsi?.found && !fromCommons(byMmsi)) return;
      const siblings = [...answers].filter(([key]) => key.startsWith(prefix));
      if (
        siblings.length >= PHOTO_KEYS_PER_MMSI ||
        siblings.some(([, answer]) => answer?.pending)
      )
        return;
    }
    cancelVesselPhoto();
    const controller = new AbortController();
    const request = { key, mmsi, controller, latestRecord: record };
    active = request;
    remember(key, { pending: true });
    Promise.resolve()
      .then(() => {
        controller.signal.throwIfAborted();
        return source.getEnrichment(
          {
            kind: 'photo',
            id: mmsi,
            // The IMO number finds a ship on Wikidata when its MMSI does not.
            imo,
          },
          { signal: controller.signal },
        );
      })
      .then(
        (answer) => {
          if (controller.signal.aborted) return;
          const photo = parseOpenVesselPhoto(answer);
          remember(key, photo.found ? photo : null);
          const fallbackKey = mmsiOnly(mmsi);
          if (key !== fallbackKey) {
            const fallback = answers.get(fallbackKey);
            // The verified key serves this hull even when its next snapshot omits the IMO.
            // A different hull using this MMSI must not inherit the provisional match.
            if (fallback?.found && fromCommons(fallback))
              remember(fallbackKey, null);
          }
        },
        () => {
          if (!controller.signal.aborted)
            remember(key, { failedAtMs: Date.now() });
        },
      )
      .finally(() => {
        if (active !== request) return;
        active = null;
        // A stronger identity can arrive in the last snapshot of a paused feed.
        if (photoKey(request.latestRecord) !== key)
          requestVesselPhoto(request.latestRecord);
      });
  }

  /** The vessel's checked photo, or null. */
  function vesselPhoto(record) {
    const key = photoKey(record);
    let answer = answers.get(key);
    if (answer === undefined) {
      answer = answers.get(mmsiOnly(String(record?.mmsi || '')));
      // A Commons match by MMSI alone may be another hull than this IMO.
      if (!key.endsWith(':') && answer?.found && fromCommons(answer))
        return null;
    }
    if (!answer?.found) return null;
    const { src, width, height, photographer, licence, link } = answer;
    return { src, width, height, photographer, licence, link };
  }

  return { requestVesselPhoto, vesselPhoto, cancelVesselPhoto };
}
