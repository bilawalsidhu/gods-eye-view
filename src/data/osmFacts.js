/**
 * What OpenStreetMap says about a place beyond its kind: a fixed table of
 * properties, each read from the tags the OSM wiki documents for it.
 *
 * Tags are patchy and hand-written, so every reader answers null for a tag
 * that is absent or does not read cleanly, and a condition over null is
 * unknown (null), never "no". Pure data and parsing: the server keeps the
 * tags listed here, the voice manifest takes its field types from here, and
 * the browser evaluates conditions.
 *
 * @module data/osmFacts
 */

const list = (value) =>
  String(value ?? '')
    .split(';')
    .map((part) => part.trim())
    .filter(Boolean);

/** Case, accents and underscores aside ("Sao Jose" finds "São José"). */
const fold = (value) =>
  String(value)
    .normalize('NFD')
    .replace(/[\u0300-\u036f]/g, '')
    .normalize('NFC')
    .replace(/_/g, ' ')
    .toLowerCase();

const DAYS = ['mo', 'tu', 'we', 'th', 'fr', 'sa', 'su'];
const DAY_MIN = 1440;
const DAY = '(?:mo|tu|we|th|fr|sa|su|ph|sh)';
const DAY_SPAN = `${DAY}(?:\\s*-\\s*${DAY})?`;
const CLOCK = '\\d{1,2}:\\d{2}';
const TIMES = `${CLOCK}\\s*-\\s*${CLOCK}`;
/** One rule at the start of a text: optional days, then hours or "closed". */
const HOURS_RULE = new RegExp(
  `^\\s*(${DAY_SPAN}(?:\\s*,\\s*${DAY_SPAN})*)?\\s*(24/7|off|closed|${TIMES}(?:\\s*,\\s*${TIMES})*)\\s*(?:,|$)`,
);

/** Weekday numbers a day list names; holidays (PH, SH) are left out. */
function weekdays(text) {
  if (!text) return [0, 1, 2, 3, 4, 5, 6];
  const days = [];
  for (const span of text.split(',')) {
    const [from, to = from] = span
      .split('-')
      .map((day) => DAYS.indexOf(day.trim()));
    if (from < 0 || to < 0) continue;
    for (let day = from; ; day = (day + 1) % 7) {
      days.push(day);
      if (day === to) break;
    }
  }
  return days;
}

const clockMinutes = (text) => {
  const [hours, minutes] = text.split(':').map(Number);
  return hours > 48 || minutes > 59 ? NaN : hours * 60 + minutes;
};

/**
 * Whether an `opening_hours` value covers the whole week. Reads day lists and
 * clock times; a comment, a season, a fallback (`||`) or anything else it
 * does not know makes it null. Public-holiday rules are not counted.
 */
function readOpen24h(tags) {
  const text = tags.opening_hours?.trim().toLowerCase();
  if (!text) return null;
  const week = DAYS.map(() => []);
  for (const part of text.split(';')) {
    let rest = part.trim();
    let first = true;
    while (rest) {
      const rule = HOURS_RULE.exec(rest);
      if (!rule) return null;
      rest = rest.slice(rule[0].length).trim();
      const spans = [];
      if (rule[2] === '24/7') spans.push([0, DAY_MIN]);
      else if (rule[2] !== 'off' && rule[2] !== 'closed')
        for (const times of rule[2].split(',')) {
          const [from, to] = times.split('-').map(clockMinutes);
          if (!Number.isFinite(from) || !Number.isFinite(to)) return null;
          // "23:59" is how many write the end of the day.
          const end = to === DAY_MIN - 1 ? DAY_MIN : to;
          spans.push([from, end > from ? end : end + DAY_MIN]);
        }
      // After ";" a rule replaces its days; after "," it adds to them.
      for (const day of weekdays(rule[1]))
        week[day] = first ? spans : [...week[day], ...spans];
      first = false;
    }
  }
  const open = week
    .flatMap((spans, day) =>
      spans.map(([from, to]) => [from + day * DAY_MIN, to + day * DAY_MIN]),
    )
    // Sunday night runs into Monday.
    .flatMap(([from, to]) => [
      [from - 7 * DAY_MIN, to - 7 * DAY_MIN],
      [from, to],
    ])
    .sort((a, b) => a[0] - b[0]);
  let covered = 0;
  for (const [from, to] of open)
    if (from <= covered) covered = Math.max(covered, to);
  return covered >= 7 * DAY_MIN;
}

const yesNo = (tag, words) => (tags) =>
  Object.hasOwn(words, tags[tag] ?? '') ? words[tags[tag]] : null;

/** The closed value the first readable tag stands for, as a one-item list. */
const oneOf = (words) => (tags) => {
  for (const [tag, meanings] of Object.entries(words))
    for (const [value, spellings] of Object.entries(meanings))
      if (spellings.includes(tags[tag])) return [value];
  return null;
};

