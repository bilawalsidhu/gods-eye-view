import {
  parseCommonsVesselPhoto,
  vesselPhotoIds,
} from '../../data/commonsVesselPhoto.js';

/** A failed lookup is asked again after this long; a miss is final. */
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
 * a vessel whose IMO or MMSI changed since (its IMO arrived after a lookup by
 * MMSI alone, say) is asked again.
 */
export function createPhotos({ vesselState }) {
  /** Record id → `{status, imo, mmsi, photo?, failedAtMs?}`. */
  const answers = new Map();

  function remember(id, answer) {
    answers.delete(id);
    answers.set(id, answer);
    if (answers.size > PHOTO_CACHE_LIMIT)
      answers.delete(answers.keys().next().value);
  }

  const lookups = () =>
    typeof vesselState._source?.getEnrichment === 'function';

  /** Ask for the record's photo unless it is known, asked or cooling down. */
  function requestVesselPhoto(record, now = Date.now()) {
    const id = String(record?.id || '');
    const { imo, mmsi } = vesselPhotoIds(record || {});
    const source = vesselState._source;
    if (!id || (!imo && !mmsi) || !lookups()) return;
    const known = answers.get(id);
    if (known && known.status !== 'missing') return;
    if (
      known?.imo === imo &&
      known.mmsi === mmsi &&
      (!known.failedAtMs || now - known.failedAtMs < PHOTO_RETRY_MS)
    )
      return;
    remember(id, { status: 'pending', imo, mmsi });
    Promise.resolve()
      .then(() =>
        source.getEnrichment({
          kind: 'photo',
          id: mmsi,
          mmsi,
          imo,
          vesselId: id,
        }),
      )
      .then(
        (answer) => {
          const photo = parseCommonsVesselPhoto(answer);
          remember(
            id,
            photo.found
              ? { status: 'found', imo, mmsi, photo }
              : { status: 'missing', imo, mmsi },
          );
        },
        () =>
          remember(id, {
            status: 'missing',
            imo,
            mmsi,
            failedAtMs: Date.now(),
          }),
      );
  }

  /** The vessel's checked photo, or null. */
  function vesselPhoto(record) {
    const answer = answers.get(String(record?.id || ''));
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
    const { imo, mmsi } = vesselPhotoIds(record);
    if (!imo && !mmsi) return 'missing';
    return answers.get(String(record.id || ''))?.status ?? null;
  }

  return { requestVesselPhoto, vesselPhoto, vesselPhotoStatus };
}
