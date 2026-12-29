import { useState } from "react";

const localDayKey = (value) => {
  const d = new Date(value);
  return `${d.getFullYear()}-${String(d.getMonth() + 1).padStart(2, "0")}-${String(d.getDate()).padStart(2, "0")}`;
};

const formatDate = (value) => {
  if (!value) {
    return "-";
  }

  return new Date(value).toLocaleDateString("en-IN");
};

const timeLabel = (d) => d.toLocaleTimeString("en-IN", { hour: "numeric", minute: "2-digit" });

// "Today, 3:15 pm" / "Yesterday, 9:02 am" / "27 Dec 2026, 4:40 pm"
const formatDateTime = (value) => {
  if (!value) return "-";
  const d = new Date(value);
  const key = localDayKey(d);
  if (key === localDayKey(Date.now())) return `Today, ${timeLabel(d)}`;
  if (key === localDayKey(Date.now() - 24 * 60 * 60 * 1000)) return `Yesterday, ${timeLabel(d)}`;
  return `${d.toLocaleDateString("en-IN", { day: "numeric", month: "short", year: "numeric" })}, ${timeLabel(d)}`;
};

const isToday = (value) => Boolean(value) && localDayKey(value) === localDayKey(Date.now());

// Rows arrive newest first. Group into days (local time), then suppliers within a day,
// keeping that order: the newest day first, the most recently active supplier first.

const groupByDayAndSupplier = (rows, dayField) => {
  const days = new Map();
  for (const row of rows) {
    const value = row[dayField] || row.date;
    const dayKey = value ? localDayKey(value) : "unknown";
    if (!days.has(dayKey)) days.set(dayKey, { value, count: 0, suppliers: new Map() });
    const dayGroup = days.get(dayKey);
    const supplier = row.supplierName || "Unknown Supplier";
    if (!dayGroup.suppliers.has(supplier)) dayGroup.suppliers.set(supplier, []);
    dayGroup.suppliers.get(supplier).push(row);
    dayGroup.count += 1;
  }
  return [...days.entries()];
};

const formatDayHeading = (dayKey, value) => {
  if (dayKey === "unknown") return "Unknown date";
  const today = localDayKey(Date.now());
  const yesterday = localDayKey(Date.now() - 24 * 60 * 60 * 1000);
  const label = new Date(value).toLocaleDateString("en-IN", {
    weekday: "short",
    day: "numeric",
    month: "short",
    year: "numeric",
  });
  if (dayKey === today) return `Today · ${label}`;
  if (dayKey === yesterday) return `Yesterday · ${label}`;
  return label;
};

const renderActionButton = (row, action) => (
  <button
    key={action.key}
    type="button"
    className={action.variant === "danger" ? "danger-button" : "secondary-button"}
    onClick={() => action.onClick(row)}
    disabled={action.loadingId === row._id}
  >
    {action.loadingId === row._id ? action.loadingLabel || "Working..." : action.label}
  </button>
);

