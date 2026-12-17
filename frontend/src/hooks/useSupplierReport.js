import { useEffect, useRef, useState } from "react";

const PAGE_SIZE = 20;
const MAX_RELOAD_SIZE = 100; // backend caps limit at 100 suppliers

// Shared state for the supplier-paged reports: debounced search, "load more",
// and a reload that keeps everything already loaded (one request, no jump to top).
export const useSupplierReport = (fetchReport) => {
  const [rows, setRows] = useState([]);
  const [meta, setMeta] = useState(null);
  const [search, setSearch] = useState("");
  const [error, setError] = useState("");
  const [loading, setLoading] = useState(true);
  const [searchLoading, setSearchLoading] = useState(false);
  const [loadingMore, setLoadingMore] = useState(false);
  // Bumped on every fresh load so a slower, older response is ignored.
  const requestIdRef = useRef(0);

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
      setRows((current) => [...current, ...response.data]);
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

  // After an edit/open/delete: refetch the suppliers already on screen in one call.
  const reload = () => {
    const loaded = meta?.nextOffset || PAGE_SIZE;
    return load(search, {
      preserveRows: true,
      limit: Math.min(Math.max(loaded, PAGE_SIZE), MAX_RELOAD_SIZE),
    });
  };

  useEffect(() => {
    const timeoutId = window.setTimeout(() => {
      load(search, { preserveRows: rows.length > 0 || search.trim().length > 0 });
    }, 350);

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
