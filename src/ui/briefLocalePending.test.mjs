import '../testSupport/registerDom.mjs';
import test from 'node:test';
import assert from 'node:assert/strict';
import { setLocale } from '../i18n/index.js';
import { createBriefState } from './cockpitBriefPages.js';
import {
  maybeRefreshRegionalBrief,
  publishBriefView,
  relocalizeBrief,
  renderRegionalBrief,
  renderRegionalBriefStatus,
  showBriefPage,
} from './cockpitBriefing.js';

const settle = () => new Promise((resolve) => setTimeout(resolve, 0));

test('a language change cancels the brief asked in the old language and asks in the new one', async (t) => {
  t.after(() => setLocale('en'));
  const asked = [];
  const pending = [];
  const owner = {
    destroyed: false,
    briefPageIndex: 0,
    briefAutoRotateEnabled: false,
    briefLiveOffered: false,
    brief: createBriefState(),
    publishBrief() {},
    publishBriefView,
    showBriefPage,
    scheduleContextLayout() {},
    startBriefRotation() {},
    stopBriefRotation() {},
    active: true,
    regionalBriefSubjectId: null,
    regionalBriefAbort: null,
    regionalBriefRequestToken: 0,
    regionalBriefFetchedAt: 0,
    regionalBrief: null,
    renderRegionalBrief,
    renderRegionalBriefStatus,
    relocalizeBrief,
    services: {
      weatherCodeLabel: () => 'RAIN',
      regionalDistanceM: () => 0,
      fetchRegionalBrief: (_lat, _lon, options) => {
        asked.push(options.language);
        return new Promise((resolve) =>
          pending.push({ resolve, signal: options.signal }),
        );
      },
    },
  };
  const info = { latitude: 30.25, longitude: -97.75, icao24: 'abc123' };
  owner.lastSubjectInfo = info;
  maybeRefreshRegionalBrief.call(owner, info);
  await setLocale('sv');
  relocalizeBrief.call(owner);
  // The update the controller forces after a language change (in orbital mode
  // the next one is 60 s away).
  maybeRefreshRegionalBrief.call(owner, info);
  assert.deepEqual(asked, ['en', 'sv']);
  assert.equal(pending[0].signal.aborted, true);
  // A late answer in the old language changes nothing.
  pending[0].resolve({
    status: 'ready',
    newsStatus: 'empty',
    articles: [],
    place: { label: 'English place' },
  });
  await settle();
  assert.notEqual(owner.brief.local.place, 'ENGLISH PLACE');
  pending[1].resolve({
    status: 'ready',
    newsStatus: 'empty',
    articles: [],
    place: { label: 'Svensk plats' },
  });
  await settle();
  assert.equal(owner.brief.local.place, 'SVENSK PLATS');
});
