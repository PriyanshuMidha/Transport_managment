import "./setup.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mongoose from "mongoose";
import request from "supertest";
import { createApp } from "../src/app.js";
import { Transport } from "../src/models/Transport.js";
import { connectTestDb, credentials, startTestServer } from "./setup.js";

let app; // http.Server from startTestServer, bound to 127.0.0.1
let token;
let transportId;

const auth = (req) => req.set("Authorization", `Bearer ${token}`);

const createParcel = (overrides = {}) =>
  auth(request(app).post("/api/parcels")).send({
    date: "2026-01-01",
    supplierName: "Acme",
    receiverName: "Bob",
    transportId,
    billNumber: "B1",
    builtyNumber: "BT1",
    lotNumber: "L1",
    ...overrides,
  });

beforeAll(async () => {
  await connectTestDb("report");
  app = await startTestServer(createApp());

  const transport = await Transport.create({ name: "ReportTransport", normalizedName: "reporttransport" });
  transportId = transport._id.toString();

  const login = await request(app).post("/api/auth/login").send(credentials.admin);
  token = login.body.data.token;

  // 3 suppliers x 2 parcels each, all in stock.
  for (const supplierName of ["Alpha", "Beta", "Gamma"]) {
    for (let i = 0; i < 2; i++) {
      const res = await createParcel({ supplierName, billNumber: `${supplierName}-${i}` });
      expect(res.status).toBe(201);
    }
  }
});

afterAll(async () => {
  await mongoose.connection.dropDatabase();
  await new Promise((resolve) => app.close(resolve));
  await mongoose.disconnect();
});

describe("GET /api/parcels/report/in-stock pagination", () => {
  it("returns whole supplier groups per page with meta", async () => {
    const page1 = await auth(request(app).get("/api/parcels/report/in-stock?offset=0&limit=2"));
    expect(page1.status).toBe(200);
    expect(page1.body.meta).toEqual({ offset: 0, limit: 2, totalSuppliers: 3, nextOffset: 2, hasMore: true });
    expect([...new Set(page1.body.data.map((r) => r.supplierName))]).toEqual(["Alpha", "Beta"]);
    expect(page1.body.data).toHaveLength(4);

    const page2 = await auth(request(app).get(`/api/parcels/report/in-stock?offset=${page1.body.meta.nextOffset}&limit=2`));
    expect(page2.body.meta).toEqual({ offset: 2, limit: 2, totalSuppliers: 3, nextOffset: 3, hasMore: false });
    expect(page2.body.data.map((r) => r.supplierName)).toEqual(["Gamma", "Gamma"]);
  });

  it("can reload everything already loaded in one call (offset 0, larger limit)", async () => {
    const res = await auth(request(app).get("/api/parcels/report/in-stock?offset=0&limit=3"));
    expect(res.body.data).toHaveLength(6);
    expect(res.body.meta.hasMore).toBe(false);
  });

  it("returns only the fields the UI needs, with the transport name attached", async () => {
    const res = await auth(request(app).get("/api/parcels/report/in-stock?limit=1"));
    const row = res.body.data[0];
    expect(row.transportId).toEqual({ _id: transportId, name: "ReportTransport" });
    expect(row).not.toHaveProperty("createdBy");
    expect(row).not.toHaveProperty("isDeleted");
    expect(Object.keys(row).sort()).toEqual(
      [
        "_id",
        "billNumber",
        "builtyNumber",
        "date",
        "lotNumber",
        "openedDate",
        "receiverName",
        "status",
        "supplierName",
        "transportId",
      ].sort()
    );
  });

  it("falls back to defaults for bad offset/limit and clamps large limits", async () => {
    const bad = await auth(request(app).get("/api/parcels/report/in-stock?offset=abc&limit=-3"));
    expect(bad.status).toBe(200);
    expect(bad.body.meta.offset).toBe(0);
    expect(bad.body.meta.limit).toBe(20);

    const negative = await auth(request(app).get("/api/parcels/report/in-stock?offset=-5"));
    expect(negative.body.meta.offset).toBe(0);

    const big = await auth(request(app).get("/api/parcels/report/in-stock?limit=5000"));
    expect(big.body.meta.limit).toBe(100);
  });

  it("returns an empty page past the end", async () => {
    const res = await auth(request(app).get("/api/parcels/report/in-stock?offset=99"));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.meta.hasMore).toBe(false);
  });

  it("does not list opened or deleted parcels", async () => {
    const created = await createParcel({ supplierName: "Delta" });
    await auth(request(app).patch(`/api/parcels/${created.body.data._id}/open`));

    const res = await auth(request(app).get("/api/parcels/report/in-stock?search=Delta"));
    expect(res.body.data).toEqual([]);
    expect(res.body.meta.totalSuppliers).toBe(0);
  });
});

