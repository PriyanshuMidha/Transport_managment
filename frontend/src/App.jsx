import { useEffect, useState } from "react";
import { Navigate, NavLink, Route, Routes } from "react-router-dom";
import { getRole, getToken } from "./api/client";
import { logout } from "./api/auth";
import { createParcel, markParcelOpened, updateParcel } from "./api/parcels";
import { createTransport, getTransports } from "./api/transports";
import { AddTransportModal } from "./components/AddTransportModal";
import { Toast } from "./components/Toast";
import { NotificationPrompt } from "./components/NotificationPrompt";
import { LoginPage } from "./pages/LoginPage";
import { ParcelEntryPage } from "./pages/ParcelEntryPage";
import { InStockReportPage } from "./pages/InStockReportPage";
import { OpenedReportPage } from "./pages/OpenedReportPage";
import { clearReportViewCache } from "./hooks/useSupplierReport";
import { unregisterPush, usePushNotifications } from "./hooks/usePushNotifications";
import { markCreatedHere, useNewOrderNotifications } from "./hooks/useNewOrderNotifications";

export default function App() {
  const [authed, setAuthed] = useState(Boolean(getToken()));
  const [role, setRoleState] = useState(getRole());
  const [transports, setTransports] = useState([]);
  const [savingParcel, setSavingParcel] = useState(false);
  const [savingTransport, setSavingTransport] = useState(false);
  const [modalOpen, setModalOpen] = useState(false);
  const [error, setError] = useState("");
  const [toastMessage, setToastMessage] = useState("");
  const [actionLoadingId, setActionLoadingId] = useState("");
  const { alert: orderAlert, dismissAlert } = useNewOrderNotifications(authed);
  usePushNotifications(authed);

  const handleLogout = () => {
    unregisterPush();
    logout();
    clearReportViewCache();
    setAuthed(false);
    setRoleState(null);
  };

  const loadData = async () => {
    setError("");

    try {
      const transportData = await getTransports();
      setTransports(transportData);
    } catch (loadError) {
      setError(loadError.message);
      if (!getToken()) {
        setAuthed(false);
      }
    }
  };

  useEffect(() => {
    if (authed) {
      loadData();
    }
  }, [authed]);

  const handleCreateTransport = async (name) => {
    setSavingTransport(true);

    try {
      const transport = await createTransport({ name });
      setTransports((current) => [...current, transport].sort((a, b) => a.name.localeCompare(b.name)));
      return transport;
    } finally {
      setSavingTransport(false);
    }
  };

  const handleCreateParcel = async (payload) => {
    setSavingParcel(true);

    try {
      const parcel = await createParcel(payload);
      markCreatedHere(parcel?._id);
      setToastMessage("Parcel saved successfully");
    } finally {
      setSavingParcel(false);
    }
  };

  const handleUpdateParcel = async (parcel, payload) => {
    setActionLoadingId(parcel._id);
    setError("");

    try {
      await updateParcel(parcel._id, payload);
    } catch (actionError) {
      if (actionError.details?.code !== "DUPLICATE_ORDER") setError(actionError.message);
      throw actionError;
    } finally {
      setActionLoadingId("");
    }
  };

  const handleMarkOpened = async (parcel) => {
    setActionLoadingId(parcel._id);
    setError("");

    try {
      await markParcelOpened(parcel._id);
    } catch (actionError) {
      setError(actionError.message);
      throw actionError;
    } finally {
      setActionLoadingId("");
    }
  };

  if (!authed) {
    return (
      <LoginPage
        onLoginSuccess={() => {
          setAuthed(true);
          setRoleState(getRole());
        }}
      />
    );
  }

  return (
    <>
      <div className="app-shell">
        <header className="hero-card">
          <p className="eyebrow">Transport Stock Management</p>
          <div className="hero-row">
            <div>
              <h1>Parcel, supplier, and transport tracking.</h1>
              <p className="hero-copy">
                Record incoming parcels, manage transport names, and move stock from in-stock to opened with audit-ready dates.
              </p>
            </div>
            <nav className="nav-tabs">
              <NavLink to="/" end className={({ isActive }) => `nav-tab ${isActive ? "active" : ""}`}>
                Parcel Entry
              </NavLink>
              <NavLink to="/in-stock-report" className={({ isActive }) => `nav-tab ${isActive ? "active" : ""}`}>
                In Stock Report
              </NavLink>
              <NavLink to="/opened-report" className={({ isActive }) => `nav-tab ${isActive ? "active" : ""}`}>
                Opened Report
              </NavLink>
              <button type="button" className="ghost-button" onClick={handleLogout}>
                Log out
              </button>
            </nav>
          </div>
        </header>

        {error ? <div className="banner error-banner">{error}</div> : null}

        {/* Pages render right away: reports load in parallel with transports instead of
            waiting for them. Only the transport dropdowns need that list. */}
        <Routes>
            <Route
              path="/"
              element={
                <ParcelEntryPage
                  transports={transports}
                  onSubmit={handleCreateParcel}
                  onAddTransportClick={() => setModalOpen(true)}
                  loading={savingParcel}
                />
              }
            />
            <Route
              path="/in-stock-report"
              element={
                <InStockReportPage
                  transports={transports}
                  onMarkOpened={handleMarkOpened}
                  onUpdateParcel={handleUpdateParcel}
                  actionLoadingId={actionLoadingId}
                  onAddTransportClick={() => setModalOpen(true)}
                />
              }
            />
            <Route path="/opened-report" element={<OpenedReportPage canDelete={role === "admin"} />} />
            <Route path="/reports" element={<Navigate to="/in-stock-report" replace />} />
            <Route path="*" element={<Navigate to="/" replace />} />
        </Routes>
      </div>

      <AddTransportModal
        open={modalOpen}
        onClose={() => setModalOpen(false)}
        onSubmit={handleCreateTransport}
        loading={savingTransport}
      />

      {orderAlert ? (
        <button type="button" key={orderAlert.key} className="order-alert" role="status" onClick={dismissAlert}>
          <strong>{orderAlert.title}</strong>
          {orderAlert.body ? <span>{orderAlert.body}</span> : null}
        </button>
      ) : null}

      <NotificationPrompt enabled={authed} />

      <Toast message={toastMessage} onDismiss={() => setToastMessage("")} />
    </>
  );
}
