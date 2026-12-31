import bcrypt from "bcryptjs";
import { asyncHandler } from "../middleware/asyncHandler.js";
import { env } from "../config/env.js";
import { Parcel } from "../models/Parcel.js";
import { createError, sendSuccess } from "../utils/apiResponse.js";
import { PARCEL_STATUS } from "../utils/constants.js";
import { attachTransportRefs, getTransportRef } from "../services/transportCache.js";
import { clearReportCache, getCachedReport, setCachedReport } from "../services/reportCache.js";
import { notifyNewParcel } from "../services/pushService.js";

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
  createdAt: 1,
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
    // One box searches party (supplier) name, bill number and builty number.
    const pattern = { $regex: escapeRegex(trimmedSearch), $options: "i" };
    query.$or = [{ supplierName: pattern }, { billNumber: pattern }, { builtyNumber: pattern }];
  }

  return query;
};

const exactMatch = (value) => ({ $regex: `^${escapeRegex(value)}$`, $options: "i" });

// An order counts as already present when another live parcel has the same party and
// bill number, or the same builty number with the same transport (case-insensitive).
// The client can still save it on purpose by resending with allowDuplicate: true.
const assertNotDuplicate = async (payload, { allowDuplicate, excludeId } = {}) => {
  if (allowDuplicate === true || allowDuplicate === "true") return;

  const existing = await Parcel.findOne(
    {
      isDeleted: false,
      ...(excludeId && { _id: { $ne: excludeId } }),
      $or: [
        { supplierName: exactMatch(payload.supplierName), billNumber: exactMatch(payload.billNumber) },
        { builtyNumber: exactMatch(payload.builtyNumber), transportId: payload.transportId },
      ],
    },
    { supplierName: 1, billNumber: 1, builtyNumber: 1, lotNumber: 1, transportId: 1, status: 1, createdAt: 1, createdBy: 1 }
  ).lean();

  if (!existing) return;

  const transport = await getTransportRef(existing.transportId);
  throw createError("This order is already present", 409, {
    code: "DUPLICATE_ORDER",
    existing: { ...existing, transportId: transport },
  });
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
  await assertNotDuplicate(payload, { allowDuplicate: req.body.allowDuplicate });
  const parcel = await Parcel.create(payload);
  clearReportCache();
  const populatedParcel = await populateOne(parcel._id);

  // Fire and forget: the phone that saved the order gets its answer without waiting on FCM.
  const excludeToken = typeof req.body.deviceToken === "string" ? req.body.deviceToken : undefined;
  notifyNewParcel(populatedParcel, { excludeToken });

  return sendSuccess(res, populatedParcel, "Parcel created successfully", 201);
});

export const getParcels = asyncHandler(async (req, res) => {
  const parcels = await fetchParcels({ isDeleted: false });
  return sendSuccess(res, parcels, "Parcels fetched successfully");
});

const DEFAULT_PAGE_SIZE = 50;
const MAX_PAGE_SIZE = 200;

const parseIntInRange = (value, fallback, min, max) => {
  const parsed = Number.parseInt(value, 10);
  if (!Number.isFinite(parsed) || parsed < min) return fallback;
  return Math.min(parsed, max);
};

const parseDateParam = (value) => {
  if (!value) return null;
  const parsed = new Date(String(value));
  return Number.isNaN(parsed.getTime()) ? null : parsed;
};

// Each report is ordered by the moment that matters for it: in-stock by when the parcel
// was entered, opened by when it was opened. Newest first; _id breaks ties.
const REPORT_SORT_FIELD = {
  [PARCEL_STATUS.IN_STOCK]: "createdAt",
  [PARCEL_STATUS.OPENED]: "openedDate",
};

// One aggregation = one round trip to MongoDB (count + page together).
const queryReportPage = async (query, sortField, offset, limit) => {
  const [result] = await Parcel.aggregate([
    { $match: query },
    {
      $facet: {
        total: [{ $count: "n" }],
        rows: [
          { $sort: { [sortField]: -1, _id: -1 } },
          { $skip: offset },
          { $limit: limit },
          { $project: listProjection },
        ],
      },
    },
  ]);

  return { total: result.total[0]?.n ?? 0, rows: result.rows };
};

// Paginates a report by rows, newest first (?offset=&limit= count rows).
// Optional filters: ?search= (supplier, bill or builty number) and ?from=&to= (ISO
// timestamps bounding the report's date field; the frontend sends a local day's bounds).
const sendReportPage = async (req, res, status, message) => {
  const started = performance.now();
  const sortField = REPORT_SORT_FIELD[status];
  const query = buildReportQuery(status, req.query.search || "");
  const from = parseDateParam(req.query.from);
  const to = parseDateParam(req.query.to);
  if (from || to) {
    query[sortField] = { ...(from && { $gte: from }), ...(to && { $lt: to }) };
  }
  const offset = parseIntInRange(req.query.offset, 0, 0, Number.MAX_SAFE_INTEGER);
  const limit = parseIntInRange(req.query.limit, DEFAULT_PAGE_SIZE, 1, MAX_PAGE_SIZE);

  const cacheKey = JSON.stringify([
    status,
    String(req.query.search || "").trim().slice(0, MAX_SEARCH_LENGTH).toLowerCase(),
    from?.toISOString() ?? "",
    to?.toISOString() ?? "",
    offset,
    limit,
  ]);
  let page = getCachedReport(cacheKey);
  const cacheHit = Boolean(page);
  let dbMs = 0;

  if (!page) {
    const { total, rows } = await queryReportPage(query, sortField, offset, limit);
    dbMs = performance.now() - started;
    const nextOffset = offset + rows.length;
    page = {
      data: await attachTransportRefs(rows),
      meta: { offset, limit, total, nextOffset, hasMore: nextOffset < total },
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
  sendReportPage(req, res, PARCEL_STATUS.OPENED, "Opened report fetched successfully")
);

export const getInStockParcelsReport = asyncHandler((req, res) =>
  sendReportPage(req, res, PARCEL_STATUS.IN_STOCK, "In-stock report fetched successfully")
);

const RECENT_LIMIT = 20;

// Parcels entered after ?since= (ISO timestamp), oldest first, for new-order notifications.
// Without since, returns nothing but the server's clock, so clients start from "now".
export const getRecentParcels = asyncHandler(async (req, res) => {
  const serverTime = new Date();
  const since = parseDateParam(req.query.since);
  const data = since
    ? await attachTransportRefs(
        await Parcel.find({ isDeleted: false, createdAt: { $gt: since } }, { ...listProjection, createdAt: 1, createdBy: 1 })
          .sort({ createdAt: 1, _id: 1 })
          .limit(RECENT_LIMIT)
          .lean()
      )
    : [];
  return sendSuccess(res, data, "Recent parcels fetched successfully", 200, { serverTime: serverTime.toISOString() });
});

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
  await assertNotDuplicate(payload, { allowDuplicate: req.body.allowDuplicate, excludeId: parcel._id });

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
