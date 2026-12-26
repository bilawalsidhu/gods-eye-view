import { realpathSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

/** Resolve the explicit CLI project directory, defaulting to the tool's repository. */
export function projectRoot(moduleUrl, environment = process.env) {
  return path.resolve(
    environment.GEV_PROJECT_ROOT ||
      path.join(path.dirname(fileURLToPath(moduleUrl)), '..'),
  );
}

/**
 * Whether the module at `moduleUrl` is the script node was asked to run.
 * Compares real paths: through a symlinked checkout (a junction on Windows)
 * node names the script by a path other than the module's own real one.
 */
export function isMainModule(moduleUrl, invokedPath = process.argv[1]) {
  if (!invokedPath) return false;
  const modulePath = fileURLToPath(moduleUrl);
  try {
    return realpathSync(path.resolve(invokedPath)) === realpathSync(modulePath);
  } catch {
    return path.resolve(invokedPath) === modulePath;
  }
}
