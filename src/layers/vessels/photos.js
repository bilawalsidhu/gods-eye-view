import {
  parseCommonsVesselPhoto,
  vesselPhotoIds,
} from '../../data/commonsVesselPhoto.js';

/** A failed lookup is asked again after this long. */
const PHOTO_RETRY_MS = 5 * 60 * 1000;
/** Lookups remembered per session, oldest dropped first. */
const PHOTO_CACHE_LIMIT = 500;

/**
 * The selected vessel's photo, looked up once per vessel (by its record id)
 * when it is selected, by its IMO number and MMSI. The answer is read with
 * `parseCommonsVesselPhoto` whatever shape the source returns, so only a
 * checked photo is ever kept. A source without `getEnrichment` has no
 * photos.
 *
 * Each vessel asked for has a status: 'pending' while its lookup runs,
 * 'found', or 'missing' when the lookup answered without a photo or failed
 * (a failure is asked again after PHOTO_RETRY_MS, and reads 'missing'
 * meanwhile). A vessel with neither a valid IMO nor a valid MMSI is never
 * looked up and reads 'missing'. A miss holds for the ids it was asked with:
 * a changed hull is asked again. A later IMO confirms a photo already
 * identified by that number, or replaces the weaker MMSI-only lookup. A new
 * MMSI or name keeps a photo only when its answer confirmed the vessel's IMO
 * (`confirmedImo`).
 */
export function createPhotos({ vesselState }) {
  const answers = new Map();

  function remember(id, answer) {
    answers.delete(id);
    answers.set(id, answer);
    if (answers.size > PHOTO_CACHE_LIMIT) discard(answers.keys().next().value);
  }

  const lookups = () =>
    typeof vesselState._source?.getEnrichment === 'function';

  function discard(id) {
    const answer = answers.get(id);
    answers.delete(id);
    answer?.controller?.abort();
  }

  function cancelVesselPhoto() {
    for (const [id, answer] of answers) {
      if (answer.status === 'pending') discard(id);
    }
  }

  function lookup(record) {
    const id = String(record?.id || '');
    const source = vesselState._source;
    const { imo, mmsi } = vesselPhotoIds(record || {});
    // Standalone AIS uses the MMSI as the record id when the feed has no id.
    const name =
      id === mmsi
        ? String(record?.name ?? '')
            .trim()
            .toLowerCase()
        : '';
    const known = answers.get(id);
    const sameRecord =
      known &&
      known.source === source &&
      known.mmsi === mmsi &&
      known.name === name;
    // Another MMSI or name keeps a photo only when its answer confirmed this IMO.
    const confirmed =
      imo && known?.status === 'found' && known.confirmedImo === imo;
    const matches =
      known &&
      known.source === source &&
      (sameRecord
        ? !imo || known.imo === imo || known.confirmedImo === imo
        : confirmed);
    return {
      id,
      source,
      mmsi,
      imo: imo || (sameRecord ? known.imo : ''),
      name,
      known: matches ? known : null,
    };
  }

  /** Ask for the record's photo unless it is known, asked or cooling down. */
  function requestVesselPhoto(record, now = Date.now()) {
    const { id, source, imo, mmsi, name, known } = lookup(record);
    if (!id) return;
    if ((!imo && !mmsi) || !lookups()) {
      discard(id);
      return;
    }
    if (known && known.status !== 'missing') return;
    if (known && (!known.failedAtMs || now - known.failedAtMs < PHOTO_RETRY_MS))
      return;
    discard(id);
    const controller = new AbortController();
    const { signal } = controller;
    const identity = { source, imo, mmsi, name };
    remember(id, { status: 'pending', ...identity, controller });
    Promise.resolve()
      .then(() => {
        signal.throwIfAborted();
        return source.getEnrichment(
          { kind: 'photo', id: mmsi, mmsi, imo, vesselId: id },
          { signal },
        );
      })
      .then(
        (answer) => {
          if (signal.aborted) return;
          const photo = parseCommonsVesselPhoto(answer);
          const { imo: confirmedImo } = vesselPhotoIds({
            imo: answer?.confirmedImo,
          });
          remember(
            id,
            photo.found
              ? { status: 'found', ...identity, photo, confirmedImo }
              : { status: 'missing', ...identity },
          );
        },
        () => {
          if (signal.aborted) return;
          remember(id, {
            status: 'missing',
            ...identity,
            failedAtMs: Date.now(),
          });
        },
      );
  }

  /** The vessel's checked photo, or null. */
  function vesselPhoto(record) {
    const { known: answer } = lookup(record);
    if (answer?.status !== 'found') return null;
    const { src, width, height, photographer, licence, link } = answer.photo;
    return { src, width, height, photographer, licence, link };
  }

  /**
   * Where the vessel's photo lookup stands: 'pending', 'found' or 'missing';
   * null when it has not been asked for, or the source looks up no photos.
   */
  function vesselPhotoStatus(record) {
    if (!record || !lookups()) return null;
    const { imo, mmsi, known } = lookup(record);
    if (!imo && !mmsi) return 'missing';
    return known?.status ?? null;
  }

  return {
    requestVesselPhoto,
    vesselPhoto,
    vesselPhotoStatus,
    cancelVesselPhoto,
  };
}
