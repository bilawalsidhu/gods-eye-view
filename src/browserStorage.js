/** The page's localStorage, or null where it is absent or access throws. */
export function browserStorage() {
  try {
    return globalThis.localStorage ?? null;
  } catch {
    return null;
  }
}
