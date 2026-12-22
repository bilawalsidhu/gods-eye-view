/**
 * Recent Imagery's notices and box refusals in the UI language, for its
 * list in Context and for the entity card's status line.
 */
import { formatNumber, msg, t, tn, translateKnown } from '../../i18n/index.js';
import { formatQuantity } from '../unitLabels.js';

export const ESRI_NOTE = msg(
  'Imagery on Esri · Google 3D returns when cleared',
);
const ESRI_KEPT = msg('Imagery stays on Esri · CLEAR to use Google 3D');

// A run's readout has Remove where the layer's own readout has CLEAR.
const RUN_WORDING = new Map([
  [ESRI_NOTE, msg('Imagery on Esri · Google 3D returns on Remove')],
  [ESRI_KEPT, msg('Imagery stays on Esri · Remove to use Google 3D')],
]);

/**
 * A notice as a workflow run's readout says it (English; localizeNotice
 * translates it).
 * @param {string} text
 * @returns {string}
 */
export function runWording(text) {
  return RUN_WORDING.get(text) ?? text;
}

// The layer keeps its notices and box refusals in English (AI tools read the
// same snapshot); translate the ones we write, show anything else as it came.
const LAYER_NOTICES = new Set([
  ESRI_NOTE,
  msg('Box and images cleared'),
  msg('Search cancelled'),
  msg('Esri map unavailable · no swipe'),
  msg('Swipe needs a globe map'),
  ESRI_KEPT,
  ...RUN_WORDING.values(),
  // Box refusals the layer writes itself (layers/recentImagery/index.js).
  msg('Point the camera at the ground to use the view'),
  msg('That point cannot anchor a box'),
  msg('That outline cannot anchor a box'),
  msg('Site is larger than one box covers · showing its centre'),
]);
// Refusals with a value in them (layers/recentImagery/model.js and
// imageryBoxTool.js); fixed refusals there are msg() text for translateKnown.
const TOO_LARGE = /^(Box|View|Area) is ([\d,]+) km wide · limit ([\d,]+) km$/;
const POLAR = /^Imagery stops at ±([\d.]+)° latitude$/;

/**
 * The notice line in the UI language: notices and box refusals arrive in
 * English. Exported for tests.
 * @param {string} text
 * @returns {string}
 */
export function localizeNotice(text) {
  if (!text) return '';
  if (LAYER_NOTICES.has(text)) return t(text);
  const polar = POLAR.exec(text);
  if (polar)
    return t('Imagery stops at ±{limit}° latitude', {
      limit: formatNumber(Number(polar[1]), {
        minimumFractionDigits: 2,
        maximumFractionDigits: 2,
      }),
    });
  const tooLarge = TOO_LARGE.exec(text);
  if (!tooLarge) return translateKnown(text);
  const values = {
    size: formatQuantity(Number(tooLarge[2].replace(/,/g, '')), 'km', {
      useGrouping: true,
    }),
    limit: formatQuantity(Number(tooLarge[3].replace(/,/g, '')), 'km', {
      useGrouping: true,
    }),
  };
  if (tooLarge[1] === 'Box')
    return t('Box is {size} wide · limit {limit}', values);
  if (tooLarge[1] === 'Area')
    return t('Area is {size} wide · limit {limit}', values);
  return t('View is {size} wide · limit {limit}', values);
}

/**
 * What START HERE stands for when the catalog window held no clear day:
 * how old the clear day found before it is, or that none was found in the
 * window actually searched. Empty while either search runs, after an
 * incomplete 30-day answer, and in every other case: a partial day or a
 * 10 m day picked over a newer 30 m one keeps its own reason.
 * @param {object | null} snapshot The layer's snapshot (`searching`,
 *   `recommended` with its `ageDays` by the layer's clock, `candidates`,
 *   `lookback`).
 * @returns {string}
 */
export function clearDayNote(snapshot) {
  const recommended = snapshot?.recommended;
  const lookback = snapshot?.lookback;
  if (
    !recommended ||
    !lookback ||
    snapshot.searching ||
    lookback.state === 'searching' ||
    // An incomplete 30-day answer cannot say no day in it was clear.
    lookback.state === 'incomplete' ||
    recommended.finer
  )
    return '';
  if (recommended.reason === 'clear') {
    const older = snapshot.candidates?.find(
      (candidate) => candidate.key === recommended.key,
    )?.older;
    return older
      ? tn(
          recommended.ageDays,
          'newest clear day · {days} day ago',
          'newest clear day · {days} days ago',
          { days: formatNumber(recommended.ageDays) },
        )
      : '';
  }
  if (recommended.reason !== 'cloudy') return '';
  const days = formatNumber(lookback.days);
  return Number.isFinite(recommended.cloud)
    ? tn(
        lookback.days,
        'no clear day in {days} day · newest shown, {percent}% cloud',
        'no clear day in {days} days · newest shown, {percent}% cloud',
        { days, percent: formatNumber(Math.round(recommended.cloud)) },
      )
    : tn(
        lookback.days,
        'no clear day in {days} day · newest shown',
        'no clear day in {days} days · newest shown',
        { days },
      );
}
