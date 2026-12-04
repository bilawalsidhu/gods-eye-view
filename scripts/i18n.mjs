// Keeps the locale catalogs in step with the code.
//
//   npm run i18n                     check every catalog and find unmarked UI text
//   npm run i18n -- --prune          also drop entries the code no longer uses
//   npm run i18n -- --missing ru     print what ru lacks, as JSON to translate
//   npm run i18n -- --zh-hant        rewrite zh-Hant and zh-TW from zh-CN
//                                    (see toZhHant and zhTwCatalog)
//
// A translation left as the English fails unless src/i18n/same-as-english.json
// lists it. zh-Hant and zh-TW are not translated: they are generated from
// zh-CN, and the check fails when either differs.
//
// Messages are the English literals passed to t(), tn() and msg() in src/,
// plus the markup opted in with data-i18n* in index.html and the Vue views.
// It also lists UI text that is not marked at all (see findUnmarked).
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { execFileSync } from 'node:child_process';
import { createRequire } from 'node:module';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { isDeepStrictEqual } from 'node:util';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const LOCALES_DIR = path.join(ROOT, 'src/i18n/locales');
const SAME_AS_ENGLISH = path.join(ROOT, 'src/i18n/same-as-english.json');

const STRING = String.raw`'(?:\\.|[^'\\\n])*'|"(?:\\.|[^"\\\n])*"|\`(?:\\.|[^\`\\$])*\``;
const CALL = new RegExp(
  String.raw`\bt\(\s*(${STRING})\s*,\s*\{\s*context:\s*(${STRING})|\b(t|msg)\(\s*(${STRING})|\btn\(\s*[^,]+?,\s*(${STRING})\s*,\s*(${STRING})`,
  'g',
);

function unquote(literal) {
  const body = literal.slice(1, -1);
  return body.replace(
    /\\(u\{[0-9a-fA-F]+\}|u[0-9a-fA-F]{4}|x[0-9a-fA-F]{2}|.)/gs,
    (_, esc) => {
      if (esc[0] === 'u' || esc[0] === 'x') {
        return String.fromCodePoint(parseInt(esc.replace(/[ux{}]/g, ''), 16));
      }
      return { n: '\n', t: '\t', r: '\r' }[esc] ?? esc;
    },
  );
}

const ENTITIES = {
  amp: '&',
  lt: '<',
  gt: '>',
  quot: '"',
  apos: "'",
  nbsp: ' ',
};
function decodeHtml(text) {
  return text.replace(/&(#x[0-9a-f]+|#\d+|[a-z]+);/gi, (all, name) => {
    if (name[0] === '#') {
      const hex = name[1] === 'x' || name[1] === 'X';
      return String.fromCodePoint(
        parseInt(name.slice(hex ? 2 : 1), hex ? 16 : 10),
      );
    }
    return ENTITIES[name.toLowerCase()] ?? all;
  });
}

const normalize = (text) => text.replace(/\s+/g, ' ').trim();

function trackedFiles(...pathspecs) {
  return (
    execFileSync(
      'git',
      [
        'ls-files',
        '--cached',
        '--others',
        '--exclude-standard',
        '--',
        ...pathspecs,
      ],
      {
        cwd: ROOT,
        encoding: 'utf8',
      },
    )
      .split('\n')
      .filter(Boolean)
      // The index still lists a file moved or deleted without git mv / git rm.
      .filter((file) => existsSync(path.join(ROOT, file)))
  );
}

/**
 * Every message the code can ask for.
 * @returns {Map<string, {plural: boolean, one?: string, where: string}>}
 */
export function extractMessages() {
  const messages = new Map();
  const add = (text, where, plural = null) => {
    if (!text) return;
    const known = messages.get(text);
    if (known && Boolean(known.plural) !== Boolean(plural)) {
      throw new Error(
        `${where}: "${text}" is used both as plural and plain text (also ${known.where})`,
      );
    }
    if (!known)
      messages.set(text, { plural: Boolean(plural), one: plural?.one, where });
  };

  const sources = sourceFiles();
  for (const file of sources) {
    const source = readFileSync(path.join(ROOT, file), 'utf8');
    for (const match of source.matchAll(CALL)) {
      const line = source.slice(0, match.index).split('\n').length;
      const where = `${file}:${line}`;
      if (match[1]) {
        add(`${unquote(match[2])}|${unquote(match[1])}`, where);
      } else if (match[4]) {
        if (match[4][0] === '`' && match[4].includes('${')) continue;
        add(unquote(match[4]), where);
      } else {
        add(unquote(match[6]), where, { one: unquote(match[5]) });
      }
    }
  }

  const markup = markupFiles();
  const TAG = /<([a-zA-Z][\w-]*)(\s[^>]*?)\/?>([^<]*)/gs;
  for (const file of markup) {
    const html = readMarkup(file);
    for (const [, tag, attrs, text] of html.matchAll(TAG)) {
      const where = `${file} <${tag}>`;
      if (/\sdata-i18n(\s|=|$)/.test(attrs)) {
        const context = attrs.match(/\sdata-i18n-context="([^"]*)"/);
        const message = normalize(decodeHtml(text));
        add(context ? `${decodeHtml(context[1])}|${message}` : message, where);
      }
      for (const [, name] of attrs.matchAll(
        /\sdata-i18n-(title|aria-label|placeholder)\b/g,
      )) {
        const value = attrs.match(new RegExp(String.raw`\s${name}="([^"]*)"`));
        if (value) add(decodeHtml(value[1]), where);
        else
          throw new Error(
            `${where}: data-i18n-${name} without a ${name} attribute`,
          );
      }
    }
  }
  return messages;
}

