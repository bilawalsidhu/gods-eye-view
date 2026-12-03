import test from 'node:test';
import assert from 'node:assert/strict';
import {
  contextSearchOpen,
  contextSearchText,
  matchesMissionSearch,
} from './contextSearch.js';

test('mission search works when passed as an array predicate', () => {
  contextSearchOpen.value = true;
  contextSearchText.value = 'zzz-no-such-mission';
  const entries = [
    { label: 'Falcon 9', name: 'Starlink 10-1', provider: 'SpaceX' },
  ];
  // ViewContext.vue searchStatus: missions.roster.entries.some(matchesMissionSearch)
  assert.equal(entries.some(matchesMissionSearch), false);
  contextSearchOpen.value = false;
  contextSearchText.value = '';
});
