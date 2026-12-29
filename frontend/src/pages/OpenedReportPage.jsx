import { useState } from "react";
import { deleteParcel, getOpenedReport } from "../api/parcels";
import { ConfirmDeleteModal } from "../components/ConfirmDeleteModal";
import { ReportTable } from "../components/ReportTable";
import { useSupplierReport } from "../hooks/useSupplierReport";

export const OpenedReportPage = ({ canDelete = false }) => {
  const { rows, search, setSearch, day, setDay, error, setError, loading, searchLoading, reload, paginationProps } =
    useSupplierReport(getOpenedReport, "opened");
  const [actionLoadingId, setActionLoadingId] = useState("");
  const [pendingDeleteParcel, setPendingDeleteParcel] = useState(null);
  const [deleting, setDeleting] = useState(false);

  const handleConfirmDelete = async (password) => {
    const parcel = pendingDeleteParcel;
    setDeleting(true);
    setActionLoadingId(parcel._id);
    setError("");

    try {
      await deleteParcel(parcel._id, password);
      setPendingDeleteParcel(null);
      await reload();
    } catch (actionError) {
      setError(actionError.message);
      throw actionError;
    } finally {
      setDeleting(false);
      setActionLoadingId("");
    }
  };

  return (
    <>
      <div className="page-grid reports-grid">
        {error ? <div className="banner error-banner">{error}</div> : null}
        {loading ? (
          <div className="card loading-card">Loading opened parcels...</div>
        ) : (
          <ReportTable
            title="Opened Report"
            rows={rows}
            searchValue={search}
            onSearchChange={setSearch}
            searchPlaceholder="Party name, bill no. or builty no."
            showOpenedDate
            loading={searchLoading}
            emptyMessage="No opened parcels found."
            {...paginationProps}
            dayField="openedDate"
            dayLabel="Opened on"
            dayValue={day}
            onDayChange={setDay}
            actions={
              canDelete
                ? [
                    {
                      key: "delete",
                      label: "Delete",
                      variant: "danger",
                      loadingId: actionLoadingId,
                      loadingLabel: "Deleting...",
                      onClick: (parcel) => setPendingDeleteParcel(parcel),
                    },
                  ]
                : []
            }
          />
        )}
      </div>

      <ConfirmDeleteModal
        open={Boolean(pendingDeleteParcel)}
        onClose={() => setPendingDeleteParcel(null)}
        onConfirm={handleConfirmDelete}
        loading={deleting}
      />
    </>
  );
};