const hasWords = (text) => /[A-Za-z]{2,}/.test(text);
const lineAt = (source, index) => source.slice(0, index).split('\n').length;

const VOID_TAGS = new Set(
  'area base br col embed hr img input link meta source track wbr'.split(' '),
);
const SKIP_TAGS = new Set(['script', 'style', 'svg', 'code', 'pre', 'title']);

/**
 * User-visible markup text without data-i18n*. Skipped, with everything
 * inside: translate="no" (text that stays as is, as in HTML),
 * data-i18n-runtime (page markup whose text code sets through t()), and icons
 * (aria-hidden, Material Symbols).
 */
export function unmarkedMarkup(file, html) {
  const found = [];
  const source = html.replace(/<!--[\s\S]*?-->|<![^>]*>/g, (c) =>
    c.replace(/[^\n]/g, ' '),
  );
  const TOKEN =
    /<(\/?)([a-zA-Z][\w-]*)((?:"[^"]*"|'[^']*'|[^>"'])*?)(\/?)>|([^<]+)/g;
  const stack = [];
  const skipping = () => stack.at(-1)?.skip === true;
  for (const match of source.matchAll(TOKEN)) {
    const [, closing, rawTag, attrs = '', selfClosing, text] = match;
    if (text !== undefined) {
      const top = stack.at(-1);
      const value = normalize(decodeHtml(text));
      if (!skipping() && hasWords(value) && !top?.marked)
        found.push({
          where: `${file}:${lineAt(source, match.index)}`,
          text: value,
        });
      continue;
    }
    const tag = rawTag.toLowerCase();
    if (closing) {
      const at = stack.map((entry) => entry.tag).lastIndexOf(tag);
      if (at >= 0) stack.length = at;
      continue;
    }
    const skip =
      skipping() ||
      SKIP_TAGS.has(tag) ||
      /\stranslate="no"/.test(attrs) ||
      /\sdata-i18n-runtime\b/.test(attrs) ||
      /\saria-hidden="true"/.test(attrs) ||
      /class="[^"]*material-symbols/.test(attrs);
    if (!skip) {
      for (const [, name, value] of attrs.matchAll(
        /\s(title|aria-label|placeholder)="([^"]*)"/g,
      )) {
        if (
          hasWords(value) &&
          !new RegExp(String.raw`\sdata-i18n-${name}\b`).test(attrs)
        )
          found.push({
            where: `${file}:${lineAt(source, match.index)}`,
            text: `${name}="${decodeHtml(value)}"`,
          });
      }
    }
    if (!VOID_TAGS.has(tag) && !selfClosing)
      stack.push({ tag, skip, marked: /\sdata-i18n(\s|=|$)/.test(attrs) });
  }
  return found;
}