describe("report search", () => {
  it("matches supplier name case-insensitively", async () => {
    const res = await auth(request(app).get("/api/parcels/report/in-stock?search=alp"));
    expect(res.body.data.every((r) => r.supplierName === "Alpha")).toBe(true);
    expect(res.body.data).toHaveLength(2);
  });

  it("treats regex characters literally instead of erroring", async () => {
    for (const search of ["(", "[", "*", "a.p", ".*"]) {
      const res = await auth(request(app).get(`/api/parcels/report/in-stock?search=${encodeURIComponent(search)}`));
      expect(res.status).toBe(200);
      expect(res.body.data).toEqual([]);
    }
  });

  it("applies the same escaping to the opened report", async () => {
    const res = await auth(request(app).get("/api/parcels/report/opened?search=("));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
  });
});

describe("GET /api/parcels/report/opened pagination", () => {
  beforeAll(async () => {
    for (const supplierName of ["OpenA", "OpenB", "OpenC"]) {
      const created = await createParcel({ supplierName });
      await auth(request(app).patch(`/api/parcels/${created.body.data._id}/open`));
    }
  });

  it("pages opened parcels by supplier with the same meta shape", async () => {
    const page1 = await auth(request(app).get("/api/parcels/report/opened?search=Open&limit=2"));
    expect(page1.status).toBe(200);
    expect(page1.body.meta).toEqual({ offset: 0, limit: 2, totalSuppliers: 3, nextOffset: 2, hasMore: true });
    expect(page1.body.data.map((r) => r.supplierName)).toEqual(["OpenA", "OpenB"]);
    expect(page1.body.data.every((r) => r.status === "OPENED" && r.openedDate)).toBe(true);

    const page2 = await auth(request(app).get("/api/parcels/report/opened?search=Open&limit=2&offset=2"));
    expect(page2.body.data.map((r) => r.supplierName)).toEqual(["OpenC"]);
    expect(page2.body.meta.hasMore).toBe(false);
  });

  it("hides soft-deleted opened parcels", async () => {
    const before = await auth(request(app).get("/api/parcels/report/opened?search=OpenA"));
    const parcelId = before.body.data[0]._id;
    const del = await auth(request(app).delete(`/api/parcels/${parcelId}`)).send({
      confirmPassword: credentials.deletePassword,
    });
    expect(del.status).toBe(200);

    const after = await auth(request(app).get("/api/parcels/report/opened?search=OpenA"));
    expect(after.body.data).toEqual([]);
  });
});

describe("transport cache", () => {
  it("picks up a transport created after startup", async () => {
    const created = await auth(request(app).post("/api/transports")).send({ name: "LateTransport" });
    expect(created.status).toBe(201);

    const parcel = await createParcel({ supplierName: "Zeta", transportId: created.body.data._id });
    expect(parcel.status).toBe(201);
    expect(parcel.body.data.transportId.name).toBe("LateTransport");

    const report = await auth(request(app).get("/api/parcels/report/in-stock?search=Zeta"));
    expect(report.body.data[0].transportId.name).toBe("LateTransport");
  });

  it("picks up a transport inserted directly in the DB (e.g. by another instance)", async () => {
    const direct = await Transport.create({ name: "DirectTransport", normalizedName: "directtransport" });
    const parcel = await createParcel({ supplierName: "Eta", transportId: direct._id.toString() });
    expect(parcel.status).toBe(201);
    expect(parcel.body.data.transportId.name).toBe("DirectTransport");
  });

  it("rejects a transport id that does not exist", async () => {
    const res = await createParcel({ transportId: new mongoose.Types.ObjectId().toString() });
    expect(res.status).toBe(400);
    expect(res.body.message).toBe("Selected transport does not exist");
  });
});

