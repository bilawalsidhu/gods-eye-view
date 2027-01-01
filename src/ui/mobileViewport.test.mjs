import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';
import {
  ASSISTANT_SHEET_MEDIA_QUERY,
  MOBILE_SHELL_MEDIA_QUERY,
} from './panelRailGeometry.js';

test('phone shell query bounds short screens without changing tablet or desktop eligibility', () => {
  assert.equal(
    MOBILE_SHELL_MEDIA_QUERY,
    '(max-width: 720px), (max-width: 1023px) and (max-height: 520px) and (pointer: coarse)',
  );
});

test('shell and both rail engines consume the same phone query', () => {
  for (const file of [
    'mobileShell.js',
    'leftPanelRail.js',
    'rightPanelRail.js',
  ]) {
    const source = readFileSync(new URL(file, import.meta.url), 'utf8');
    assert.match(
      source,
      /import \{[^}]*MOBILE_SHELL_MEDIA_QUERY[^}]*\} from '(?:\.\/|\.\.\/ui\/)panelRailGeometry\.js'/,
    );
    assert.match(source, /matchMedia(?:\?\.)?\(MOBILE_SHELL_MEDIA_QUERY\)/);
    assert.doesNotMatch(source, /matchMedia(?:\?\.)?\(['"`]\(max-width:/);
  }
});

test('the assistant sheet keeps the chat breakpoint and the shell short-landscape clause', () => {
  assert.equal(
    ASSISTANT_SHEET_MEDIA_QUERY,
    '(max-width: 719.98px), (max-width: 1023px) and (max-height: 520px) and (pointer: coarse)',
  );
  const source = readFileSync(
    new URL('../voice/panelLayout.js', import.meta.url),
    'utf8',
  );
  assert.match(
    source,
    /import \{[^}]*ASSISTANT_SHEET_MEDIA_QUERY[^}]*\} from '\.\.\/ui\/panelRailGeometry\.js'/,
  );
  assert.match(source, /matchMedia(?:\?\.)?\(ASSISTANT_SHEET_MEDIA_QUERY\)/);
  assert.doesNotMatch(source, /matchMedia(?:\?\.)?\(['"`]\(max-width:/);
});
