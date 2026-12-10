import test from 'node:test';
import assert from 'node:assert/strict';

test('installation-name helpers are exported through the package', async () => {
  const exported = await import('@gods-eye-view/core/data/installation-names');
  const site = { name: 'Hotel Kazimierz II', localNames: {} };
  assert.equal(
    exported.installationShownName(site, 'en'),
    'Hotel Kazimierz II',
  );
  assert.ok(exported.installationNameLanguages.includes('en'));
});
