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

import {
  indexImagingSensors,
  matchImagingSensor,
} from '../layers/satellites/sensors.js';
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

const squash = (text) =>
  String(text ?? '')
    .toLowerCase()
    .replace(/[^a-z0-9]/g, '');

/**
 * The sensor a name or NORAD number typed into Setup means, or null: a
 * number by NORAD, a name as the catalog writes it ("Sentinel-2C"), or,
 * from four letters, the start of a sensor's constellation or label
 * ("sentinel 2", "Landsat"). Setup uses it to show an imaging satellite's
 * fields; the run judges each satellite by its own entry.
 * @param {ReturnType<typeof indexImagingSensors>|null|undefined} index
 * @param {string} text
 */
export function sensorForTyped(index, text) {
  const typed = String(text ?? '').trim();
  if (!index || !typed) return null;
  if (/^\d+$/.test(typed)) return index.byNorad?.get(Number(typed)) ?? null;
  const named = matchImagingSensor(index, { name: typed });
  if (named) return named;
  const start = squash(typed);
  if (start.length < 4) return null;
  for (const { sensor } of index.patterns ?? [])
    if (
      squash(sensor.constellation).startsWith(start) ||
      squash(sensor.label).startsWith(start)
    )
      return sensor;
  for (const sensor of index.byNorad?.values() ?? [])
    if (
      squash(sensor.constellation).startsWith(start) ||
      squash(sensor.label).startsWith(start)
    )
      return sensor;
  return null;
}
