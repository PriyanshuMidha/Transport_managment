import { apiClient } from "./client";

export const createParcel = async (payload) => {
  const response = await apiClient.post("/parcels", payload);
  return response.data;
};

export const getAllParcels = async () => {
  const response = await apiClient.get("/parcels");
  return response.data;
};

// Reports page by supplier. offset/limit count suppliers, not rows.
// Resolves to { data: rows, meta: { offset, limit, totalSuppliers, nextOffset, hasMore } }.
const getSupplierReport = (path, { search = "", offset = 0, limit } = {}) => {
  const query = new URLSearchParams();

  if (search.trim()) {
    query.set("search", search.trim());
  }
  query.set("offset", String(offset));
  if (limit) {
    query.set("limit", String(limit));
  }

  return apiClient.get(`${path}?${query.toString()}`);
};

export const getOpenedReport = (params) => getSupplierReport("/parcels/report/opened", params);

export const getInStockReport = (params) => getSupplierReport("/parcels/report/in-stock", params);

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
