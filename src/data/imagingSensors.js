/**
 * @file The bundled imaging-sensor pack: swath and resolution for the main
 * Earth-observation platforms, matched to satellites by NORAD number or name.
 *
 * Data: `local_data/imaging_sensors/imaging_sensors.json`; sources, licences
 * and curation in that folder's README. Loaded once, on demand, by the
 * satellites layer; a failed load is retried after a cooldown rather than
 * remembered for the session.
 *
 * @module data/imagingSensors
 */

import { indexImagingSensors } from '../layers/satellites/sensors.js';
import { loadBundledJson } from './bundledJson.js';
import { createRetryableLoader } from './retryableLoad.js';

/**
 * The pack, loaded and indexed once. Its URL is built inside the loader, not
 * when the module is imported, so a runtime without `import.meta.url` can
 * import the tools that use this module; there the load fails and is caught.
 */
export const loadImagingSensors = createRetryableLoader(async () =>
  indexImagingSensors(
    await loadBundledJson(
      new URL(
        './local_data/imaging_sensors/imaging_sensors.json',
        import.meta.url,
      ),
    ),
  ),
);