const words =
  (...keys) =>
  (tags) => {
    const values = keys.flatMap((key) => list(tags[key]));
    return values.length ? values : null;
  };

const COUNT = /^\d+(\.\d+)?$/;
const count =
  (...keys) =>
  (tags) => {
    const text = keys
      .map((key) => tags[key]?.trim())
      .find((value) => COUNT.test(value ?? ''));
    return text === undefined ? null : [Number(text), Number(text)];
  };

const LENGTH =
  /^([-+]?\d+(?:\.\d+)?|\d+,\d{1,2})\s*(m|metres?|meters?|ft|feet|foot)?$/i;
const FEET_INCHES = /^(\d+(?:\.\d+)?)\s*'\s*(?:(\d+(?:\.\d+)?)\s*")?$/;

/** Metres. "3 - 5", ">20" and "1.2;2.5" name no one height, so read as none. */
const metres =
  (key, { positive = true } = {}) =>
  (tags) => {
    const text = tags[key]?.trim() ?? '';
    const feet = FEET_INCHES.exec(text);
    const plain = LENGTH.exec(text);
    let value = null;
    if (feet) value = (Number(feet[1]) + Number(feet[2] || 0) / 12) * 0.3048;
    else if (plain)
      value =
        Number(plain[1].replace(',', '.')) *
        (/^f/i.test(plain[2] || '') ? 0.3048 : 1);
    return value === null || (positive && value <= 0) ? null : [value, value];
  };

/** Years either side that "~1855" may mean; the wiki gives no figure. */
const ABOUT_YEARS = 5;
const DATE =
  /^(?:j:)?(\d{4})(?:-(?:0[1-9]|1[0-2])(?:-(?:0[1-9]|[12]\d|3[01]))?)?$/;

/**
 * The first and last year a `start_date` may mean, or null. A span says only
 * that the start lies somewhere inside it.
 * @returns {[number, number]|null}
 */
function yearSpan(value) {
  const text = String(value ?? '')
    .trim()
    .toLowerCase();
  const ends = text.split('..');
  if (ends.length === 2) {
    const [from, to] = ends.map(yearSpan);
    return from && to && from[0] <= to[1] ? [from[0], to[1]] : null;
  }
  if (text.startsWith('~')) {
    const span = yearSpan(text.slice(1));
    return span && [span[0] - ABOUT_YEARS, span[1] + ABOUT_YEARS];
  }
  const qualified = /^(before|after|early|mid|late)\s+(.+)$/.exec(text);
  if (qualified) {
    const span = yearSpan(qualified[2]);
    if (!span) return null;
    if (qualified[1] === 'after') return [span[0], Infinity];
    // "before 1910-06-01" can still be 1910; "before 1910" cannot.
    if (qualified[1] === 'before')
      return [-Infinity, span[0] - (qualified[2].includes('-') ? 0 : 1)];
    return span;
  }
  const date = DATE.exec(text);
  if (date) return [Number(date[1]), Number(date[1])];
  const decade = /^(\d{3}0)s$/.exec(text);
  if (decade) return [Number(decade[1]), Number(decade[1]) + 9];
  const century = /^c(\d{1,2})$/.exec(text);
  if (century)
    return [(Number(century[1]) - 1) * 100 + 1, Number(century[1]) * 100];
  const bc = /^(\d{1,4}) bce?$/.exec(text);
  return bc ? [-Number(bc[1]), -Number(bc[1])] : null;
}

/**
 * field → { type (manifest shorthand: f flag, t text, n number), unit, tags,
 *   noun, read, values (a closed set), phrases (flags: [yes, no]) }.
 * `read(tags)` answers a boolean, a list of texts or a [least, most] span.
 */
