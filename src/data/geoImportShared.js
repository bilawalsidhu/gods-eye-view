/** What the file import's parsing and drawing parts share: its error, its limits, its deadline, feature names and fields. */
import { msg } from '../i18n/marker.js';

/** Most entities one file may create before it is refused. */
export const MAX_IMPORT_ENTITIES = 20_000;
/** Longest plain-text name kept from a file's features. */
const MAX_IMPORT_NAME_LENGTH = 120;

/**
 * An error whose message is meant for the person who chose the file. The
 * message stays English; `template` and `values`, when given, let the UI show
 * it in the active language. Numbers stay numbers in `values`: the UI formats
 * them in that language's numerals. A refusal with a count passes a function
 * as `template`: it takes the formatted `values` and returns tn() text.
 */
export class GeoImportError extends Error {
  constructor(message, template = message, values = {}) {
    super(message);
    this.name = 'GeoImportError';
    this.template = template;
    this.values = values;
  }
}

/** A feature name as short plain text (no control characters), or undefined. */
export function importFeatureName(value) {
  const text = String(value ?? '')
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  if (!text) return undefined;
  return text.length > MAX_IMPORT_NAME_LENGTH
    ? `${text.slice(0, MAX_IMPORT_NAME_LENGTH - 1)}…`
    : text;
}

/** Most of a feature's own fields kept from a file. */
export const MAX_IMPORT_FIELDS = 50;
/** Longest field value kept, in characters. */
const MAX_IMPORT_FIELD_VALUE = 200;
/** Longest field name kept, in characters. */
const MAX_IMPORT_FIELD_NAME = 60;
/** Most fields a file shows under each of its areas' names. */
export const MAX_FILE_LINES = 3;

/**
 * The key a converted feature (a Shapefile record, a GPX point) carries its
 * fields under, so they are never read from a member a GeoJSON file wrote.
 */
export const IMPORT_FIELDS = Symbol('import fields');

const plainText = (value, max) => {
  const text = String(value)
    .replace(/[\u0000-\u001f\u007f]/g, ' ')
    .replace(/\s+/g, ' ')
    .trim();
  return text.length > max ? `${text.slice(0, max - 1)}…` : text;
};

/**
 * A feature's own fields as `[name, value]` pairs in the file's order:
 * numbers stay numbers, anything else becomes short plain text. Empty
 * values are left out, a repeated name keeps its first value, and reading
 * stops at `MAX_IMPORT_FIELDS`.
 * @param {Iterable<[unknown, unknown]>} entries
 * @returns {Array<[string, string|number]>|null} null when none is left.
 */
export function importFields(entries) {
  const out = [];
  const seen = new Set();
  for (const [rawName, raw] of entries) {
    if (out.length >= MAX_IMPORT_FIELDS) break;
    const name = plainText(rawName ?? '', MAX_IMPORT_FIELD_NAME);
    if (!name || seen.has(name) || raw == null) continue;
    let value;
    if (typeof raw === 'number') {
      if (!Number.isFinite(raw)) continue;
      value = raw;
    } else if (typeof raw === 'object') {
      let json;
      try {
        json = JSON.stringify(raw);
      } catch {
        continue;
      }
      if (!json || json === '{}' || json === '[]') continue;
      value = plainText(json, MAX_IMPORT_FIELD_VALUE);
    } else value = plainText(raw, MAX_IMPORT_FIELD_VALUE);
    if (value === '') continue;
    seen.add(name);
    out.push([name, value]);
  }
  return out.length ? out : null;
}

/**
 * The fields a file shows under its areas' names: distinct names, at most
 * `MAX_FILE_LINES`, in the order given.
 * @param {unknown} names
 * @returns {string[]}
 */
export function fileLines(names) {
  if (!Array.isArray(names)) return [];
  const out = [];
  for (const name of names)
    if (typeof name === 'string' && name && !out.includes(name)) {
      out.push(name);
      if (out.length === MAX_FILE_LINES) break;
    }
  return out;
}

/** `promise`, or a refusal when the import is aborted or takes over a minute. */
export async function boundedImport(promise, signal) {
  let timer, abort;
  try {
    signal?.throwIfAborted();
    return await Promise.race([
      promise,
      new Promise((_, reject) => {
        abort = () => reject(signal.reason);
        signal?.addEventListener('abort', abort, { once: true });
        timer = setTimeout(
          () =>
            reject(new GeoImportError(msg('That file took too long to read.'))),
          60_000,
        );
      }),
    ]);
  } finally {
    clearTimeout(timer);
    signal?.removeEventListener('abort', abort);
  }
}
