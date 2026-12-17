import { asyncHandler } from "../middleware/asyncHandler.js";
import { Transport } from "../models/Transport.js";
import { createError, sendSuccess } from "../utils/apiResponse.js";
import { listTransports, refreshTransportCache } from "../services/transportCache.js";
import { clearReportCache } from "../services/reportCache.js";

export const getTransports = asyncHandler(async (req, res) => {
  // Served from memory: the frontend only needs _id and name.
  const transports = await listTransports();
  return sendSuccess(res, transports, "Transports fetched successfully");
});

export const createTransport = asyncHandler(async (req, res) => {
  const name = req.body.name.trim();
  const normalizedName = name.toLowerCase();
  const existingTransport = await Transport.findOne({ normalizedName });

  if (existingTransport) {
    throw createError("Transport name already exists", 409);
  }

  const transport = await Transport.create({ name, normalizedName });
  clearReportCache();
  await refreshTransportCache();
  return sendSuccess(res, transport, "Transport created successfully", 201);
});
