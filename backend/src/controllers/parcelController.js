import bcrypt from "bcryptjs";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { env } from "../config/env.js";
import { Parcel } from "../models/Parcel.js";
import { createError, sendSuccess } from "../utils/apiResponse.js";
import { PARCEL_STATUS } from "../utils/constants.js";
import { attachTransportRefs, getTransportRef } from "../services/transportCache.js";

// Only the fields the frontend reads. Keeps the payload and BSON decode small.
const listProjection = {
  supplierName: 1,
  receiverName: 1,
  transportId: 1,
  billNumber: 1,
  builtyNumber: 1,
  lotNumber: 1,
  date: 1,
  status: 1,
  openedDate: 1,
};

const MAX_SEARCH_LENGTH = 100;

const escapeRegex = (value) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

const fetchParcels = async (query) => {
  const rows = await Parcel.find(query, listProjection)
    .sort({ supplierName: 1, date: -1 })
    .lean();
  return attachTransportRefs(rows);
};

const validateBasePayload = async ({
  date,
  supplierName,
  receiverName,
  transportId,
  billNumber,
  builtyNumber,
  lotNumber,
}) => {
  const transport = await getTransportRef(transportId);

  if (!transport) {
    throw createError("Selected transport does not exist", 400);
  }

  return {
    date,
    supplierName: supplierName.trim(),
    receiverName: receiverName.trim(),
    transportId,
    billNumber: billNumber.trim(),
    builtyNumber: builtyNumber.trim(),
    lotNumber: lotNumber.trim(),
  };
};

const formatCreatePayload = async (body, username) => {
  const payload = await validateBasePayload(body);

  return {
    ...payload,
    isParcelOpened: false,
    openedDate: null,
    status: PARCEL_STATUS.IN_STOCK,
    isDeleted: false,
    deletedAt: null,
    deletedBy: null,
    createdBy: username,
  };
};

const formatEditPayload = (body) => validateBasePayload(body);

const buildReportQuery = (status, search = "") => {
  const query = {
    status,
    isDeleted: false,
  };

  const trimmedSearch = String(search).trim().slice(0, MAX_SEARCH_LENGTH);

  if (trimmedSearch) {
    // Escape user input so it is matched literally (no regex injection or ReDoS).
    query.supplierName = {
      $regex: escapeRegex(trimmedSearch),
      $options: "i",
    };
  }

  return query;
};

const populateOne = async (parcelId) => {
  const parcel = await Parcel.findById(parcelId).lean();
  if (!parcel) return null;
  return {
    ...parcel,
    transportId: await getTransportRef(parcel.transportId),
  };
};

export const createParcel = asyncHandler(async (req, res) => {
  const payload = await formatCreatePayload(req.body, req.user.username);
  const parcel = await Parcel.create(payload);
  const populatedParcel = await populateOne(parcel._id);

  return sendSuccess(res, populatedParcel, "Parcel created successfully", 201);
});

export const getParcels = asyncHandler(async (req, res) => {
  const parcels = await fetchParcels({ isDeleted: false });
  return sendSuccess(res, parcels, "Parcels fetched successfully");
});

const DEFAULT_SUPPLIER_PAGE_SIZE = 20;
const MAX_SUPPLIER_PAGE_SIZE = 100;

const parseIntInRange = (value, fallback, min, max) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.min(parsed, max);
};

