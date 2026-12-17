// How old shown data is, in the words every surface uses for it: a status
// chip's "3M AGO" and a line's "Updated 3 min ago". Data that stopped
// updating says its age, never a fault word.
import { formatNumber, getLocale, msg, t } from '../i18n/index.js';
import {
  AGE_CODE_UNIT,
  AGE_UNITS,
  ageCode,
  ageUnit,
  layerDataAgeMs,
} from '../time/ageUnit.js';
import { noteShownAge } from './ageTick.js';

const NO_GROUPING = Object.freeze({ useGrouping: false });

// The same words an observation's age uses ("3 min ago"), counted as the
// chip counts (`ageUnit`), so a chip and a line beside it agree.
const LINE_KEYS = Object.freeze({
  s: msg('{n} s ago'),
  m: msg('{n} min ago'),
  h: msg('{n} h ago'),
  d: msg('{n} d ago'),
});

const CHIP_KEYS = Object.freeze({
  s: msg('{count}S AGO'),
  m: msg('{count}M AGO'),
  h: msg('{count}H AGO'),
  d: msg('{count}D AGO'),
});

// Chip texts already worded, by age code (`ageCode`), for the page's
// language: a chip redrawn every frame formats only when its count changes.
const CHIP_TEXTS = new Map();
const CHIP_TEXTS_MAX = 256;
let chipTextsLocale = '';

function chipTextFor(code) {
  const locale = getLocale();
  if (locale !== chipTextsLocale) {
    CHIP_TEXTS.clear();
    chipTextsLocale = locale;
  }
  let text = CHIP_TEXTS.get(code);
  if (text === undefined) {
    if (CHIP_TEXTS.size >= CHIP_TEXTS_MAX) CHIP_TEXTS.clear();
    text = t(CHIP_KEYS[AGE_UNITS[Math.floor(code / AGE_CODE_UNIT)]], {
      count: formatNumber(code % AGE_CODE_UNIT, NO_GROUPING),
    });
    CHIP_TEXTS.set(code, text);
  }
  return text;
}

/**
 * An age as a status chip shows it: "45S AGO", "3M AGO", "5H AGO", "2D AGO",
 * in the page's language and digits. '' when the age is not known.
 * @param {number} ms Elapsed milliseconds.
 * @returns {string}
 */
export function ageChipText(ms) {
  noteShownAge(ms);
  const code = ageCode(ms);
  return code < 0 ? '' : chipTextFor(code);
}

/**
 * The widest chip `ageChipText` can show in the same unit and number of
 * digits as `ms` ("59S AGO" for 9 s, "47H AGO" for 5 h, "99D AGO" for 12 d),
 * so whatever holds the chip keeps one width while the count runs. '' when
 * the age is not known.
 * @param {number} ms Elapsed milliseconds.
 * @returns {string}
 */
export function ageChipWidestText(ms) {
  const code = ageCode(ms);
  if (code < 0) return '';
  const unit = Math.floor(code / AGE_CODE_UNIT);
  const count = code % AGE_CODE_UNIT;
  const widest =
    unit < 2 ? 59 : unit === 2 ? 47 : 10 ** String(count).length - 1;
  return chipTextFor(unit * AGE_CODE_UNIT + widest);
}

/**
 * How old data is, as a line says it: "45 s ago", "3 min ago", "5 h ago",
 * "2 d ago", counted as `ageChipText` counts (never under 1 s). '' when the
 * age is not known.
 * @param {number} ms Elapsed milliseconds.
 * @returns {string}
 */
export function dataAgeText(ms) {
  noteShownAge(ms);
  const age = ageUnit(ms);
  if (!age) return '';
  return t(LINE_KEYS[age.unit], { n: formatNumber(age.count) });
}

/**
 * When the data shown was last updated, as a line says it: "Updated 3 min
 * ago". '' when the age is not known.
 * @param {number} ms Elapsed milliseconds.
 * @returns {string}
 */
export function updatedAgoText(ms) {
  if (!Number.isFinite(ms)) return '';
  return t('Updated {age}', { age: dataAgeText(Math.max(0, ms)) });
}

/**
 * How old the oldest data of an envelope's layers that stopped updating
 * (`stale`) is, seconds; null when none of them gives a time.
 * @param {{ layers?: Array<object> }|null} envelope
 * @returns {number|null}
 */
export function staleProvenanceAgeSec(envelope) {
  let oldest = null;
  for (const layer of envelope?.layers || []) {
    if (layer?.feedState !== 'stale' || !Number.isFinite(layer.ageSec))
      continue;
    if (oldest === null || layer.ageSec > oldest) oldest = layer.ageSec;
  }
  return oldest;
}

/**
 * How old data is, from when it is (`dataAt`) to the time it is read at
 * (`atMs`, a layer following the world clock) or now, as a line says it:
 * "4 min ago". '' when not known.
 * @param {number|null|undefined} dataAt Epoch ms.
 * @param {number|null|undefined} [atMs] Epoch ms.
 * @param {number} [now] Wall clock, ms.
 * @returns {string}
 */
export function sourceAgeText(dataAt, atMs = null, now = Date.now()) {
  const ms = layerDataAgeMs({ dataAt, atMs }, now);
  return ms === null ? '' : dataAgeText(ms);
}