describe("report cache", () => {
  const timing = (res) => res.headers["server-timing"] || "";
  const inStock = (q = "") => auth(request(app).get(`/api/parcels/report/in-stock?search=Kappa${q}`));

  it("serves a repeat request from cache, with Server-Timing showing hit/miss", async () => {
    await createParcel({ supplierName: "Kappa" }); // a write clears the cache
    const first = await inStock();
    expect(timing(first)).toContain("cache;desc=miss");
    const second = await inStock();
    expect(timing(second)).toContain("cache;desc=hit");
    expect(second.body).toEqual(first.body);
  });

  it("clears on create so new parcels show up immediately", async () => {
    const before = await inStock();
    await createParcel({ supplierName: "Kappa", billNumber: "K-new" });
    const after = await inStock();
    expect(timing(after)).toContain("cache;desc=miss");
    expect(after.body.data.length).toBe(before.body.data.length + 1);
  });

  it("clears on edit, open and delete", async () => {
    const created = await createParcel({ supplierName: "Kappa", billNumber: "K-edit" });
    const id = created.body.data._id;
    await inStock(); // warm

    await auth(request(app).patch(`/api/parcels/${id}`)).send({
      date: "2026-01-01",
      supplierName: "Kappa",
      receiverName: "Edited",
      transportId,
      billNumber: "K-edit",
      builtyNumber: "BT1",
      lotNumber: "L1",
    });
    const edited = await inStock();
    expect(edited.body.data.find((r) => r._id === id).receiverName).toBe("Edited");

    await auth(request(app).patch(`/api/parcels/${id}/open`));
    const afterOpen = await inStock();
    expect(afterOpen.body.data.find((r) => r._id === id)).toBeUndefined();

    const opened = await auth(request(app).get("/api/parcels/report/opened?search=Kappa"));
    expect(opened.body.data.find((r) => r._id === id)).toBeDefined();
    await auth(request(app).delete(`/api/parcels/${id}`)).send({ confirmPassword: credentials.deletePassword });
    const afterDelete = await auth(request(app).get("/api/parcels/report/opened?search=Kappa"));
    expect(afterDelete.body.data.find((r) => r._id === id)).toBeUndefined();
  });

  it("keeps different pages and searches separate", async () => {
    const a = await auth(request(app).get("/api/parcels/report/in-stock?limit=1&offset=0"));
    const b = await auth(request(app).get("/api/parcels/report/in-stock?limit=1&offset=1"));
    expect(a.body.data[0].supplierName).not.toBe(b.body.data[0].supplierName);
  });
});

describe("GET /api/transports from memory", () => {
  it("returns sorted _id/name and includes newly created transports", async () => {
    const created = await auth(request(app).post("/api/transports")).send({ name: "AaaFirst" });
    expect(created.status).toBe(201);
    const res = await auth(request(app).get("/api/transports"));
    expect(res.status).toBe(200);
    const names = res.body.data.map((t) => t.name);
    expect(names).toContain("AaaFirst");
    expect(names).toEqual([...names].sort((x, y) => x.localeCompare(y)));
    expect(Object.keys(res.body.data[0]).sort()).toEqual(["_id", "name"]);
  });
});

describe("CORS preflight", () => {
  it("lets browsers cache the preflight so each call is one round trip", async () => {
    const origin = process.env.CLIENT_ORIGIN?.split(",")[0]?.trim() || "http://localhost:5173";
    const res = await request(app)
      .options("/api/parcels/report/in-stock")
      .set("Origin", origin)
      .set("Access-Control-Request-Method", "GET")
      .set("Access-Control-Request-Headers", "authorization");
    expect(res.status).toBe(204);
    expect(res.headers["access-control-max-age"]).toBe("86400");
  });
});
