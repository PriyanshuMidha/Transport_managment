import { useEffect, useRef, useState } from "react";
import { Capacitor } from "@capacitor/core";
import { LocalNotifications } from "@capacitor/local-notifications";
import { getRecentParcels } from "../api/parcels";
import { isPushActive, PUSH_GRANTED_EVENT } from "./usePushNotifications";

const POLL_MS = 30 * 1000;
const STALE_AFTER_MS = 5 * 60 * 1000;

// Orders entered on this device: no need to notify the person who just saved them.
const createdHere = new Set();
export const markCreatedHere = (parcelId) => {
  if (parcelId) createdHere.add(String(parcelId));
};

const describe = (parcel) => {
  const parts = [
    parcel.billNumber && `Bill ${parcel.billNumber}`,
    parcel.builtyNumber && `Builty ${parcel.builtyNumber}`,
    parcel.transportId?.name,
    parcel.createdBy && `by ${parcel.createdBy}`,
  ].filter(Boolean);
  return parts.join(" · ");
};

const isNative = Capacitor.isNativePlatform();

// "granted" | "denied" | "prompt" (not asked yet) | "unsupported"
export const getNotificationPermission = async () => {
  try {
    if (isNative) {
      const { display } = await LocalNotifications.checkPermissions();
      return display === "granted" ? "granted" : display === "denied" ? "denied" : "prompt";
    }
    if (!("Notification" in window)) return "unsupported";
    return Notification.permission === "default" ? "prompt" : Notification.permission;
  } catch {
    return "unsupported";
  }
};

// Must run from a tap (browsers ignore permission requests without one).
export const requestNotificationPermission = async () => {
  try {
    if (isNative) {
      const { display } = await LocalNotifications.requestPermissions();
      if (display === "granted") window.dispatchEvent(new Event(PUSH_GRANTED_EVENT));
      return display === "granted" ? "granted" : "denied";
    }
    if ("Notification" in window) {
      const result = await Notification.requestPermission();
      return result === "default" ? "prompt" : result;
    }
  } catch {
    // Permission is optional: the in-app banner still shows.
  }
  return "unsupported";
};

const showSystemNotification = async (title, body) => {
  try {
    if (isNative) {
      await LocalNotifications.schedule({
        notifications: [{ id: Math.floor(Date.now() % 2147483647), title, body }],
      });
    } else if ("Notification" in window && Notification.permission === "granted") {
      new Notification(title, { body, tag: "new-order" });
    }
  } catch {
    // Ignore: the in-app banner is the fallback.
  }
};

// While the app is open, checks every 30 s for orders entered by anyone else and shows
// a notification (system notification on Android and in browsers that allow it, plus an
// in-app banner). Fires a "parcels:new" window event so open reports refresh.
export const useNewOrderNotifications = (enabled) => {
  const [alert, setAlert] = useState(null);
  const sinceRef = useRef(null);
  const notifiedRef = useRef(new Set());

  useEffect(() => {
    if (!enabled) return undefined;
    let cancelled = false;
    let timerId;

    const poll = async () => {
      try {
        const response = await getRecentParcels(sinceRef.current);
        if (cancelled) return;

        if (!sinceRef.current) {
          // First call: start from the server's "now", so only later orders notify.
          sinceRef.current = response.meta?.serverTime;
          return;
        }

        const rows = response.data || [];
        sinceRef.current = rows.length ? rows[rows.length - 1].createdAt : response.meta?.serverTime || sinceRef.current;

        const fresh = rows.filter((row) => !notifiedRef.current.has(row._id) && !createdHere.has(row._id));
        rows.forEach((row) => notifiedRef.current.add(row._id));
        if (rows.length) window.dispatchEvent(new Event("parcels:new"));
        if (!fresh.length) return;

        const latest = fresh[fresh.length - 1];
        // Phones pause the app in the background, so on reopening we may find orders from
        // hours ago. Say so plainly instead of announcing them as new.
        const caughtUp = Date.now() - new Date(latest.createdAt).getTime() > STALE_AFTER_MS;
        if (caughtUp) {
          setAlert({
            title: `${fresh.length} order${fresh.length === 1 ? "" : "s"} entered while the app was closed`,
            body: `Latest: ${latest.supplierName} · ${describe(latest)}`,
            key: latest._id,
          });
          return;
        }
        const title =
          fresh.length === 1 ? `New order: ${latest.supplierName}` : `${fresh.length} new orders (latest: ${latest.supplierName})`;
        const body = describe(latest);
        setAlert({ title, body, key: latest._id });
        // With push on, Firebase already put this in the notification tray.
        if (!isPushActive()) showSystemNotification(title, body);
      } catch {
        // Network blip or logged out: try again next round.
      }
    };

    const schedule = () => {
      timerId = window.setTimeout(async () => {
        await poll();
        if (!cancelled) schedule();
      }, POLL_MS);
    };

    const onVisible = () => {
      if (document.visibilityState === "visible") poll();
    };

    poll().then(() => !cancelled && schedule());
    document.addEventListener("visibilitychange", onVisible);
    window.addEventListener("push:received", poll);

    return () => {
      cancelled = true;
      window.clearTimeout(timerId);
      document.removeEventListener("visibilitychange", onVisible);
      window.removeEventListener("push:received", poll);
      sinceRef.current = null;
    };
  }, [enabled]);

  // Banner hides itself after 8 s.
  useEffect(() => {
    if (!alert) return undefined;
    const id = window.setTimeout(() => setAlert(null), 8000);
    return () => window.clearTimeout(id);
  }, [alert]);

  return { alert, dismissAlert: () => setAlert(null) };
};