// Paginates a report by supplier (?offset=&limit= count suppliers, not rows), so every
// supplier group arrives whole and the frontend's supplier grouping stays correct.
const sendSupplierPage = async (req, res, status, message) => {
  const query = buildReportQuery(status, req.query.search || "");
  const offset = parseIntInRange(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = parseIntInRange(req.query.limit, DEFAULT_SUPPLIER_PAGE_SIZE, 1, MAX_SUPPLIER_PAGE_SIZE);

  // Distinct supplier names are few (hundreds), so sorting them in memory is cheap.
  const suppliers = (await Parcel.distinct("supplierName", query)).sort();
  const pageSuppliers = suppliers.slice(offset, offset + limit);

  // The $in replaces the search regex: pageSuppliers already matched it.
  const rows = pageSuppliers.length
    ? await fetchParcels({ ...query, supplierName: { $in: pageSuppliers } })
    : [];

  const nextOffset = offset + pageSuppliers.length;
  return sendSuccess(res, rows, message, 200, {
    offset,
    limit,
    totalSuppliers: suppliers.length,
    nextOffset,
    hasMore: nextOffset < suppliers.length,
  });
};

export const getOpenedParcelsReport = asyncHandler((req, res) =>
  sendSupplierPage(req, res, PARCEL_STATUS.OPENED, "Opened report fetched successfully")
);

export const getInStockParcelsReport = asyncHandler((req, res) =>
  sendSupplierPage(req, res, PARCEL_STATUS.IN_STOCK, "In-stock report fetched successfully")
);

export const editParcel = asyncHandler(async (req, res) => {
  const parcel = await Parcel.findById(req.params.id);

  if (!parcel) {
    throw createError("Parcel not found", 404);
  }

  if (parcel.isDeleted) {
    throw createError("Deleted parcels cannot be edited", 400);
  }

  if (parcel.status !== PARCEL_STATUS.IN_STOCK) {
    throw createError("Only in-stock parcels can be edited", 400);
  }

  const payload = await formatEditPayload(req.body);

  Object.assign(parcel, payload, {
    updatedBy: req.user.username,
  });

  await parcel.save();

  const populatedParcel = await populateOne(parcel._id);
  return sendSuccess(res, populatedParcel, "Parcel updated successfully");
});

export const markParcelOpened = asyncHandler(async (req, res) => {
  const parcel = await Parcel.findById(req.params.id);

  if (!parcel) {
    throw createError("Parcel not found", 404);
  }

  if (parcel.isDeleted) {
    throw createError("Deleted parcels cannot be opened", 400);
  }

  if (parcel.status !== PARCEL_STATUS.IN_STOCK) {
    throw createError("Only in-stock parcels can be marked as opened", 400);
  }

  parcel.isParcelOpened = true;
  parcel.status = PARCEL_STATUS.OPENED;
  parcel.openedDate = new Date();
  parcel.updatedBy = req.user.username;

  await parcel.save();

  const populatedParcel = await populateOne(parcel._id);
  return sendSuccess(res, populatedParcel, "Parcel marked as opened successfully");
});

export const deleteParcel = asyncHandler(async (req, res) => {
  const isPasswordValid = await bcrypt.compare(req.body.confirmPassword || "", env.deletePasswordHash);

  if (!isPasswordValid) {
    throw createError("Incorrect password", 401);
  }

  const parcel = await Parcel.findById(req.params.id);

  if (!parcel) {
    throw createError("Parcel not found", 404);
  }

  if (parcel.isDeleted) {
    throw createError("Parcel has already been deleted", 400);
  }

  if (parcel.status !== PARCEL_STATUS.OPENED) {
    throw createError("Only opened parcels can be deleted", 400);
  }

  parcel.isDeleted = true;
  parcel.deletedAt = new Date();
  parcel.deletedBy = req.user.username;
  parcel.updatedBy = req.user.username;

  await parcel.save();

  return sendSuccess(res, null, "Parcel deleted successfully");
});

export const cleanupDeletedParcels = asyncHandler(async (req, res) => {
  if (!env.enableDeletedParcelCleanup) {
    throw createError("Deleted parcel cleanup is not enabled", 403);
  }

  const thresholdDate = new Date(Date.now() - 30 * 24 * 60 * 60 * 1000);
  const result = await Parcel.deleteMany({
    isDeleted: true,
    deletedAt: {
      $lte: thresholdDate,
    },
  });

  return sendSuccess(
    res,
    {
      deletedCount: result.deletedCount,
      thresholdDate,
    },
    "Deleted parcel cleanup completed successfully"
  );
});
