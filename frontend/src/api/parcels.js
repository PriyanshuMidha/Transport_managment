import { apiClient } from "./client";
import { getPushToken } from "../hooks/usePushNotifications";

// deviceToken tells the server which phone saved the order, so that phone gets no push.
export const createParcel = async (payload) => {
  const deviceToken = getPushToken();
  const response = await apiClient.post("/parcels", deviceToken ? { ...payload, deviceToken } : payload);
  return response.data;
};

export const getAllParcels = async () => {
  const response = await apiClient.get("/parcels");
  return response.data;
};

// Reports page by rows, newest first. offset/limit count rows.
// from/to are ISO timestamps bounding the report day (in-stock: entered, opened: opened).
// Resolves to { data: rows, meta: { offset, limit, total, nextOffset, hasMore } }.
const getReport = (path, { search = "", from, to, offset = 0, limit } = {}) => {
  const query = new URLSearchParams();

  if (search.trim()) {
    query.set("search", search.trim());
  }
  if (from) query.set("from", from);
  if (to) query.set("to", to);
  query.set("offset", String(offset));
  if (limit) {
    query.set("limit", String(limit));
  }

  return apiClient.get(`${path}?${query.toString()}`);
};

export const getOpenedReport = (params) => getReport("/parcels/report/opened", params);

export const getInStockReport = (params) => getReport("/parcels/report/in-stock", params);

// Parcels entered after `since` (ISO). Without since: no rows, just meta.serverTime.
export const getRecentParcels = (since) =>
  apiClient.get(since ? `/parcels/recent?since=${encodeURIComponent(since)}` : "/parcels/recent");

export const markParcelOpened = async (parcelId) => {
  const response = await apiClient.patch(`/parcels/${parcelId}/open`);
  return response.data;
};

export const updateParcel = async (parcelId, payload) => {
  const response = await apiClient.patch(`/parcels/${parcelId}`, payload);
  return response.data;
};

export const deleteParcel = async (parcelId, confirmPassword) => {
  const response = await apiClient.delete(`/parcels/${parcelId}`, { confirmPassword });
  return response.data;
};
