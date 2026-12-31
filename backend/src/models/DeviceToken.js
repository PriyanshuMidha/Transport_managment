import mongoose from "mongoose";

// One row per phone that allowed notifications. The FCM token identifies the app install;
// it changes when the app is reinstalled or its data is cleared.
const deviceTokenSchema = new mongoose.Schema(
  {
    token: { type: String, required: true, unique: true, trim: true },
    username: { type: String, required: true },
    platform: { type: String, default: "android" },
    lastSeenAt: { type: Date, default: Date.now },
  },
  { timestamps: true }
);

export const DeviceToken = mongoose.model("DeviceToken", deviceTokenSchema);