const FACTS = {
  open24h: {
    type: 'f',
    tags: ['opening_hours'],
    noun: 'opening hours',
    phrases: ['open 24 hours', 'not open 24 hours'],
    read: readOpen24h,
  },
  emergency: {
    type: 'f',
    tags: ['emergency'],
    noun: 'emergency department',
    phrases: [
      'with an emergency department',
      'without an emergency department',
    ],
    read: yesNo('emergency', { yes: true, designated: true, no: false }),
  },
  fee: {
    type: 'f',
    tags: ['fee'],
    noun: 'fee',
    phrases: ['charging a fee', 'free'],
    read: yesNo('fee', { yes: true, no: false, donation: false }),
  },
  wheelchair: {
    type: 't',
    tags: ['wheelchair'],
    noun: 'wheelchair access',
    values: ['yes', 'limited', 'no'],
    read: oneOf({
      wheelchair: {
        yes: ['yes', 'designated'],
        limited: ['limited'],
        no: ['no'],
      },
    }),
  },
  access: {
    type: 't',
    tags: ['access'],
    noun: 'access',
    values: ['public', 'customers', 'private'],
    read: oneOf({
      access: {
        public: ['yes', 'permissive', 'public'],
        customers: ['customers'],
        private: ['private', 'no', 'permit'],
      },
    }),
  },
  // Who runs the place; who owns it only where that is not mapped.
  sector: {
    type: 't',
    tags: ['operator:type', 'ownership'],
    noun: 'operator type',
    values: ['public', 'private', 'other'],
    read: oneOf({
      'operator:type': {
        public: ['public', 'government', 'council', 'military'],
        private: ['private', 'business', 'private_non_profit'],
        other: [
          'community',
          'consortium',
          'cooperative',
          'ngo',
          'religious',
          'charitable',
          'association',
        ],
      },
      ownership: {
        public: [
          'public',
          'government',
          'national',
          'state',
          'county',
          'municipal',
          'public_nonprofit',
        ],
        private: ['private', 'private_nonprofit', 'individual'],
        other: ['community', 'conservation_organization', 'land_trust'],
      },
    }),
  },
  name: {
    type: 't',
    tags: ['name', 'name:en', 'alt_name'],
    noun: 'name',
  },
  operator: { type: 't', tags: ['operator', 'brand'], noun: 'operator' },
  religion: { type: 't', tags: ['religion'], noun: 'religion' },
  denomination: { type: 't', tags: ['denomination'], noun: 'denomination' },
  cuisine: { type: 't', tags: ['cuisine'], noun: 'cuisine' },
  sport: { type: 't', tags: ['sport'], noun: 'sport' },
  capacity: {
    type: 'n',
    tags: ['capacity'],
    noun: 'capacity',
    read: count('capacity'),
  },
  beds: {
    type: 'n',
    tags: ['beds', 'capacity:beds'],
    noun: 'beds',
    read: count('beds', 'capacity:beds'),
  },
  rooms: { type: 'n', tags: ['rooms'], noun: 'rooms', read: count('rooms') },
  floors: {
    type: 'n',
    tags: ['building:levels'],
    noun: 'floors',
    read: count('building:levels'),
  },
  heightM: {
    type: 'n',
    unit: 'm',
    tags: ['height'],
    noun: 'height',
    read: metres('height'),
  },
  elevationM: {
    type: 'n',
    unit: 'm',
    tags: ['ele'],
    noun: 'elevation',
    read: metres('ele', { positive: false }),
  },
  startYear: {
    type: 'n',
    tags: ['start_date'],
    noun: 'start year',
    read: (tags) => yearSpan(tags.start_date),
  },
};
for (const fact of Object.values(FACTS)) fact.read ??= words(...fact.tags);

/** Every property a condition may name. */
export const OSM_FACT_IDS = Object.freeze(Object.keys(FACTS));

/** The numeric properties a result may be ordered by. */
export const OSM_NUMERIC_FACT_IDS = Object.freeze(
  OSM_FACT_IDS.filter((id) => FACTS[id].type === 'n'),
);

/** Every tag the properties are read from. */
export const OSM_FACT_TAGS = Object.freeze([
  ...new Set(Object.values(FACTS).flatMap((fact) => fact.tags)),
]);

/** Property → voice manifest field spec ([type, unit]). */
export const OSM_FACT_FIELDS = Object.freeze(
  Object.fromEntries(
    Object.entries(FACTS).map(([id, { type, unit }]) => [
      id,
      unit ? [type, unit] : [type],
    ]),
  ),
);

/** What a property is called in an answer ("opening hours"). */
export const osmFactLabel = (id) => FACTS[id].noun;

/** "120 m", "1887": a numeric property's value in an answer. */
export const osmFactText = (id, value) =>
  `${Math.round(value * 10) / 10}${FACTS[id].unit ? ` ${FACTS[id].unit}` : ''}`;

/**
 * What a place's tags say about a property. A site mapped twice has two tag
 * sets: the first that says anything answers.
 */
function readFact(id, tags = {}) {
  for (const one of [tags].flat()) {
    const got = FACTS[id].read(one);
    if (got !== null) return got;
  }
  return null;
}

/**
 * A property as one plain value for a record: a boolean, a text, or a number.
 * Null when unknown, and for a span of years, which is no one year.
 */
export function osmFactValue(id, tags) {
  const got = readFact(id, tags);
  if (got === null || FACTS[id].type === 'f') return got;
  if (FACTS[id].type === 't') return got.join('; ');
  return got[0] === got[1] ? got[0] : null;
}

/** The number a numeric property sorts by: the middle of a span of years. */
export function osmFactOrder(id, tags) {
  const got = readFact(id, tags);
  const middle = got && (got[0] + got[1]) / 2;
  return Number.isFinite(middle) ? middle : null;
}

