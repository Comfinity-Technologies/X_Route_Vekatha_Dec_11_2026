// Where road shapes, real signals and place lookups are remembered between runs.
// The browser uses localStorage; the server plugs in a file (see server/fileStore.js),
// so a route that was slow to look up once is instant from then on.

let store = null;

/** Replaces the default (localStorage) with any { getItem, setItem } store. */
export function useLookupStore(nextStore) {
  store = nextStore;
}

/** The stored JSON value for a key, or null. Never throws. */
export function readLookup(key) {
  try {
    const raw = (store || globalThis.localStorage)?.getItem(key);
    return raw ? JSON.parse(raw) : null;
  } catch {
    return null; // storage unavailable or corrupted entry
  }
}

/** Stores a JSON value. Never throws — the in-memory caches still cover this session. */
export function writeLookup(key, value) {
  try {
    (store || globalThis.localStorage)?.setItem(key, JSON.stringify(value));
  } catch {
    // quota exceeded or storage unavailable
  }
}
