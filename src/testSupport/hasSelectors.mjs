// Finds the `:has()` rules Chrome is slow with. A rule such as
// `.row:has(:disabled) > :not(.switch)` or `.field:has(.gear) > span` styles
// an element by what another one holds. When anything is added to the page, a
// line of text included, Chrome looks up which elements such rules may have
// changed by the id, class or attribute their last part names. One that names
// none stands for every element, or every `span`, on the page, and all of
// them are styled again.

/** Tags so few of on a page that a last part may name them alone. */
const RARE_TAGS = new Set(['canvas', 'select']);

const HAS = /:has\(/i;

/** `text` split at `at` (a pattern for one character), outside brackets. */
function splitOutside(text, at) {
  const out = [''];
  let depth = 0;
  for (const char of text) {
    if (char === '(' || char === '[') depth += 1;
    else if (char === ')' || char === ']') depth -= 1;
    if (depth === 0 && at.test(char)) out.push('');
    else out[out.length - 1] += char;
  }
  return out.map((part) => part.trim()).filter(Boolean);
}

/** `compound` without its functional pseudo-classes, and those as `[name, argument]`. */
function parts(compound) {
  const functions = [];
  let plain = compound;
  for (;;) {
    const open = /::?([\w-]+)\(/.exec(plain);
    if (!open) return { plain, functions };
    const from = open.index + open[0].length;
    let end = from;
    for (let depth = 1; depth > 0 && end < plain.length; end += 1) {
      if (plain[end] === '(') depth += 1;
      if (plain[end] === ')') depth -= 1;
    }
    functions.push([open[1].toLowerCase(), plain.slice(from, end - 1)]);
    plain = plain.slice(0, open.index) + plain.slice(end);
  }
}

const compoundsOf = (selector) => splitOutside(selector, /[\s>+~]/);

/** Whether `compound` names an id, a class, an attribute or a rare tag. */
function named(compound = '') {
  const { plain, functions } = parts(compound);
  if (/[.#[]/.test(plain)) return true;
  const tag = /^[a-z][\w-]*/i.exec(plain)?.[0];
  if (tag) return RARE_TAGS.has(tag.toLowerCase());
  return functions.some(
    ([name, argument]) =>
      // Vue's `:deep(x)` and `:global(x)` are written to the page as `x`.
      ['is', 'where', 'deep', 'global'].includes(name) &&
      splitOutside(argument, /,/).every((one) =>
        named(compoundsOf(one).at(-1)),
      ),
  );
}

/** Whether a `:has()` stands before a last part that names nothing. */
function isSlow(selector) {
  const compounds = compoundsOf(selector);
  const last = compounds.at(-1);
  if (named(last)) return false;
  return (
    compounds.slice(0, -1).some((one) => HAS.test(one)) ||
    parts(last ?? '').functions.some(
      ([name, argument]) =>
        ['is', 'where', 'not', 'deep', 'global'].includes(name) &&
        splitOutside(argument, /,/).some(isSlow),
    )
  );
}

/**
 * What of a parent decides whether a rule nested in it is slow, as a short
 * selector. There are eight of them, so rules nested in long lists stay few.
 */
function standIn(selector) {
  const compounds = compoundsOf(selector);
  const last = compounds.pop();
  return (
    (compounds.some((one) => HAS.test(one)) ? '.p:has(.q) ' : '') +
    (named(last) ? '.p' : '*') +
    (HAS.test(last) ? ':has(.q)' : '')
  );
}

/**
 * The selectors in `css` with a `:has()` before their last part, whose last
 * part names nothing Chrome can look up. One in a nested rule comes after the
 * rules it is in, as `.row:has(.on) { > span`.
 * @param {string} css
 * @returns {string[]}
 */
export function slowHasSelectors(css) {
  const slow = [];
  const parents = [{ path: '', standIns: null }];
  let text = '';
  // Comments go, and so does what quotes and backslashes hold: none of it is
  // a name, a bracket or the end of a rule.
  const bare = css.replace(
    /\\[\s\S]|"(?:\\[\s\S]|[^"\\])*"|'(?:\\[\s\S]|[^'\\])*'|\/\*[\s\S]*?\*\//g,
    (match) => ({ '/': '', '\\': '_' })[match[0]] ?? '""',
  );
  for (const char of bare) {
    if (char === '{') {
      const { path, standIns } = parents.at(-1);
      const rule = text.trim().replace(/\s+/g, ' ');
      if (rule.startsWith('@')) parents.push({ path, standIns });
      else {
        const own = new Set();
        for (const one of splitOutside(rule, /,/)) {
          const selector = /^:global\((.*)\)$/.exec(one)?.[1] ?? one;
          const full = (standIns ?? ['']).map((parent) =>
            standIns && selector.includes('&')
              ? selector.replaceAll('&', parent)
              : `${parent} ${selector}`,
          );
          if (full.some(isSlow)) slow.push(path + selector);
          for (const each of full) own.add(standIn(each));
        }
        parents.push({ path: `${path}${rule} { `, standIns: [...own] });
      }
    }
    if (char === '}' && parents.length > 1) parents.pop();
    text = /[{};]/.test(char) ? '' : text + char;
  }
  return slow;
}

/** The styles of a stylesheet or a `.vue` file's `<style>` blocks. */
export const stylesOf = (file, text) =>
  file.endsWith('.vue')
    ? [...text.matchAll(/^<style[^>]*>([\s\S]*?)^<\/style>/gm)]
        .map((match) => match[1])
        .join('\n')
    : text;
