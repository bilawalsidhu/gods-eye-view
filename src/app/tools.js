import { createDataLibrary } from '../library/controller.js';
import { flyToLibraryExtent } from '../library/camera.js';
import { createLibraryBrowser } from '../ui/libraryBrowser.js';
import { useDataLibraryStore } from '../ui/stores/dataLibrary.js';
import { createApplicationToolsCore } from './toolsCore.js';
import { mountAgentConsole } from '../agent/agentConsole.js';
import { bindDockChatSettings } from '../agent/dockChatSettings.js';

const DEFAULT_DATA_LIBRARY_FACTORIES = Object.freeze({
  createDataLibrary,
  flyToLibraryExtent,
  createLibraryBrowser,
  useDataLibraryStore,
});

/**
 * Attach scene tools, rendering listeners, Data Library (unless `library: false`)
 * and the application debug handle.
 *
 * Callers that disable the Data Library and want bundlers to exclude its
 * modules (and Parquet reader) completely may import
 * `createApplicationToolsCore` from `./toolsCore.js` instead.
 */
export function createApplicationTools(options) {
  return createApplicationToolsCore({
    ...options,
    createChatSettings: options?.createChatSettings ?? bindDockChatSettings,
    mountTypedAgent: options?.mountTypedAgent ?? mountAgentConsole,
    dataLibraryFactories:
      options?.dataLibraryFactories ?? DEFAULT_DATA_LIBRARY_FACTORIES,
  });
}
