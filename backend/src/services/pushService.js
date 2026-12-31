import { DeviceToken } from "../models/DeviceToken.js";

// Push notifications through Firebase Cloud Messaging (FCM). They reach the phone even
// when the app is closed, which polling from inside the app cannot do.
//
// Configure with FIREBASE_SERVICE_ACCOUNT: the service-account JSON from Firebase
// (Project settings -> Service accounts -> Generate new private key), pasted as-is or
// base64-encoded. Without it, push is off and everything else works as before.

const FCM_BATCH_SIZE = 500; // FCM's limit per multicast call
const DEAD_TOKEN_CODES = new Set([
  "messaging/registration-token-not-registered",
  "messaging/invalid-registration-token",
  "messaging/invalid-argument",
]);

let sender; // async ({ tokens, title, body, data }) => [{ success, errorCode }] per token
let initPromise;

const parseServiceAccount = (raw) => {
  const text = raw.trim().startsWith("{") ? raw : Buffer.from(raw, "base64").toString("utf8");
  return JSON.parse(text);
};

const createFirebaseSender = async () => {
  const raw = process.env.FIREBASE_SERVICE_ACCOUNT;
  if (!raw) return null;

  try {
    const { initializeApp, cert, getApps } = await import("firebase-admin/app");
    const { getMessaging } = await import("firebase-admin/messaging");
    const app = getApps()[0] || initializeApp({ credential: cert(parseServiceAccount(raw)) });
    const messaging = getMessaging(app);

    return async ({ tokens, title, body, data }) => {
      const result = await messaging.sendEachForMulticast({
        tokens,
        notification: { title, body },
        data,
        android: {
          priority: "high",
          notification: { channelId: "orders", sound: "default" },
        },
      });
      return result.responses.map((r) => ({ success: r.success, errorCode: r.error?.code }));
    };
  } catch (error) {
    console.error("Push notifications disabled: FIREBASE_SERVICE_ACCOUNT is invalid", error.message);
    return null;
  }
};

const getSender = async () => {
  if (sender !== undefined) return sender;
  initPromise ||= createFirebaseSender().then((created) => {
    sender = created;
    return created;
  });
  return initPromise;
};

export const isPushEnabled = async () => Boolean(await getSender());

// Tests swap in a fake sender. Pass undefined to go back to the real one.
export const setPushSender = (fake) => {
  sender = fake;
  initPromise = fake === undefined ? undefined : Promise.resolve(fake);
};

export const registerDevice = async ({ token, username, platform }) =>
  DeviceToken.findOneAndUpdate(
    { token },
    { token, username, platform: platform || "android", lastSeenAt: new Date() },
    { upsert: true, new: true, setDefaultsOnInsert: true }
  );

export const unregisterDevice = (token) => DeviceToken.deleteOne({ token });

const describeParcel = (parcel) => {
  const parts = [];
  if (parcel.billNumber) parts.push(`Bill ${parcel.billNumber}`);
  if (parcel.builtyNumber) parts.push(`Builty ${parcel.builtyNumber}`);
  if (parcel.transportId?.name) parts.push(parcel.transportId.name);
  return parts.join(" · ");
};

// Sends "New order" to every registered phone except the one that entered it.
// Returns how many phones it was sent to. Never throws: a push failure must not fail the save.
export const notifyNewParcel = async (parcel, { excludeToken } = {}) => {
  try {
    const send = await getSender();
    if (!send) return 0;

    const query = excludeToken ? { token: { $ne: excludeToken } } : {};
    const tokens = (await DeviceToken.find(query, { token: 1 }).lean()).map((d) => d.token);
    if (tokens.length === 0) return 0;

    const title = `New order: ${parcel.supplierName}`;
    const body = [describeParcel(parcel), parcel.createdBy ? `by ${parcel.createdBy}` : ""]
      .filter(Boolean)
      .join(" · ");
    const data = { parcelId: String(parcel._id), type: "new-order" };

    let delivered = 0;
    const dead = [];
    for (let i = 0; i < tokens.length; i += FCM_BATCH_SIZE) {
      const batch = tokens.slice(i, i + FCM_BATCH_SIZE);
      const results = await send({ tokens: batch, title, body, data });
      results.forEach((r, index) => {
        if (r.success) delivered += 1;
        else if (DEAD_TOKEN_CODES.has(r.errorCode)) dead.push(batch[index]);
      });
    }

    if (dead.length > 0) await DeviceToken.deleteMany({ token: { $in: dead } });
    return delivered;
  } catch (error) {
    console.error("Push notification failed", error.message);
    return 0;
  }
};
