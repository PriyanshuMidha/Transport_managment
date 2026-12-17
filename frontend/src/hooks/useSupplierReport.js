import { useEffect, useRef, useState } from "react";

const PAGE_SIZE = 20;
const MAX_RELOAD_SIZE = 100; // backend caps limit at 100 suppliers
const SEARCH_DEBOUNCE_MS = 350;

// Last unfiltered view of each report, kept while the app is open. Returning to a report
// shows it instantly while fresh data loads in the background.
const lastView = new Map();

export const clearReportViewCache = () => {
  lastView.clear();
};

// Shared state for the supplier-paged reports: debounced search, "load more",
// and a reload that keeps everything already loaded (one request, no jump to top).
export const useSupplierReport = (fetchReport, cacheKey) => {
  const cached = lastView.get(cacheKey);
  const [rows, setRows] = useState(cached?.rows ?? []);
  const [meta, setMeta] = useState(cached?.meta ?? null);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(!cached);
  const [searchLoading, setSearchLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // Bumped on every fresh load so a slower, older response is ignored.
  const requestIdRef = useRef(0);
  const firstRunRef = useRef(true);

  const remember = (searchText, nextRows, nextMeta) => {
    if (!searchText.trim()) {
      lastView.set(cacheKey, { rows: nextRows, meta: nextMeta });
    }
  };

  const load = async (searchText, { preserveRows = false, limit = PAGE_SIZE } = {}) => {
    const requestId = ++requestIdRef.current;
    const setBusy = preserveRows ? setSearchLoading : setLoading;
    setBusy(true);
    setLoadingMore(false);
    setError("");

    try {
      const response = await fetchReport({ search: searchText, offset: 0, limit });
      if (requestId !== requestIdRef.current) return;
      setRows(response.data);
      setMeta(response.meta);
      remember(searchText, response.data, response.meta);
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
      const response = await fetchReport({ search, offset: meta.nextOffset, limit: PAGE_SIZE });
      if (requestId !== requestIdRef.current) return;
      setRows((current) => {
        const nextRows = [...current, ...response.data];
        remember(search, nextRows, response.meta);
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

  // Refetch the suppliers already on screen in one call (after edit/open/delete,
  // or when re-showing a cached view).
  const reloadWith = (loadedMeta) => {
    const loaded = loadedMeta?.nextOffset || PAGE_SIZE;
    return load(search, {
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
        load(search);
      }
      return undefined;
    }

    const timeoutId = window.setTimeout(() => {
      load(search, { preserveRows: true });
    }, SEARCH_DEBOUNCE_MS);

    return () => window.clearTimeout(timeoutId);
  }, [search]);

  return {
    rows,
    search,
    setSearch,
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
      totalSuppliers: meta?.totalSuppliers ?? 0,
      loadedSuppliers: meta?.nextOffset ?? 0,
    },
  };
};
