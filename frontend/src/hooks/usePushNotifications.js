import { useEffect } from "react";
import { useNavigate } from "react-router-dom";
import { Capacitor } from "@capacitor/core";
import { PushNotifications } from "@capacitor/push-notifications";
import { apiClient } from "../api/client";

// Firebase push: the server sends "New order" to every phone the moment an order is saved,
// and Android shows it even when the app is closed.
//
// Only in the Android app, and only when it was built with android/app/google-services.json
// (vite.config.js sets __PUSH_ENABLED__). Without that file Firebase isn't set up and
// registering would crash the app, so push stays off and the in-app polling still works.

const PUSH_TOKEN_KEY = "pushToken";
const pushSupported = Capacitor.isNativePlatform() && typeof __PUSH_ENABLED__ !== "undefined" && __PUSH_ENABLED__;

export const getPushToken = () => (pushSupported ? localStorage.getItem(PUSH_TOKEN_KEY) : null);

// True once this phone is registered for push: the in-app poll then shows only its banner,
// so the same order doesn't pop up twice as a system notification.
export const isPushActive = () => Boolean(getPushToken());

// Call before clearing the login token: the request is sent with the current token.
export const unregisterPush = () => {
  const token = getPushToken();
  if (!token) return;
  localStorage.removeItem(PUSH_TOKEN_KEY);
  apiClient.delete("/devices", { token }).catch(() => {});
  PushNotifications.unregister().catch(() => {});
};

export const PUSH_GRANTED_EVENT = "notifications:granted";

export const usePushNotifications = (enabled) => {
  const navigate = useNavigate();

  useEffect(() => {
    if (!enabled || !pushSupported) return undefined;
    let cancelled = false;
    const listeners = [];

    const register = async () => {
      try {
        const { receive } = await PushNotifications.checkPermissions();
        if (receive !== "granted" || cancelled) return;
        await PushNotifications.createChannel({
          id: "orders",
          name: "New orders",
          description: "A new order was entered",
          importance: 5,
          visibility: 1,
          sound: "default",
          vibration: true,
        });
        await PushNotifications.register();
      } catch (error) {
        console.warn("Push registration failed", error);
      }
    };

    const setup = async () => {
      listeners.push(
        await PushNotifications.addListener("registration", async ({ value }) => {
          try {
            await apiClient.post("/devices", { token: value, platform: "android" });
            localStorage.setItem(PUSH_TOKEN_KEY, value);
          } catch (error) {
            console.warn("Could not save push token", error);
          }
        }),
        await PushNotifications.addListener("registrationError", (error) => {
          console.warn("Push registration error", error);
        }),
        // App open when the push arrives: Android doesn't show it, so ask the in-app
        // poll to check now (it shows the banner and refreshes the reports).
        await PushNotifications.addListener("pushNotificationReceived", () => {
          window.dispatchEvent(new Event("push:received"));
        }),
        // Tapped the notification: open the in-stock report.
        await PushNotifications.addListener("pushNotificationActionPerformed", () => {
          window.dispatchEvent(new Event("push:received"));
          navigate("/in-stock-report");
        })
      );
      if (!cancelled) register();
    };

    setup();
    window.addEventListener(PUSH_GRANTED_EVENT, register);

    return () => {
      cancelled = true;
      window.removeEventListener(PUSH_GRANTED_EVENT, register);
      listeners.forEach((listener) => listener.remove());
    };
  }, [enabled, navigate]);
};
