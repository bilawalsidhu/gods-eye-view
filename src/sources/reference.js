import { createBundledCableSource } from '../layers/submarineCables/bundledSource.js';
import { createReferenceSourcesCore } from './referenceCore.js';

/** Construct the existing reference feeds independently of application setup. */
export function createReferenceSources({ cables } = {}) {
  return createReferenceSourcesCore({
    cables: cables ?? createBundledCableSource(),
  });
}
