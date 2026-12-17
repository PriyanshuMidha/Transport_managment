import bcrypt from "bcryptjs";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { env } from "../config/env.js";
import { Parcel } from "../models/Parcel.js";
import { createError, sendSuccess } from "../utils/apiResponse.js";
import { PARCEL_STATUS } from "../utils/constants.js";
import { attachTransportRefs, getTransportRef } from "../services/transportCache.js";
import { clearReportCache, getCachedReport, setCachedReport } from "../services/reportCache.js";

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
  clearReportCache();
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

// One aggregation = one round trip to MongoDB. When the database is far from the server,
// each round trip costs hundreds of ms, so this matters more than raw query time.
// It finds the sorted list of matching suppliers, counts them, takes one page of names,
// and pulls that page's rows, all in a single request.
const querySupplierPage = async (query, offset, limit) => {
  // Rows for the page: same filters minus the search, since the names already matched it.
  const { supplierName: _search, ...rowFilter } = query;

  const [result] = await Parcel.aggregate([
    { $match: query },
    { $group: { _id: "$supplierName" } },
    { $sort: { _id: 1 } },
    {
      $facet: {
        total: [{ $count: "n" }],
        page: [
          { $skip: offset },
          { $limit: limit },
          { $group: { _id: null, names: { $push: "$_id" } } },
          {
            $lookup: {
              from: Parcel.collection.name,
              let: { names: "$names" },
              pipeline: [
                { $match: rowFilter },
                { $match: { $expr: { $in: ["$supplierName", "$$names"] } } },
                { $sort: { supplierName: 1, date: -1 } },
                { $project: listProjection },
              ],
              as: "rows",
            },
          },
        ],
      },
    },
  ]);

  const page = result.page[0];
  return {
    totalSuppliers: result.total[0]?.n ?? 0,
    pageSupplierCount: page?.names.length ?? 0,
    rows: page?.rows ?? [],
  };
};

// Paginates a report by supplier (?offset=&limit= count suppliers, not rows), so every
// supplier group arrives whole and the frontend's supplier grouping stays correct.
const sendSupplierPage = async (req, res, status, message) => {
  const started = performance.now();
  const query = buildReportQuery(status, req.query.search || "");
  const offset = parseIntInRange(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = parseIntInRange(req.query.limit, DEFAULT_SUPPLIER_PAGE_SIZE, 1, MAX_SUPPLIER_PAGE_SIZE);

  const cacheKey = JSON.stringify([status, query.supplierName?.$regex ?? "", offset, limit]);
  let page = getCachedReport(cacheKey);
  const cacheHit = Boolean(page);
  let dbMs = 0;

  if (!page) {
    const { totalSuppliers, pageSupplierCount, rows } = await querySupplierPage(query, offset, limit);
    dbMs = performance.now() - started;
    const nextOffset = offset + pageSupplierCount;
    page = {
      data: await attachTransportRefs(rows),
      meta: { offset, limit, totalSuppliers, nextOffset, hasMore: nextOffset < totalSuppliers },
    };
    setCachedReport(cacheKey, page);
  }

  // Visible in the browser's DevTools (Network > Timing): splits server time from network time.
  res.set(
    "Server-Timing",
    `cache;desc=${cacheHit ? "hit" : "miss"}, db;dur=${dbMs.toFixed(1)}, app;dur=${(performance.now() - started).toFixed(1)}`
  );
  if (req.headers.origin) {
    // CORS already rejected disallowed origins; let allowed ones read the timings.
    res.set("Timing-Allow-Origin", req.headers.origin);
  }

  return sendSuccess(res, page.data, message, 200, page.meta);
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
  clearReportCache();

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
  clearReportCache();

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
  clearReportCache();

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
  clearReportCache();

  return sendSuccess(
    res,
    {
      deletedCount: result.deletedCount,
      thresholdDate,
    },
    "Deleted parcel cleanup completed successfully"
  );
});