export const ReportTable = ({
  title,
  rows,
  searchValue,
  onSearchChange,
  searchPlaceholder,
  actions = [],
  showOpenedDate = false,
  loading = false,
  emptyMessage = "No parcels found.",
  hasMore = false,
  loadingMore = false,
  onLoadMore,
  total,
  loaded,
  dayField = "createdAt",
  dayLabel = "Entered on",
  dayValue = "",
  onDayChange,
}) => {
  const days = groupByDayAndSupplier(rows, dayField);
  const desktopColSpan = showOpenedDate ? 11 : 10;
  const [expandedIds, setExpandedIds] = useState({});

  const toggleExpanded = (id) => {
    setExpandedIds((current) => ({ ...current, [id]: !current[id] }));
  };

  return (
    <section className="card report-card">
      <div className="report-header">
        <div className="report-header-copy">
          <div>
            <p className="eyebrow">Report</p>
            <h2>{title}</h2>
          </div>
          {loading ? <span className="report-loading-text">Updating results...</span> : null}
        </div>
        <div className="report-header-tools">
          <label className="field search-field">
            <span>Search</span>
            <input
              type="search"
              value={searchValue}
              onChange={(event) => onSearchChange(event.target.value)}
              placeholder={searchPlaceholder}
            />
          </label>
          {onDayChange ? (
            <label className="field day-field">
              <span>{dayLabel}</span>
              <div className="day-field-row">
                <input type="date" value={dayValue} onChange={(event) => onDayChange(event.target.value)} />
              </div>
              <div className="day-chips" role="group" aria-label={dayLabel}>
                {[
                  ["All", ""],
                  ["Today", localDayKey(Date.now())],
                  ["Yesterday", localDayKey(Date.now() - 24 * 60 * 60 * 1000)],
                ].map(([label, value]) => (
                  <button
                    key={label}
                    type="button"
                    className={`day-chip ${dayValue === value ? "active" : ""}`}
                    aria-pressed={dayValue === value}
                    onClick={(event) => {
                      event.preventDefault();
                      onDayChange(value);
                    }}
                  >
                    {label}
                  </button>
                ))}
              </div>
            </label>
          ) : null}
          <span className="table-count">{total ?? rows.length} records</span>
        </div>
      </div>

      {days.length === 0 ? (
        <div className="empty-report-state">{emptyMessage}</div>
      ) : (
        <div className="report-days">
          {days.map(([dayKey, dayGroup], dayIndex) => (
        <section key={dayKey} className="day-group">
          <div className="day-group-heading">
            <h3>{formatDayHeading(dayKey, dayGroup.value)}</h3>
            <span>
              {/* The oldest day shown may continue on the next page. */}
              {dayGroup.count}
              {hasMore && dayIndex === days.length - 1 ? "+" : ""} {dayGroup.count === 1 ? "entry" : "entries"}
            </span>
          </div>
        <div className="report-groups">
          {[...dayGroup.suppliers.entries()].map(([supplierName, supplierRows]) => (
            <section key={supplierName} className="supplier-group">
              <div className="supplier-group-heading">
                <h3>{supplierName}</h3>
                <span>{supplierRows.length} records</span>
              </div>

              <div className="table-shell desktop-report">
                <table>
                  <thead>
                    <tr>
                      <th>Date</th>
                      <th>Supplier Name</th>
                      <th>Receiver Name</th>
                      <th>Transport Name</th>
                      <th>Bill Number</th>
                      <th>Builty Number</th>
                      <th>Lot Number</th>
                      <th>Entered On</th>
                      {showOpenedDate ? <th>Opened On</th> : null}
                      <th>Status</th>
                      <th>Action</th>
                    </tr>
                  </thead>
                  <tbody>
                    {supplierRows.map((row) => (
                      <tr key={row._id}>
                        <td>{formatDate(row.date)}</td>
                        <td>{row.supplierName}</td>
                        <td>{row.receiverName}</td>
                        <td>{row.transportId?.name || "-"}</td>
                        <td>{row.billNumber}</td>
                        <td>{row.builtyNumber}</td>
                        <td>{row.lotNumber}</td>
                        <td className={isToday(row.createdAt) && !showOpenedDate ? "today-cell" : ""}>
                          {formatDateTime(row.createdAt)}
                        </td>
                        {showOpenedDate ? (
                          <td className={isToday(row.openedDate) ? "today-cell" : ""}>{formatDateTime(row.openedDate)}</td>
                        ) : null}
                        <td>
                          <span className={`status-pill ${row.status === "OPENED" ? "opened" : "stock"}`}>{row.status}</span>
                        </td>
                        <td>
                          <div className="action-stack">
                            {actions.length > 0 ? actions.map((action) => renderActionButton(row, action)) : <span>-</span>}
                          </div>
                        </td>
                      </tr>
                    ))}
                    {supplierRows.length === 0 ? (
                      <tr>
                        <td colSpan={desktopColSpan} className="empty-row">
                          No parcels found.
                        </td>
                      </tr>
                    ) : null}
                  </tbody>
                </table>
              </div>

              <div className="mobile-report">
                {supplierRows.map((row) => {
                  const isExpanded = Boolean(expandedIds[row._id]);

                  return (
                    <article key={row._id} className={`report-card-item ${isExpanded ? "expanded" : ""}`}>
                      <button
                        type="button"
                        className="report-card-preview"
                        onClick={() => toggleExpanded(row._id)}
                        aria-expanded={isExpanded}
                      >
                        <div className="report-card-title">
                          <strong>{row.supplierName}</strong>
                          <span className={`status-pill ${row.status === "OPENED" ? "opened" : "stock"}`}>
                            {row.status}
                          </span>
                        </div>
                        <div className={`report-card-stamp ${isToday(showOpenedDate ? row.openedDate : row.createdAt) ? "today" : ""}`}>
                          {showOpenedDate
                            ? `Opened: ${formatDateTime(row.openedDate)}`
                            : `Entered: ${formatDateTime(row.createdAt)}`}
                        </div>
                        <div className="report-card-subline">
                          <span>Bill {row.billNumber || "-"}</span>
                          <span>{row.transportId?.name || "-"}</span>
                          <span className="report-card-chevron">{isExpanded ? "Hide" : "View details"}</span>
                        </div>
                      </button>

                      {isExpanded ? (
                        <>
                          <div className="report-card-grid">
                            <div>
                              <span className="card-label">Date</span>
                              <strong>{formatDate(row.date)}</strong>
                            </div>
                            <div>
                              <span className="card-label">Supplier Name</span>
                              <strong>{row.supplierName}</strong>
                            </div>
                            <div>
                              <span className="card-label">Receiver Name</span>
                              <strong>{row.receiverName}</strong>
                            </div>
                            <div>
                              <span className="card-label">Transport Name</span>
                              <strong>{row.transportId?.name || "-"}</strong>
                            </div>
                            <div>
                              <span className="card-label">Bill Number</span>
                              <strong>{row.billNumber}</strong>
                            </div>
                            <div>
                              <span className="card-label">Builty Number</span>
                              <strong>{row.builtyNumber}</strong>
                            </div>
                            <div>
                              <span className="card-label">Lot Number</span>
                              <strong>{row.lotNumber}</strong>
                            </div>
                            <div>
                              <span className="card-label">Entered On</span>
                              <strong>{formatDateTime(row.createdAt)}</strong>
                            </div>
                            {showOpenedDate ? (
                              <div>
                                <span className="card-label">Opened On</span>
                                <strong>{formatDateTime(row.openedDate)}</strong>
                              </div>
                            ) : null}
                          </div>
                          <div className="action-stack mobile-actions">
                            {actions.length > 0 ? actions.map((action) => renderActionButton(row, action)) : <span>-</span>}
                          </div>
                        </>
                      ) : null}
                    </article>
                  );
                })}
              </div>
            </section>
          ))}
        </div>
        </section>
          ))}
        </div>
      )}

      {hasMore && onLoadMore ? (
        <div className="report-load-more">
          <span>
            Showing {loaded} of {total} entries
          </span>
          <button type="button" className="secondary-button" onClick={onLoadMore} disabled={loadingMore}>
            {loadingMore ? "Loading..." : "Load more"}
          </button>
        </div>
      ) : null}
    </section>
  );
};
