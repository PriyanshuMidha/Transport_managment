import { asyncHandler } from "../middleware/asyncHandler.js";
import { createError, sendSuccess } from "../utils/apiResponse.js";
import { isPushEnabled, registerDevice, unregisterDevice } from "../services/pushService.js";

const readToken = (body) => {
  const token = typeof body?.token === "string" ? body.token.trim() : "";
  if (!token || token.length > 4096) throw createError("A valid device token is required", 400);
  return token;
};

export const addDevice = asyncHandler(async (req, res) => {
  const token = readToken(req.body);
  const platform = ["android", "ios", "web"].includes(req.body.platform) ? req.body.platform : "android";
  await registerDevice({ token, username: req.user.username, platform });
  return sendSuccess(res, { pushEnabled: await isPushEnabled() }, "Device registered", 201);
});

export const removeDevice = asyncHandler(async (req, res) => {
  await unregisterDevice(readToken(req.body));
  return sendSuccess(res, null, "Device removed");
});
