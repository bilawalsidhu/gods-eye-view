import test from 'node:test';
import assert from 'node:assert/strict';
import {
  createCyberSonarSampler,
  readCyberSonarSettings,
} from './cyberSonar.js';
import {
  CyberSonarSample,
  cyberSonarAt,
  cyberSonarLabel,
  cyberSonarSampleInto,
} from './cyberSonarSample.js';

const root = (dataset = {}) => ({ dataset });

test('the pure sample lights every point as the sampler does', () => {
  const sample = new CyberSonarSample();
  for (const dataset of [
    {},
    { cyberSonarOpacity: '50', cyberSonarSector: '40', cyberSonarRange: '80' },
  ]) {
    for (const now of [0, 1234, 4_999.5]) {
      const sampler = createCyberSonarSampler(1000, 800, now, root(dataset));
      cyberSonarSampleInto(
        sample,
        readCyberSonarSettings(root(dataset)),
        1000,
        800,
        now,
      );
      assert.equal(sample.floor, sampler.floor);
      assert.equal(sample.neutral, sampler.neutral);
      for (let x = -50; x <= 1050; x += 37)
        for (let y = -50; y <= 850; y += 41)
          assert.equal(cyberSonarAt(sample, x, y), sampler.at(x, y));
      assert.equal(cyberSonarAt(sample, Number.NaN, 5), 1);
      assert.equal(cyberSonarLabel(0.4), sampler.label(0.4));
    }
  }
});

test('a map with no area leaves every point lit', () => {
  const sample = cyberSonarSampleInto(
    new CyberSonarSample(),
    readCyberSonarSettings(root()),
    0,
    800,
    0,
  );
  assert.equal(cyberSonarAt(sample, 10, 10), 1);
});
