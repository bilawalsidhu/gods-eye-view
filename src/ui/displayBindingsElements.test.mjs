import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

/**
 * The Display panel's controls are bound from an `elements` map the shell
 * builds by hand, and the panel's own map names the fields it reads. A field
 * added on one side only binds `undefined`, and `bindDisplayControls` skips a
 * missing element without a word — the control renders and does nothing. The
 * `HUD windows` RESET button shipped that way. These tests compare the two
 * lists so the next such omission fails here instead of in a browser.
 */

const source = (path) => readFileSync(new URL(path, import.meta.url), 'utf8');

/** The text inside the first `{…}` that follows `marker`, braces matched. */
function objectBody(text, marker) {
  const at = text.indexOf(marker);
  assert.notEqual(at, -1, `${marker} is no longer in this file`);
  const open = text.indexOf('{', at + marker.length);
  let depth = 0;
  for (let index = open; index < text.length; index += 1) {
    if (text[index] === '{') depth += 1;
    else if (text[index] === '}') {
      depth -= 1;
      if (depth === 0) return text.slice(open + 1, index);
    }
  }
  throw new Error(`unterminated object after ${marker}`);
}

/** The keys of an object literal, ignoring the entries nested inside it. */
function topLevelKeys(body) {
  const parts = [];
  let depth = 0;
  let current = '';
  for (const character of body) {
    if (character === '{' || character === '[' || character === '(') depth += 1;
    else if (character === '}' || character === ']' || character === ')')
      depth -= 1;
    if (character === ',' && depth === 0) {
      parts.push(current);
      current = '';
      continue;
    }
    current += character;
  }
  parts.push(current);
  return parts
    .map((part) => part.trim().match(/^([A-Za-z_$][\w$]*)\s*:/)?.[1])
    .filter(Boolean);
}

const shell = source('./applicationShell.js');
const bindings = source('./displayBindings.js');

/** What `new DisplayBindings({…})` actually hands over (`elements` only). */
const handedOver = new Set(
  topLevelKeys(
    objectBody(objectBody(shell, 'new DisplayBindings('), 'elements:'),
  ),
);

/** The shell fields `bindDisplayControls({…})` reads out of that handover. */
const readByPanel = [
  ...new Set(
    [
      ...objectBody(
        objectBody(bindings, 'bindDisplayControls('),
        'elements:',
      ).matchAll(/this\.(_[A-Za-z0-9_$]+)/g),
    ].map((match) => match[1]),
  ),
];

/**
 * Fields DisplayBindings resolves from `readState()` through a getter rather
 * than from the handover: those are already live without an `elements` entry.
 */
const fromState = new Set(
  [...bindings.matchAll(/get\s+(_[A-Za-z0-9_$]+)\s*\(\s*\)/g)].map(
    (match) => match[1],
  ),
);

test('the shell hands over every element the Display panel binds', () => {
  const missing = readByPanel.filter(
    (field) => !handedOver.has(field) && !fromState.has(field),
  );
  assert.deepEqual(
    missing,
    [],
    `DisplayBindings reads ${missing.join(', ')} but the shell does not pass ` +
      'it: bindDisplayControls skips a missing element, so its control stays inert',
  );
});

test('the HUD window RESET button is one of the bound controls', () => {
  assert.equal(
    readByPanel.includes('_hudWindowsReset'),
    true,
    'the DISPLAY panel no longer binds the HUD window reset element',
  );
});

test('the RESET control reaches the HUD reset that the drag module owns', () => {
  assert.match(
    bindings,
    /resetHudWindows:\s*\(\)\s*=>\s*this\.hud\?\.resetWindowOffsets\?\.\(\)/,
    'resetHudWindows must call Hud.resetWindowOffsets(), not a copy of the reset',
  );
});
