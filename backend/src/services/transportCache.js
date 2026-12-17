import { Transport } from "../models/Transport.js";

// Transports change rarely and the table is tiny, so keep an id -> {_id, name} map
// in memory instead of running a $populate query on every report request.
let transportById = new Map();
let loadedAt = 0;
let refreshing = null;

const STALE_AFTER_MS = 60 * 1000;

export const refreshTransportCache = async () => {
  const rows = await Transport.find({}, { name: 1 }).lean();
  transportById = new Map(rows.map((row) => [String(row._id), { _id: row._id, name: row.name }]));
  loadedAt = Date.now();
};

// Sorted [{ _id, name }] straight from memory (no DB round trip). If the list is older
// than a minute it is refreshed in the background, so outside changes show up soon.
export const listTransports = async () => {
  if (loadedAt === 0) {
    await refreshTransportCache();
  } else if (Date.now() - loadedAt > STALE_AFTER_MS && !refreshing) {
    refreshing = refreshTransportCache()
      .catch((error) => console.error("Transport cache refresh failed", error.message))
      .finally(() => {
        refreshing = null;
      });
  }
  return [...transportById.values()].sort((a, b) => a.name.localeCompare(b.name));
};

// Returns the transport ref for an id, or null. Refreshes once on a miss so a
// transport created by another instance is picked up without a restart.
export const getTransportRef = async (id) => {
  const key = String(id);
  if (!transportById.has(key)) {
    await refreshTransportCache();
  }
  return transportById.get(key) ?? null;
};

export const attachTransportRefs = async (rows) => {
  const hasMiss = rows.some((row) => !transportById.has(String(row.transportId)));
  if (hasMiss) {
    await refreshTransportCache();
  }
  return rows.map((row) => ({
    ...row,
    transportId: transportById.get(String(row.transportId)) ?? null,
  }));
};