const OPS = Object.freeze({
  f: ['eq', 'neq'],
  t: ['eq', 'neq', 'contains'],
  n: ['gt', 'gte', 'lt', 'lte', 'eq', 'neq'],
});
const FLAG_WORDS = Object.freeze({
  true: true,
  yes: true,
  false: false,
  no: false,
});
const MAX_ALTERNATIVES = 16;

/** A condition's value in its field's type, or undefined when it is not one. */
function conditionValue(field, value) {
  const { type, values } = FACTS[field];
  if (type === 'f') {
    const word = String(value).toLowerCase();
    return Object.hasOwn(FLAG_WORDS, word) ? FLAG_WORDS[word] : undefined;
  }
  if (type === 'n') {
    if (field === 'startYear' && typeof value === 'string') {
      const span = yearSpan(value);
      return span && span[0] === span[1] ? span[0] : undefined;
    }
    const number = typeof value === 'string' && !value.trim() ? NaN : value;
    return ['string', 'number'].includes(typeof number) &&
      Number.isFinite(Number(number))
      ? Number(number)
      : undefined;
  }
  const texts = (Array.isArray(value) ? value : [value]).map((one) =>
    fold(
      typeof one === 'boolean' ? (one ? 'yes' : 'no') : (one ?? ''),
    ).trimStart(),
  );
  const usable =
    texts.length &&
    texts.length <= MAX_ALTERNATIVES &&
    texts.every((text) => text.trim() && (!values || values.includes(text)));
  return usable ? texts : undefined;
}

/**
 * Check one `{field, op, value}`.
 * @param {{field: string, op: string, value: *}} input A text value may be a
 *   list of alternatives.
 * @returns {{condition: {field: string, op: string, value: *}}|{error: string}}
 */
export function normalizeOsmCondition(input) {
  const { field, op, value } = input || {};
  if (!Object.hasOwn(FACTS, String(field)))
    return {
      error: `No property "${field}". Possible: ${OSM_FACT_IDS.join(', ')}.`,
    };
  const { type, values } = FACTS[field];
  if (!OPS[type].includes(op))
    return { error: `${field} takes ${OPS[type].join(', ')}, not "${op}".` };
  const typed = conditionValue(field, value);
  if (typed === undefined) {
    const wanted = values
      ? values.join(', ')
      : { f: 'true or false', n: 'a number', t: 'a text' }[type];
    return { error: `${field} needs ${wanted}, not "${value}".` };
  }
  return { condition: { field, op, value: typed } };
}

/** Whether a number known to lie in [low, high] passes; null when it may. */
function spanPasses(op, [low, high], value) {
  const decide = (yes, no) => (yes ? true : no ? false : null);
  switch (op) {
    case 'gt':
      return decide(low > value, high <= value);
    case 'gte':
      return decide(low >= value, high < value);
    case 'lt':
      return decide(high < value, low >= value);
    case 'lte':
      return decide(high <= value, low > value);
    default:
      return decide(
        low === value && high === value,
        value < low || value > high,
      );
  }
}

/**
 * Whether a place meets a condition: true, false, or null when its tags do
 * not say.
 * @param {{field: string, op: string, value: *}} condition From
 *   {@link normalizeOsmCondition}.
 * @param {object|object[]} tags The place's OpenStreetMap tags, or those of
 *   each of its mappings, first one first.
 * @returns {boolean|null}
 */
export function osmConditionHolds({ field, op, value }, tags) {
  const got = readFact(field, tags);
  if (got === null) return null;
  let held;
  if (FACTS[field].type === 'f') held = got === value;
  else if (FACTS[field].type === 'n') held = spanPasses(op, got, value);
  else {
    const texts = got.map(fold);
    held = value.some((wanted) =>
      texts.some((text) =>
        op === 'contains' ? text.includes(wanted) : text === wanted.trim(),
      ),
    );
  }
  return op === 'neq' && held !== null ? !held : held;
}

const OP_WORDS = Object.freeze({
  gt: 'above',
  gte: 'at least',
  lt: 'below',
  lte: 'at most',
  eq: 'is',
  neq: 'is not',
  contains: 'contains',
});
const YEAR_WORDS = Object.freeze({
  gt: 'after',
  gte: 'from',
  lt: 'before',
  lte: 'up to',
});

/** A condition in words, for the answer: "open 24 hours", "height above 100 m". */
export function describeOsmCondition({ field, op, value }) {
  const { type, noun, phrases } = FACTS[field];
  if (phrases) return phrases[value === (op === 'eq') ? 0 : 1];
  const word = (field === 'startYear' && YEAR_WORDS[op]) || OP_WORDS[op];
  const shown =
    type === 'n'
      ? osmFactText(field, value)
      : value.map((text) => text.trim()).join(' or ');
  return `${noun} ${word} ${shown}`;
}
