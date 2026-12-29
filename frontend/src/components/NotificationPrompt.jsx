import { useEffect, useState } from "react";
import { getNotificationPermission, requestNotificationPermission } from "../hooks/useNewOrderNotifications";

const SNOOZE_KEY = "notificationPromptSnoozedUntil";
const SNOOZE_MS = 3 * 24 * 60 * 60 * 1000; // ask again in 3 days after "Not now"

// Shown after login until notifications are allowed (or the person picks "Not now").
// The "Allow" tap is what lets the browser / Android show its own permission dialog.
export const NotificationPrompt = ({ enabled }) => {
  const [visible, setVisible] = useState(false);
  const [blocked, setBlocked] = useState(false);

  useEffect(() => {
    if (!enabled) {
      setVisible(false);
      return;
    }
    const snoozedUntil = Number(localStorage.getItem(SNOOZE_KEY) || 0);
    if (Date.now() < snoozedUntil) return;
    getNotificationPermission().then((state) => {
      if (state === "prompt") setVisible(true);
    });
  }, [enabled]);

  if (!visible) return null;

  const allow = async () => {
    const state = await requestNotificationPermission();
    if (state === "granted") {
      setVisible(false);
    } else if (state === "denied") {
      setBlocked(true);
    } else {
      setVisible(false);
    }
  };

  const later = () => {
    localStorage.setItem(SNOOZE_KEY, String(Date.now() + SNOOZE_MS));
    setVisible(false);
  };

  return (
    <div className="modal-backdrop notification-prompt-backdrop" role="dialog" aria-modal="true" aria-labelledby="notif-title">
      <div className="modal-card notification-prompt">
        <h3 id="notif-title">Turn on order notifications?</h3>
        {blocked ? (
          <p>
            Notifications are blocked. Turn them on in your phone or browser settings for this app, then reopen it.
          </p>
        ) : (
          <p>Get a notification with the party name, bill and builty number whenever a new order is entered.</p>
        )}
        <div className="notification-prompt-actions">
          {blocked ? (
            <button type="button" className="primary-button" onClick={() => setVisible(false)}>
              OK
            </button>
          ) : (
            <>
              <button type="button" className="ghost-button" onClick={later}>
                Not now
              </button>
              <button type="button" className="primary-button" onClick={allow}>
                Allow notifications
              </button>
            </>
          )}
        </div>
      </div>
    </div>
  );
};
