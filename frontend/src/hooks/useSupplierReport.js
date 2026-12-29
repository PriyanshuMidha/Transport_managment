import { useEffect, useRef, useState } from "react";

const PAGE_SIZE = 50;
const MAX_RELOAD_SIZE = 200; // backend caps limit at 200 rows
const SEARCH_DEBOUNCE_MS = 350;

// Last unfiltered view of each report, kept while the app is open. Returning to a report
// shows it instantly while fresh data loads in the background.
const lastView = new Map();

export const clearReportViewCache = () => {
  lastView.clear();
};

// "2026-12-28" (a date input's value) -> that local day's bounds as ISO timestamps.
const dayBounds = (day) => {
  if (!day) return {};
  const [year, month, date] = day.split("-").map(Number);
  const from = new Date(year, month - 1, date);
  const to = new Date(year, month - 1, date + 1);
  return { from: from.toISOString(), to: to.toISOString() };
};

// Shared state for the reports: newest-first rows, debounced search, a day filter,
// "load more", and a reload that keeps everything already loaded (one request).
export const useSupplierReport = (fetchReport, cacheKey) => {
  const cached = lastView.get(cacheKey);
  const [rows, setRows] = useState(cached?.rows ?? []);
  const [meta, setMeta] = useState(cached?.meta ?? null);
  const [search, setSearch] = useState("");
  const [day, setDay] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!cached);
  const [searchLoading, setSearchLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // Bumped on every fresh load so a slower, older response is ignored.
  const requestIdRef = useRef(0);
  const firstRunRef = useRef(true);
  const dayRunRef = useRef(true);

  const remember = (searchText, dayValue, nextRows, nextMeta) => {
    if (!searchText.trim() && !dayValue) {
      lastView.set(cacheKey, { rows: nextRows, meta: nextMeta });
    }
  };

  const load = async (searchText, dayValue, { preserveRows = false, limit = PAGE_SIZE } = {}) => {
    const requestId = ++requestIdRef.current;
    const setBusy = preserveRows ? setSearchLoading : setLoading;
    setBusy(true);
    setLoadingMore(false);
    setError("");

    try {
      const response = await fetchReport({ search: searchText, ...dayBounds(dayValue), offset: 0, limit });
      if (requestId !== requestIdRef.current) return;
      setRows(response.data);
      setMeta(response.meta);
      remember(searchText, dayValue, response.data, response.meta);
    } catch (loadError) {
      if (requestId !== requestIdRef.current) return;
      setError(loadError.message);
    } finally {
      if (requestId === requestIdRef.current) {
        setBusy(false);
      }
    }
  };

  const loadMore = async () => {
    if (!meta?.hasMore || loadingMore) return;

    const requestId = requestIdRef.current;
    setLoadingMore(true);
    setError("");

    try {
      const response = await fetchReport({
        search,
        ...dayBounds(day),
        offset: meta.nextOffset,
        limit: PAGE_SIZE,
      });
      if (requestId !== requestIdRef.current) return;
      setRows((current) => {
        // A new entry since the last page shifts rows down by one; skip any repeat.
        const seen = new Set(current.map((row) => row._id));
        const nextRows = [...current, ...response.data.filter((row) => !seen.has(row._id))];
        remember(search, day, nextRows, response.meta);
        return nextRows;
      });
      setMeta(response.meta);
    } catch (loadError) {
      if (requestId !== requestIdRef.current) return;
      setError(loadError.message);
    } finally {
      if (requestId === requestIdRef.current) {
        setLoadingMore(false);
      }
    }
  };

  // Refetch the rows already on screen in one call (after edit/open/delete, a new
  // order notification, or when re-showing a cached view).
  const reloadWith = (loadedMeta) => {
    const loaded = loadedMeta?.nextOffset || PAGE_SIZE;
    return load(search, day, {
      preserveRows: true,
      limit: Math.min(Math.max(loaded, PAGE_SIZE), MAX_RELOAD_SIZE),
    });
  };

  const reload = () => reloadWith(meta);

  useEffect(() => {
    // First load goes out immediately; only typing in search is debounced.
    if (firstRunRef.current) {
      firstRunRef.current = false;
      if (cached) {
        reloadWith(cached.meta);
      } else {
        load(search, day);
      }
      return undefined;
    }

    const timeoutId = window.setTimeout(() => {
      load(search, day, { preserveRows: true });
    }, SEARCH_DEBOUNCE_MS);

    return () => window.clearTimeout(timeoutId);
  }, [search]);

  // Picking or clearing a day loads right away.
  useEffect(() => {
    if (dayRunRef.current) {
      dayRunRef.current = false;
      return;
    }
    load(search, day, { preserveRows: true });
  }, [day]);

  // A new order was entered somewhere (App polls for them): refresh what's on screen.
  useEffect(() => {
    const onNewParcels = () => reload();
    window.addEventListener("parcels:new", onNewParcels);
    return () => window.removeEventListener("parcels:new", onNewParcels);
  });

  return {
    rows,
    search,
    setSearch,
    day,
    setDay,
    error,
    setError,
    loading,
    searchLoading,
    reload,
    // Props for ReportTable's "Load more" footer.
    paginationProps: {
      hasMore: Boolean(meta?.hasMore),
      loadingMore,
      onLoadMore: loadMore,
      total: meta?.total ?? 0,
      loaded: rows.length,
    },
  };
};
