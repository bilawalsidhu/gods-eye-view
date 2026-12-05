import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const stylesheet = (name) =>
  readFileSync(new URL(name, import.meta.url), 'utf8').replace(
    /\/\*[\s\S]*?\*\//g,
    '',
  );
const kit = stylesheet('./kit.css');

test("an icon's glyph stays in its box under a page-wide jQuery UI .ui-icon rule", () => {
  const rule = kit.match(/\.ui-icon\.ui-icon\s*\{([^}]*)\}/);
  assert.ok(rule, 'a doubled class outranks a single-class .ui-icon rule');
  for (const declaration of [
    /margin-top:\s*0/,
    /text-indent:\s*0/,
    /overflow:\s*visible/,
    /background-image:\s*none/,
    /width:\s*auto/,
    /height:\s*auto/,
  ])
    assert.match(rule[1], declaration);
});

test("the close-up map's theme button keeps its glyph centred under a jQuery UI .ui-button rule", () => {
  const rule = stylesheet('./entity-card.css').match(
    /\.close-up-map__theme\s*\{([^}]*)\}/,
  );
  assert.ok(rule);
  assert.match(rule[1], /padding:\s*0/);
});
