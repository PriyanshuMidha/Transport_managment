// In-memory cache of report pages. A cache hit skips MongoDB entirely, which matters when
// the database is far from the server (each round trip costs 100+ ms).
//
// Correctness: every write through this API (parcel create/edit/open/delete/cleanup,
// transport create) calls clearReportCache(). The TTL only bounds staleness for changes
// made outside the API (e.g. edits in MongoDB Compass) or by another server instance.
const TTL_MS = 60 * 1000;
const MAX_ENTRIES = 500;

const cache = new Map();

export const getCachedReport = (key) => {
  const entry = cache.get(key);
  if (!entry) return undefined;
  if (Date.now() > entry.expiresAt) {
    cache.delete(key);
    return undefined;
  }
  return entry.value;
};

export const setCachedReport = (key, value) => {
  if (cache.size >= MAX_ENTRIES) {
    // Map keeps insertion order, so the first key is the oldest.
    cache.delete(cache.keys().next().value);
  }
  cache.set(key, { value, expiresAt: Date.now() + TTL_MS });
};

export const clearReportCache = () => {
  cache.clear();
};
