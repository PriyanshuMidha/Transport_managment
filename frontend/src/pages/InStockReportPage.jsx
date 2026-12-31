import { useState } from "react";
import { getInStockReport } from "../api/parcels";
import { EditParcelModal } from "../components/EditParcelModal";
import { ReportTable } from "../components/ReportTable";
import { useSupplierReport } from "../hooks/useSupplierReport";

export const InStockReportPage = ({
  transports,
  onMarkOpened,
  onUpdateParcel,
  actionLoadingId,
  onAddTransportClick,
}) => {
  const { rows, search, setSearch, day, setDay, error, setError, loading, searchLoading, reload, paginationProps } =
    useSupplierReport(getInStockReport, "in-stock");
  const [editingParcel, setEditingParcel] = useState(null);

  const handleUpdateParcel = async (parcel, payload) => {
    setError("");

    try {
      await onUpdateParcel(parcel, payload);
      await reload();
    } catch (submitError) {
      if (submitError.details?.code !== "DUPLICATE_ORDER") setError(submitError.message);
      throw submitError;
    }
  };

  const handleMarkOpened = async (parcel) => {
    setError("");

    try {
      await onMarkOpened(parcel);
      await reload();
    } catch (actionError) {
      setError(actionError.message);
    }
  };

  return (
    <>
      <div className="page-grid reports-grid">
        {error ? <div className="banner error-banner">{error}</div> : null}
        {loading ? (
          <div className="card loading-card">Loading in-stock parcels...</div>
        ) : (
          <ReportTable
            title="In Stock Report"
            rows={rows}
            searchValue={search}
            onSearchChange={setSearch}
            searchPlaceholder="Party name, bill no. or builty no."
            loading={searchLoading}
            emptyMessage="No in-stock parcels found."
            {...paginationProps}
            dayField="createdAt"
            dayLabel="Entered on"
            dayValue={day}
            onDayChange={setDay}
            actions={[
              {
                key: "edit",
                label: "Edit",
                loadingId: "",
                onClick: (row) => setEditingParcel(row),
              },
              {
                key: "open",
                label: "Mark as Opened",
                loadingId: actionLoadingId,
                loadingLabel: "Opening...",
                onClick: handleMarkOpened,
              },
            ]}
          />
        )}
      </div>

      <EditParcelModal
        open={Boolean(editingParcel)}
        onClose={() => setEditingParcel(null)}
        parcel={editingParcel}
        transports={transports}
        onSubmit={handleUpdateParcel}
        onAddTransportClick={onAddTransportClick}
      />
    </>
  );
};
