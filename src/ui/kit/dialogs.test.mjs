// Every modal dialog in a Vue view is a UiDialog: no SFC template hand-writes
// `<dialog>`. Panels drawn as `role="dialog"` (key setup, the welcome
// launcher, the CCTV popup, Story Explore's filter, the credits, the Omnibar
// guide's callout) and the render failure's `alertdialog` are other
// controls. Core's four dialogs (Data Library, key setup, data attribution and
// the welcome) wear the kit's one frame, whichever element they are.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SRC_ROOT = fileURLToPath(new URL('../../', import.meta.url));
const REPO_ROOT = path.resolve(SRC_ROOT, '..');
const KIT = 'src/ui/kit/UiDialog.vue';

/** Every SFC under src. */
function sfcFiles(directory = SRC_ROOT) {
  const files = [];
  for (const entry of readdirSync(directory, { withFileTypes: true })) {
    const absolute = path.join(directory, entry.name);
    if (entry.isDirectory()) files.push(...sfcFiles(absolute));
    else if (entry.isFile() && entry.name.endsWith('.vue'))
      files.push(absolute);
  }
  return files.sort();
}

/** The template block: everything outside script and style. */
function template(source) {
  return source.replace(/<(script|style)\b[\s\S]*?<\/\1\s*>/g, '');
}

// An opening tag's attributes, quoted values may hold `>` (`() => x`).
const ATTRS = String.raw`(?:[^>"']|"[^"]*"|'[^']*')*`;
const HAND_WRITTEN_DIALOG = new RegExp(String.raw`<dialog\b${ATTRS}>`, 'gi');

/** Hand-written dialogs in an SFC's template. */
function handWrittenDialogs(source) {
  return [...template(source).matchAll(HAND_WRITTEN_DIALOG)].map((m) =>
    m[0].replace(/\s+/g, ' '),
  );
}

test('the scan finds each hand-written dialog', () => {
  for (const markup of [
    '<template><dialog id="x" @cancel.prevent="on"><p /></dialog></template>',
    '<template><dialog\n  :open="a > b"\n  class="x"\n>…</dialog></template>',
  ])
    assert.equal(handWrittenDialogs(markup).length, 1, markup);
  for (const markup of [
    '<template><UiDialog :open="on" @dismiss="off"><p /></UiDialog></template>',
    '<template><div role="dialog" aria-modal="true" /></template>',
    "<script>const html = '<dialog open>';</script><template><p /></template>",
  ])
    assert.equal(handWrittenDialogs(markup).length, 0, markup);
});

test('no SFC hand-writes a dialog; each is a UiDialog', () => {
  const found = [];
  for (const file of sfcFiles()) {
    const relative = path.relative(REPO_ROOT, file).split(path.sep).join('/');
    if (relative === KIT) continue;
    for (const markup of handWrittenDialogs(readFileSync(file, 'utf8')))
      found.push(`${relative}: ${markup}`);
  }
  assert.deepEqual(found, []);
});

// The dialogs that share the kit's frame (dialog.css), and whether each has
// a footer.
const FRAMED = [
  ['src/ui/views/panels/DataLibraryDialog.vue', { footer: false }],
  ['src/ui/views/ProviderSettingsView.vue', { footer: true }],
  ['src/ui/credits/CreditsView.vue', { footer: false }],
  ['src/ui/views/WelcomeView.vue', { footer: true }],
];

test('Core’s four dialogs share one frame, header, close button and footer', () => {
  for (const [file, { footer }] of FRAMED) {
    const markup = template(readFileSync(path.join(REPO_ROOT, file), 'utf8'));
    const count = (pattern) => (markup.match(pattern) ?? []).length;
    assert.equal(count(/class="ui-dialog-frame\b/g), 1, `${file}: the border`);
    assert.equal(count(/<UiDialogHeader\b/g), 1, `${file}: the header`);
    // The header draws the title and the one close button; none is its own.
    assert.equal(count(/<UiCloseButton\b/g), 0, `${file}: no own close`);
    assert.equal(count(/<h2\b/g), 0, `${file}: no own title`);
    assert.equal(
      count(/class="ui-dialog-footer\b/g),
      footer ? 1 : 0,
      `${file}: the footer`,
    );
    // The main action is the kit's primary button (looks.test.mjs): one in
    // a dialog with a footer, and in that footer; none anywhere else, and no
    // class that would draw one.
    const primary =
      /<UiButton\b(?:[^>"']|"[^"]*"|'[^']*')*\svariant="primary"/g;
    assert.equal(count(primary), footer ? 1 : 0, `${file}: one main action`);
    assert.equal(count(/ui-dialog-action/g), 0, `${file}: no action class`);
    if (footer)
      assert.ok(
        markup.search(primary) > markup.indexOf('class="ui-dialog-footer'),
        `${file}: the main action is in the footer`,
      );
  }
});

test('the dialog header draws the kit’s one close button, as it is', () => {
  const header = template(
    readFileSync(path.join(REPO_ROOT, 'src/ui/kit/UiDialogHeader.vue'), 'utf8'),
  );
  const [close] = header.match(/<UiCloseButton\b(?:[^>"']|"[^"]*"|'[^']*')*>/);
  assert.match(close, /class="ui-dialog-close"/);
  assert.doesNotMatch(close, /\s:?(?:size|variant|glyph|bare)\b/);
});