// Where a string becomes UI text. Each pattern ends where the value starts.
const JS_SINKS = [
  /\.(?:textContent|innerText|innerHTML|outerHTML|title|placeholder|ariaLabel)\s*=(?!=)\s*/g,
  /\bsetAttribute\(\s*['"](?:title|aria-label|aria-valuetext|placeholder|alt)['"]\s*,\s*/g,
  /\b(?:createTextNode|insertAdjacentText)\(\s*(?:['"][a-z]+['"]\s*,\s*)?/g,
  /\binsertAdjacentHTML\(\s*['"][a-z]+['"]\s*,\s*/g,
  // Also showToast?.(…) and this._showToast(…).
  /\b_?(?:showToast|toast|setHint|announce|say)(?:\?\.)?\(\s*/g,
  // `status` values are often codes ('ok', 'auth-failed'); visibleText drops
  // those, so only readable text is reported. A name right after `?` is a
  // ternary branch (`ok ? status : 'Fallback'`), not a property.
  /(?:^|[{,\s])(?<!\?\s*)(?:label|title|tooltip|placeholder|hint|ariaLabel|accessibilityLabel|caption|subtitle|kicker|emptyText|blurb|countLabel|status|loadingLabel|statusMessage)\s*:\s*/gm,
];
// Layer status set by assignment: this._error = …, stats.lastError = …,
// error = … (a layer factory keeps its status in `let error`). Not checked:
// the declaration itself (`const error = …`, `let status = …`) and a default
// value in a parameter list or destructuring (see defaultValue).
const ASSIGNMENT_SINK =
  /(?<![\w$])(?<!\b(?:const|let|var)\s+)_?(?:error|lastError|loadingLabel|statusMessage|status)\s*(?:\?\?|\|\|)?=(?![=>])\s*/g;
JS_SINKS.push(ASSIGNMENT_SINK);

/**
 * Whether `name = value` at `nameStart` is a default (`(status = 'idle') =>`,
 * `const { error = '…' } = options`): it follows `(`, `[`, `{` or `,` and its
 * value ends at `,` or a closing bracket. An assignment statement ends at `;`.
 */
function defaultValue(source, nameStart, valueStart) {
  const before = source.slice(0, nameStart).trimEnd().at(-1);
  if (!before || !'([{,'.includes(before)) return false;
  const end = valueStart + expressionAt(source, valueStart).length;
  const after = source.slice(end).trimStart()[0];
  return Boolean(after) && ',)]}'.includes(after);
}
const MARKERS = /\b(?:t|tn|msg)\(/y;

/** The expression starting at `start`, up to its end at bracket depth 0. */
function expressionAt(source, start) {
  let depth = 0;
  let i = start;
  for (; i < source.length; i++) {
    const c = source[i];
    if (c === "'" || c === '"' || c === '`') {
      i = skipString(source, i);
      continue;
    }
    if ('([{'.includes(c)) depth++;
    else if (')]}'.includes(c)) {
      if (depth === 0) break;
      depth--;
    } else if (depth === 0 && (c === ';' || c === ',')) break;
    else if (depth === 0 && c === '\n') {
      const next = source.slice(i + 1).match(/^\s*(\S\S?)/)?.[1] ?? '';
      const before = source.slice(start, i).trimEnd().at(-1) ?? '';
      if (!/^(\?|:|\+|\.|&&|\|\|)/.test(next) && !/[?:+=&|(,]/.test(before))
        break;
    }
  }
  return source.slice(start, i);
}

function skipString(source, i) {
  const quote = source[i];
  for (let j = i + 1; j < source.length; j++) {
    if (source[j] === '\\') j++;
    else if (quote === '`' && source[j] === '$' && source[j + 1] === '{') {
      let depth = 1;
      for (j += 2; j < source.length && depth; j++) {
        if (source[j] === '{') depth++;
        else if (source[j] === '}') depth--;
        else if ('\'"`'.includes(source[j])) j = skipString(source, j);
      }
      j--;
    } else if (source[j] === quote) return j;
    else if (quote !== '`' && source[j] === '\n') return j;
  }
  return source.length;
}

/** String literals that sit in value position: not inside any call or index,
 * not compared, and not already passed to t/tn/msg. */
function valueLiterals(expression) {
  const literals = [];
  let callDepth = 0;
  const stack = [];
  for (let i = 0; i < expression.length; i++) {
    const c = expression[i];
    if (c === '(' || c === '[') {
      const isCall = c === '[' || /[\w$\]\)]\s*$/.test(expression.slice(0, i));
      stack.push(isCall);
      if (isCall) callDepth++;
      continue;
    }
    if (c === ')' || c === ']') {
      if (stack.pop()) callDepth--;
      continue;
    }
    MARKERS.lastIndex = i;
    if (MARKERS.test(expression)) {
      stack.push(true);
      callDepth++;
      i = MARKERS.lastIndex - 1;
      continue;
    }
    if (c !== "'" && c !== '"' && c !== '`') continue;
    const end = skipString(expression, i);
    const literal = expression.slice(i, end + 1);
    const before = expression.slice(0, i).trimEnd();
    const after = expression.slice(end + 1).trimStart();
    const compared =
      /(===|!==|==|!=|\bcase|\bin)$/.test(before) ||
      /^(===|!==|==|!=|in\b)/.test(after);
    if (callDepth === 0 && !compared) literals.push(literal);
    i = end;
  }
  return literals;
}

/** The text a literal shows: static template parts, HTML tags removed. */
function visibleText(literal, html) {
  let body = literal.slice(1, -1).replace(/\$\{(?:[^{}]|\{[^{}]*\})*\}/g, ' ');
  if (html) {
    const attrs = [
      ...body.matchAll(/\s(?:title|aria-label|placeholder|alt)="([^"]*)"/g),
    ].map((m) => m[1]);
    body = decodeHtml([body.replace(/<[^>]*>/g, ' '), ...attrs].join(' '));
  }
  const text = normalize(body);
  if (!hasWords(text)) return null;
  if (/\{[^{}]*:[^{}]*\}|^[\w-]+\s*:\s*[^;]+;/.test(text)) return null; // CSS
  if (/^(?:rgba?|hsla?)\(|\b\d+px\b/.test(text)) return null; // colours, fonts
  if (/^[a-z0-9_.:/-]+$/.test(text) || /^https?:/.test(text)) return null;
  return text;
}

/** Blank out comments, keeping strings and line numbers intact. */
function withoutComments(source) {
  let out = '';
  for (let i = 0; i < source.length; i++) {
    const c = source[i];
    if (c === "'" || c === '"' || c === '`') {
      const end = skipString(source, i);
      out += source.slice(i, end + 1);
      i = end;
    } else if (c === '/' && source[i + 1] === '/') {
      const end = source.indexOf('\n', i);
      const stop = end < 0 ? source.length : end;
      out += ' '.repeat(stop - i);
      i = stop - 1;
    } else if (c === '/' && source[i + 1] === '*') {
      const end = source.indexOf('*/', i + 2);
      const stop = end < 0 ? source.length : end + 2;
      out += source.slice(i, stop).replace(/[^\n]/g, ' ');
      i = stop - 1;
    } else out += c;
  }
  return out;
}

export function unmarkedScript(file, original) {
  const found = [];
  const lines = original.split('\n');
  const source = withoutComments(original);
  const ignored = (line) =>
    /i18n-ignore/.test(lines[line - 1] ?? '') ||
    /i18n-ignore/.test(lines[line - 2] ?? '');
  for (const sink of JS_SINKS) {
    sink.lastIndex = 0;
    for (const match of source.matchAll(sink)) {
      const start = match.index + match[0].length;
      const line = lineAt(source, start);
      if (ignored(line)) continue;
      if (sink === ASSIGNMENT_SINK && defaultValue(source, match.index, start))
        continue;
      const html = /HTML/.test(match[0]);
      for (const literal of valueLiterals(expressionAt(source, start))) {
        const text = visibleText(literal, html);
        if (text) found.push({ where: `${file}:${line}`, text });
      }
    }
  }
  return found;
}

/**
 * UI text that is not marked for translation: markup without data-i18n* and
 * string literals that reach the page without t(), tn() or msg().
 * Opt-outs: see unmarkedMarkup; in code, `// i18n-ignore` on or above the line.
 * @returns {{where: string, text: string}[]}
 */
export function findUnmarked() {
  const found = [];
  for (const file of markupFiles()) {
    found.push(...unmarkedMarkup(file, readMarkup(file)));
  }
  for (const file of trackedFiles('src/**/*.vue'))
    found.push(
      ...markedTemplate(file, readFileSync(path.join(ROOT, file), 'utf8')),
    );
  for (const file of sourceFiles().filter(
    (name) => !NOT_UI.some((pattern) => pattern.test(name)),
  ))
    found.push(
      ...unmarkedScript(file, readFileSync(path.join(ROOT, file), 'utf8')),
    );
  const seen = new Set();
  return found.filter(({ where, text }) => {
    const key = `${where}\0${text}`;
    if (seen.has(key)) return false;
    seen.add(key);
    return true;
  });
}

/**
 * data-i18n* in a Vue template: views translate with t() as they render, so
 * their text follows the locale; the attributes are for static page markup.
 * Reads the whole single-file component, so lines are the file's own.
 */
export function markedTemplate(file, source) {
  const start = source.indexOf('<template>');
  if (start === -1) return [];
  const end = source.lastIndexOf('</template>');
  // Comments and attribute values are blanked, keeping every offset.
  const blank = (text) => text.replace(/[^\n]/g, ' ');
  const template = source
    .slice(0, end === -1 ? undefined : end)
    .replace(/<!--[\s\S]*?-->/g, blank);
  const found = [];
  const TAG = /<[a-zA-Z][\w-]*((?:"[^"]*"|'[^']*'|[^>"'])*)>/g;
  TAG.lastIndex = start + '<template>'.length;
  for (let tag; (tag = TAG.exec(template));) {
    const attrs = tag[1].replace(/"[^"]*"|'[^']*'/g, blank);
    const offset = tag.index + tag[0].length - 1 - tag[1].length;
    for (const match of attrs.matchAll(
      /(?<=\s)(?::|v-bind:)?(data-i18n[\w-]*)(?=[\s=/]|$)/g,
    ))
      found.push({
        where: `${file}:${lineAt(source, offset + match.index)}`,
        text: `${match[1]}: use t() in a Vue template`,
      });
  }
  return found;
}

/** Markup checked for unmarked text: the page and its views. */
function markupFiles() {
  return trackedFiles('index.html', 'src/ui/views/*.vue');
}

/**
 * A file's markup; for a single-file component, its template block without
 * interpolations, which are code: their t() calls are read with the sources.
 */
function readMarkup(file) {
  const source = readFileSync(path.join(ROOT, file), 'utf8');
  if (!file.endsWith('.vue')) return source;
  const start = source.indexOf('<template>');
  const end = source.lastIndexOf('</template>');
  if (start === -1) return '';
  return source
    .slice(start + '<template>'.length, end)
    .replace(/\{\{[\s\S]*?\}\}/g, '');
}

// Text that never reaches the page as UI: tool results and descriptions for
// AI clients (MCP and the voice model).
// The conformance suite's check titles are developer output, not UI.
const NOT_UI = [/^src\/tools\//, /^src\/render\/conformance\//];

function sourceFiles() {
  return trackedFiles(
    'src/*.js',
    'src/*.mjs',
    'src/**/*.js',
    'src/**/*.mjs',
    'src/**/*.vue',
  ).filter(
    (file) =>
      !file.startsWith('src/i18n/') &&
      !/\.test\.mjs$|\/testSupport\//.test(file),
  );
}

const placeholders = (text) =>
  [...String(text).matchAll(/\{([A-Za-z0-9_]+)\}/g)]
    .map((m) => m[1])
    .sort()
    .join(',');

export function catalogPath(locale) {
  return path.join(LOCALES_DIR, `${locale}.json`);
}

export function readCatalog(locale) {
  return JSON.parse(readFileSync(catalogPath(locale), 'utf8'));
}

/** Sorted: git lists untracked files first, and main needs zh-CN before zh-Hant and zh-TW. */
export function shippedLocales() {
  return trackedFiles('src/i18n/locales/*.json')
    .map((file) => path.basename(file, '.json'))
    .sort();
}

/** Messages a locale keeps exactly as in English, on purpose. */
export function readSameAsEnglish(locale) {
  const lists = JSON.parse(readFileSync(SAME_AS_ENGLISH, 'utf8'));
  return new Set(lists[locale] || []);
}

/** The English a message shows: its text without the "context|" prefix. */
const englishOf = (text) => text.slice(text.indexOf('|') + 1);

/** A translation with nothing to show: t() falls back to English for it. */
const blank = (value) => value.trim() === '';

/** Words to read, beyond {placeholders}, codes and punctuation. */
const hasLetters = (value) => /\p{L}{2}/u.test(value.replace(/\{[^}]*\}/g, ''));

const STILL_ENGLISH = (text, locale) =>
  locale === ZH_HANT || locale === ZH_TW
    ? `"${text}" is still English: translate it in ${ZH_HANT_SOURCE} and run ${ZH_HANT_COMMAND}, or list it under "${locale}" in src/i18n/same-as-english.json as under "${ZH_HANT_SOURCE}"`
    : `"${text}" is still English: translate it, or list it under "${locale}" in src/i18n/same-as-english.json`;

/**
 * Compare one catalog with the extracted messages.
 * @param {Set<string>} [sameAsEnglish] Messages allowed to read as English.
 * @returns {{missing: string[], stale: string[], errors: string[]}}
 */
export function checkCatalog(
  locale,
  catalog,
  messages,
  sameAsEnglish = readSameAsEnglish(locale),
) {
  const categories = new Intl.PluralRules(locale).resolvedOptions()
    .pluralCategories;
  const missing = [];
  const errors = [];
  for (const [text, info] of messages) {
    if (!Object.hasOwn(catalog, text)) {
      missing.push(text);
      continue;
    }
    const entry = catalog[text];
    if (info.plural) {
      if (!entry || typeof entry !== 'object') {
        errors.push(`"${text}" needs plural forms ${categories.join('/')}`);
        continue;
      }
      const english = new Set([info.one, englishOf(text)]);
      const stillEnglish = [];
      for (const category of categories) {
        const form = entry[category];
        if (typeof form !== 'string')
          errors.push(`"${text}" lacks the "${category}" form`);
        else if (blank(form))
          errors.push(`"${text}" [${category}] is empty: translate it`);
        else if (placeholders(form) !== placeholders(text))
          errors.push(`"${text}" [${category}] placeholders differ: ${form}`);
        else if (english.has(form) && hasLetters(form))
          stillEnglish.push(category);
      }
      if (stillEnglish.length && !sameAsEnglish.has(text))
        errors.push(
          `${STILL_ENGLISH(text, locale)} (forms ${stillEnglish.join('/')})`,
        );
    } else if (typeof entry !== 'string') {
      errors.push(`"${text}" must be a string`);
    } else if (blank(entry)) {
      errors.push(`"${text}" is empty: translate it`);
    } else if (placeholders(entry) !== placeholders(text)) {
      errors.push(`"${text}" placeholders differ: ${entry}`);
    } else if (
      entry === englishOf(text) &&
      hasLetters(entry) &&
      !sameAsEnglish.has(text)
    ) {
      errors.push(STILL_ENGLISH(text, locale));
    }
  }
  const stale = Object.keys(catalog).filter((text) => !messages.has(text));
  return { missing, stale, errors };
}

/**
 * What `--missing <locale>` prints: every missing entry, ready to translate.
 * A template, not a translation: the check rejects a string left empty and a
 * plural form left as the English.
 */
export function missingTemplate(locale, catalog, messages) {
  const categories = new Intl.PluralRules(locale).resolvedOptions()
    .pluralCategories;
  const out = {};
  for (const text of checkCatalog(locale, catalog, messages, new Set())
    .missing) {
    const info = messages.get(text);
    out[text] = info.plural
      ? Object.fromEntries(
          categories.map((category) => [
            category,
            category === 'one' ? info.one : text,
          ]),
        )
      : '';
  }
  return out;
}

// zh-Hant is zh-CN in Traditional characters (docs/translations/zh-Hant.md):
// the same wording, only the script differs. OpenCC s2tw (opencc-js, cn → tw)
// converts characters only; s2twp would also swap in Taiwan vocabulary
// (影片, 伺服器, 載入), which the catalog does not use.
const ZH_HANT = 'zh-Hant';
const ZH_HANT_SOURCE = 'zh-CN';
const ZH_HANT_COMMAND = 'npm run i18n -- --zh-hant';

// Characters s2tw picks wrongly in this text, replaced after the conversion.
// A pair with a third item applies only to entries whose English key matches it.
const ZH_HANT_CORRECTIONS = [
  ['年曆史', '年歷史'],
  ['下遊', '下游'],
  // 併道 is merging lanes; elsewhere 並 (and) stays before 道路, 道謝 and the like.
  ['並道', '併道', /\bmerge\b/i],
  ['發佈', '發布'],
  ['公佈', '公布'],
  ['宣佈', '宣布'],
  ['控制檯', '控制台'],
  // 個 after a count ({n} 个中, of {n}), not the literary 箇中.
  ['箇中', '個中'],
  // 周 as a week: the time-lapse speed in weeks per second.
  [' 周/秒', ' 週/秒'],
  // 后 as "behind" after a module name (问天, 梦天), not 天后 (empress).
  ['天后側', '天後側'],
];

let s2tw;

// Loaded on first use, so extracting messages needs no node_modules
// (stale-index.test.mjs); main reports a missing package as a zh-Hant error.
function converter() {
  try {
    s2tw ??= createRequire(import.meta.url)('opencc-js/cn2t').Converter({
      from: 'cn',
      to: 'tw',
    });
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    throw new Error('opencc-js is not installed: run npm ci', { cause: error });
  }
  return s2tw;
}

export function toZhHant(text, key = '') {
  return ZH_HANT_CORRECTIONS.reduce(
    (out, [wrong, right, keys]) =>
      !keys || keys.test(key) ? out.replaceAll(wrong, right) : out,
    converter()(text),
  );
}

/** The zh-Hant catalog for a zh-CN catalog: the same keys in the same order. */
export function zhHantCatalog(zhCN) {
  const convert = (entry, text) => {
    if (typeof entry === 'string') return toZhHant(entry, text);
    if (entry && typeof entry === 'object')
      return Object.fromEntries(
        Object.entries(entry).map(([category, form]) => [
          category,
          convert(form, text),
        ]),
      );
    return entry;
  };
  return Object.fromEntries(
    Object.entries(zhCN).map(([text, entry]) => [text, convert(entry, text)]),
  );
}

/**
 * Where a zh-Hant catalog is not the conversion of the zh-CN one.
 * @param {Set<string>} [reported] Keys already reported missing from zh-Hant.
 * @returns {string[]} One error per entry, naming its key.
 */
export function checkZhHant(zhCN, zhHant, reported = new Set()) {
  return checkGenerated(
    zhHantCatalog(zhCN),
    zhHant,
    reported,
    `zh-Hant is generated: edit ${ZH_HANT_SOURCE}, then run ${ZH_HANT_COMMAND}`,
  );
}

/** Where a generated catalog differs from what generating it again gives. */
function checkGenerated(expected, actual, reported, fix) {
  const errors = [];
  for (const [text, entry] of Object.entries(expected)) {
    if (!Object.hasOwn(actual, text)) {
      if (!reported.has(text))
        errors.push(`"${text}" is in ${ZH_HANT_SOURCE} but not here. ${fix}`);
    } else if (!isDeepStrictEqual(actual[text], entry))
      errors.push(
        `"${text}" is ${JSON.stringify(actual[text])}, not ${ZH_HANT_SOURCE} converted (${JSON.stringify(entry)}). ${fix}`,
      );
  }
  for (const text of Object.keys(actual)) {
    if (!Object.hasOwn(expected, text))
      errors.push(`"${text}" is not in ${ZH_HANT_SOURCE}. ${fix}`);
  }
  const order = Object.keys(expected);
  const keys = Object.keys(actual);
  if (!errors.length && keys.length === order.length) {
    const at = order.findIndex((text, i) => keys[i] !== text);
    if (at >= 0)
      errors.push(
        `entries leave the ${ZH_HANT_SOURCE} order at "${order[at]}": run ${ZH_HANT_COMMAND}`,
      );
  }
  return errors;
}

const serialize = (catalog) => `${JSON.stringify(catalog, null, 2)}\n`;

export function writeZhHant() {
  const catalog = zhHantCatalog(readCatalog(ZH_HANT_SOURCE));
  writeFileSync(catalogPath(ZH_HANT), serialize(catalog));
  return Object.keys(catalog).length;
}

// zh-TW is zh-CN in Taiwan Traditional Chinese (docs/translations/zh-TW.md):
// OpenCC s2twp (opencc-js, cn → twp) converts the characters and swaps in
// Taiwan vocabulary (影片, 伺服器, 載入). The conversion has no context, so
// src/i18n/zh-TW-overrides.json replaces whole entries, keyed like the
// catalogs. Each override keeps the conversion it was written against in
// "from": once zh-CN changes, the conversion changes with it, and the check
// reports the override as stale instead of applying it to text it was not
// written for. zh-Hant stays the script-only conversion for Hong Kong and Macau.
const ZH_TW = 'zh-TW';
const ZH_TW_OVERRIDES = path.join(ROOT, 'src/i18n/zh-TW-overrides.json');

let s2twp;

function twConverter() {
  try {
    s2twp ??= createRequire(import.meta.url)('opencc-js/cn2t').Converter({
      from: 'cn',
      to: 'twp',
    });
  } catch (error) {
    if (error.code !== 'MODULE_NOT_FOUND') throw error;
    throw new Error('opencc-js is not installed: run npm ci', { cause: error });
  }
  return s2twp;
}

/** zh-CN text converted to Taiwan wording, before any override. */
export function toZhTw(text) {
  return twConverter()(text);
}

export function readZhTwOverrides() {
  return existsSync(ZH_TW_OVERRIDES)
    ? JSON.parse(readFileSync(ZH_TW_OVERRIDES, 'utf8'))
    : {};
}

const isOverride = (value) =>
  value !== null &&
  typeof value === 'object' &&
  typeof value.from === 'string' &&
  typeof value.to === 'string';

/**
 * The zh-TW catalog for a zh-CN catalog, and the overrides that no longer
 * apply: stale ones were written against another conversion, unused ones
 * name an entry or plural form zh-CN does not have.
 * @returns {{catalog: object, stale: string[], unused: string[]}}
 */
export function zhTwCatalog(zhCN, overrides = {}) {
  const stale = [];
  const used = new Set();
  const convert = (source, override, label) => {
    const converted = toZhTw(source);
    if (override === undefined) return converted;
    used.add(label);
    if (!isOverride(override) || override.from !== converted) {
      stale.push(label);
      return converted;
    }
    return override.to;
  };
  const catalog = Object.fromEntries(
    Object.entries(zhCN).map(([text, entry]) => {
      const override = overrides[text];
      if (typeof entry === 'string')
        return [text, convert(entry, override, text)];
      if (entry && typeof entry === 'object')
        return [
          text,
          Object.fromEntries(
            Object.entries(entry).map(([category, form]) => [
              category,
              convert(form, override?.[category], `${text} (${category})`),
            ]),
          ),
        ];
      return [text, entry];
    }),
  );
  const unused = [];
  for (const [text, override] of Object.entries(overrides)) {
    const entry = zhCN[text];
    if (entry === undefined) unused.push(text);
    // A plural entry takes one override per category, never a single one.
    else if (typeof entry === 'object' && entry && isOverride(override))
      unused.push(text);
    else if (typeof entry === 'object' && entry && !isOverride(override))
      for (const category of Object.keys(override ?? {}))
        if (!used.has(`${text} (${category})`))
          unused.push(`${text} (${category})`);
  }
  return { catalog, stale, unused };
}

/**
 * Where a zh-TW catalog is not zh-CN converted with its overrides, and
 * overrides that no longer apply.
 * @param {Set<string>} [reported] Keys already reported missing from zh-TW.
 */
export function checkZhTw(zhCN, zhTW, overrides = {}, reported = new Set()) {
  const { catalog, stale, unused } = zhTwCatalog(zhCN, overrides);
  const errors = checkGenerated(
    catalog,
    zhTW,
    reported,
    `zh-TW is generated: edit ${ZH_HANT_SOURCE} or src/i18n/zh-TW-overrides.json, then run ${ZH_HANT_COMMAND}`,
  );
  for (const label of stale)
    errors.push(
      `override for "${label}" was written for another conversion: check its "to" against the new ${ZH_HANT_SOURCE} text, set "from" to the current conversion, then run ${ZH_HANT_COMMAND}`,
    );
  for (const label of unused)
    errors.push(
      `override for "${label}" matches no ${ZH_HANT_SOURCE} entry: remove it from src/i18n/zh-TW-overrides.json`,
    );
  return errors;
}

export function writeZhTw() {
  const { catalog, stale } = zhTwCatalog(
    readCatalog(ZH_HANT_SOURCE),
    readZhTwOverrides(),
  );
  writeFileSync(catalogPath(ZH_TW), serialize(catalog));
  return { count: Object.keys(catalog).length, stale: stale.length };
}

function main(args) {
  const messages = extractMessages();
  const missingFor = args.includes('--missing')
    ? args[args.indexOf('--missing') + 1]
    : null;
  const generated = [ZH_HANT, ZH_TW].find(
    (locale) => missingFor?.toLowerCase() === locale.toLowerCase(),
  );
  if (generated) {
    console.error(
      `${generated} is generated, not translated: add the entries to ${ZH_HANT_SOURCE} (npm run i18n -- --missing ${ZH_HANT_SOURCE}), then run ${ZH_HANT_COMMAND}`,
    );
    return 1;
  }
  if (missingFor) {
    const out = missingTemplate(missingFor, readCatalog(missingFor), messages);
    console.log(JSON.stringify(out, null, 2));
    return 0;
  }
  if (args.includes('--zh-hant') || args.includes('--zh-tw')) {
    const count = writeZhHant();
    console.log(
      `${ZH_HANT}: wrote ${count} entries converted from ${ZH_HANT_SOURCE}`,
    );
    const tw = writeZhTw();
    console.log(
      `${ZH_TW}: wrote ${tw.count} entries converted from ${ZH_HANT_SOURCE}${tw.stale ? ` (${tw.stale} stale overrides left out, see below)` : ''}`,
    );
  }
  let failed = false;
  for (const locale of shippedLocales()) {
    let catalog = readCatalog(locale);
    const { missing, stale, errors } = checkCatalog(locale, catalog, messages);
    if (args.includes('--prune') && stale.length) {
      catalog = Object.fromEntries(
        Object.entries(catalog).filter(([text]) => messages.has(text)),
      );
      writeFileSync(catalogPath(locale), serialize(catalog));
      console.log(`${locale}: pruned ${stale.length} unused entries`);
      if (locale === ZH_TW) {
        const overrides = readZhTwOverrides();
        const kept = Object.fromEntries(
          Object.entries(overrides).filter(([text]) => messages.has(text)),
        );
        const dropped =
          Object.keys(overrides).length - Object.keys(kept).length;
        if (dropped) {
          writeFileSync(ZH_TW_OVERRIDES, serialize(kept));
          console.log(`${locale}: pruned ${dropped} unused overrides`);
        }
      }
    } else if (stale.length) {
      failed = true;
      console.log(
        `${locale}: ${stale.length} entries the code no longer uses (npm run i18n -- --prune):`,
      );
      for (const text of stale) console.log(`  ${JSON.stringify(text)}`);
    }
    // shippedLocales() is sorted, so --prune has already pruned zh-CN.
    const zhCN =
      locale === ZH_HANT || locale === ZH_TW
        ? readCatalog(ZH_HANT_SOURCE)
        : null;
    if (zhCN) {
      try {
        errors.push(
          ...(locale === ZH_TW
            ? checkZhTw(zhCN, catalog, readZhTwOverrides(), new Set(missing))
            : checkZhHant(zhCN, catalog, new Set(missing))),
        );
      } catch (error) {
        if (error.cause?.code !== 'MODULE_NOT_FOUND') throw error;
        errors.push(error.message);
      }
    }
    if (missing.length) {
      failed = true;
      const fill = !zhCN
        ? `npm run i18n -- --missing ${locale}`
        : missing.every((text) => Object.hasOwn(zhCN, text))
          ? `run ${ZH_HANT_COMMAND}`
          : `add them to ${ZH_HANT_SOURCE}, then ${ZH_HANT_COMMAND}`;
      console.log(`${locale}: ${missing.length} missing (${fill}):`);
      for (const text of missing)
        console.log(`  ${JSON.stringify(text)}  ${messages.get(text).where}`);
    }
    for (const error of errors) {
      failed = true;
      console.log(`${locale}: ${error}`);
    }
    if (!missing.length && !stale.length && !errors.length) {
      console.log(`${locale}: ${messages.size} messages, complete`);
    }
  }
  const unmarked = findUnmarked();
  if (unmarked.length) {
    failed = true;
    console.log(
      `${unmarked.length} UI strings not marked for translation (see docs/I18N.md):`,
    );
    for (const { where, text } of unmarked)
      console.log(`  ${where}  ${JSON.stringify(text)}`);
  }
  return failed ? 1 : 0;
}

if (process.argv[1] === fileURLToPath(import.meta.url)) {
  process.exitCode = main(process.argv.slice(2));
}
