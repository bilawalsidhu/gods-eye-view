import { createConfiguredSession } from '../voice/configuredSession.js';
import { createAssetDirectorySource } from '../director/packs/source.js';
import { createApplicationTools } from '../app/tools.js';
import { startStandaloneChrome } from './startupChrome.js';
import { loadToolCatalog, loadWorkflowCatalog } from './toolCatalog.js';
export function createStandaloneTools(options) {
  return createApplicationTools({
    startChrome: startStandaloneChrome,
    sceneDataPacks: {
      sources: {
        assets: createAssetDirectorySource({
          // A panel names the app's address; see src/tools/globePanel.js.
          baseUrl: new URL(
            '/scene-assets/',
            globalThis.GEV_APP_BASE_URL ?? document.baseURI,
          ).href,
        }),
      },
    },
    workflowCatalog: loadWorkflowCatalog,
    ...options,
    voice: {
      ...(import.meta.env?.GEV_LOCAL_AI
        ? { createSession: createConfiguredSession }
        : { supportedProviders: ['openai', 'gemini'] }),
      panel: true,
      toolCatalog: loadToolCatalog,
      ...options?.voice,
    },
  });
}
