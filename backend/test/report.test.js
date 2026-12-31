import "./setup.js";
import { afterAll, beforeAll, describe, expect, it } from "vitest";
import mongoose from "mongoose";
import request from "supertest";
import { createApp } from "../src/app.js";
import { Transport } from "../src/models/Transport.js";
import { Parcel } from "../src/models/Parcel.js";
import { connectTestDb, credentials, startTestServer } from "./setup.js";

let app; // http.Server from startTestServer, bound to 127.0.0.1
let token;
let transportId;

const auth = (req) => req.set("Authorization", `Bearer ${token}`);

// Unique bill/builty by default, so tests only hit the duplicate check on purpose.
let parcelSeq = 0;
const createParcel = (overrides = {}) => {
  parcelSeq += 1;
  return auth(request(app).post("/api/parcels")).send({
    date: "2026-01-01",
    supplierName: "Acme",
    receiverName: "Bob",
    transportId,
    billNumber: `B-${parcelSeq}`,
    builtyNumber: `BT-${parcelSeq}`,
    lotNumber: "L1",
    ...overrides,
  });
};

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
  it("lists newest entries first, not alphabetically, with row-based meta", async () => {
    const page1 = await auth(request(app).get("/api/parcels/report/in-stock?search=a&offset=0&limit=4"));
    expect(page1.status).toBe(200);
    // Entered order was Alpha, Alpha, Beta, Beta, Gamma, Gamma: newest (Gamma) comes first.
    expect(page1.body.data.map((r) => r.billNumber)).toEqual(["Gamma-1", "Gamma-0", "Beta-1", "Beta-0"]);
    expect(page1.body.meta).toEqual({ offset: 0, limit: 4, total: 6, nextOffset: 4, hasMore: true });

    const page2 = await auth(request(app).get("/api/parcels/report/in-stock?search=a&offset=4&limit=4"));
    expect(page2.body.data.map((r) => r.billNumber)).toEqual(["Alpha-1", "Alpha-0"]);
    expect(page2.body.meta).toEqual({ offset: 4, limit: 4, total: 6, nextOffset: 6, hasMore: false });
  });

  it("puts a newly entered Z supplier at the top", async () => {
    await createParcel({ supplierName: "Zulu", billNumber: "Z-1" });
    const res = await auth(request(app).get("/api/parcels/report/in-stock?limit=1"));
    expect(res.body.data[0].supplierName).toBe("Zulu");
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
        "createdAt",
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
    expect(bad.body.meta.limit).toBe(50);

    const negative = await auth(request(app).get("/api/parcels/report/in-stock?offset=-5"));
    expect(negative.body.meta.offset).toBe(0);

    const big = await auth(request(app).get("/api/parcels/report/in-stock?limit=5000"));
    expect(big.body.meta.limit).toBe(200);
  });

  it("returns an empty page past the end", async () => {
    const res = await auth(request(app).get("/api/parcels/report/in-stock?offset=999"));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(res.body.meta.hasMore).toBe(false);
  });

  it("does not list opened or deleted parcels", async () => {
    const created = await createParcel({ supplierName: "Delta" });
    await auth(request(app).patch(`/api/parcels/${created.body.data._id}/open`));

    const res = await auth(request(app).get("/api/parcels/report/in-stock?search=Delta"));
    expect(res.body.data).toEqual([]);
    expect(res.body.meta.total).toBe(0);
  });
});

describe("day filter (from/to)", () => {
  it("keeps only parcels entered within the range", async () => {
    const old = await createParcel({ supplierName: "OldDay", billNumber: "OLD-1" });
    // Raw driver call: Mongoose treats createdAt as immutable.
    await Parcel.collection.updateOne({ _id: new mongoose.Types.ObjectId(old.body.data._id) }, { $set: { createdAt: new Date("2026-03-10T10:00:00Z") } });
    await createParcel({ supplierName: "OldDay", billNumber: "NEW-1" }); // clears the report cache

    const day = await auth(
      request(app).get("/api/parcels/report/in-stock?from=2026-03-10T00:00:00.000Z&to=2026-03-11T00:00:00.000Z")
    );
    expect(day.body.data.map((r) => r.billNumber)).toEqual(["OLD-1"]);

    const notThatDay = await auth(
      request(app).get("/api/parcels/report/in-stock?search=OldDay&from=2026-03-11T00:00:00.000Z")
    );
    expect(notThatDay.body.data.map((r) => r.billNumber)).toEqual(["NEW-1"]);
  });

  it("ignores invalid dates", async () => {
    const res = await auth(request(app).get("/api/parcels/report/in-stock?from=not-a-date&limit=1"));
    expect(res.status).toBe(200);
    expect(res.body.data).toHaveLength(1);
  });
});

describe("report search", () => {
  it("matches supplier name case-insensitively", async () => {
    const res = await auth(request(app).get("/api/parcels/report/in-stock?search=alp"));
    expect(res.body.data.every((r) => r.supplierName === "Alpha")).toBe(true);
    expect(res.body.data).toHaveLength(2);
  });

  it("matches bill number and builty number too", async () => {
    await createParcel({ supplierName: "Searchy", billNumber: "INV-7781", builtyNumber: "GR-5521" });
    const byBill = await auth(request(app).get("/api/parcels/report/in-stock?search=inv-778"));
    expect(byBill.body.data.map((r) => r.supplierName)).toEqual(["Searchy"]);
    const byBuilty = await auth(request(app).get("/api/parcels/report/in-stock?search=GR-552"));
    expect(byBuilty.body.data.map((r) => r.supplierName)).toEqual(["Searchy"]);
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

  it("lists most recently opened first", async () => {
    const page1 = await auth(request(app).get("/api/parcels/report/opened?search=Open&limit=2"));
    expect(page1.status).toBe(200);
    expect(page1.body.meta).toEqual({ offset: 0, limit: 2, total: 3, nextOffset: 2, hasMore: true });
    expect(page1.body.data.map((r) => r.supplierName)).toEqual(["OpenC", "OpenB"]);
    expect(page1.body.data.every((r) => r.status === "OPENED" && r.openedDate)).toBe(true);

    const page2 = await auth(request(app).get("/api/parcels/report/opened?search=Open&limit=2&offset=2"));
    expect(page2.body.data.map((r) => r.supplierName)).toEqual(["OpenA"]);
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
    expect(a.body.data[0]._id).not.toBe(b.body.data[0]._id);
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

describe("GET /api/parcels/recent (new-order notifications)", () => {
  it("without since returns no rows and the server time to start from", async () => {
    const res = await auth(request(app).get("/api/parcels/recent"));
    expect(res.status).toBe(200);
    expect(res.body.data).toEqual([]);
    expect(Number.isNaN(Date.parse(res.body.meta.serverTime))).toBe(false);
  });

  it("returns parcels entered after since, oldest first, with who entered them", async () => {
    const start = await auth(request(app).get("/api/parcels/recent"));
    const since = start.body.meta.serverTime;
    await new Promise((r) => setTimeout(r, 5));
    await createParcel({ supplierName: "Notify1", billNumber: "N-1" });
    await createParcel({ supplierName: "Notify2", billNumber: "N-2" });

    const res = await auth(request(app).get(`/api/parcels/recent?since=${encodeURIComponent(since)}`));
    expect(res.body.data.map((r) => r.supplierName)).toEqual(["Notify1", "Notify2"]);
    expect(res.body.data[0].createdBy).toBe(credentials.admin.username);
    expect(res.body.data[0].transportId.name).toBe("ReportTransport");

    const none = await auth(request(app).get(`/api/parcels/recent?since=${encodeURIComponent(res.body.data[1].createdAt)}`));
    expect(none.body.data).toEqual([]);
  });

  it("requires login", async () => {
    const res = await request(app).get("/api/parcels/recent");
    expect(res.status).toBe(401);
  });
});

describe("duplicate orders", () => {
  it("rejects the same party + bill number with details of the existing order", async () => {
    const first = await createParcel({ supplierName: "Dup Traders", billNumber: "DUP-100" });
    expect(first.status).toBe(201);

    const again = await createParcel({ supplierName: "dup traders ", billNumber: "dup-100" });
    expect(again.status).toBe(409);
    expect(again.body.message).toBe("This order is already present");
    expect(again.body.details.code).toBe("DUPLICATE_ORDER");
    expect(again.body.details.existing).toMatchObject({
      supplierName: "Dup Traders",
      billNumber: "DUP-100",
      createdBy: credentials.admin.username,
      transportId: { name: "ReportTransport" },
    });
  });

  it("rejects the same builty number on the same transport", async () => {
    await createParcel({ supplierName: "Builty One", builtyNumber: "GR-777" });
    const again = await createParcel({ supplierName: "Builty Two", builtyNumber: "gr-777" });
    expect(again.status).toBe(409);
  });

  it("allows the same builty number on a different transport", async () => {
    const other = await Transport.create({ name: "OtherCarrier", normalizedName: "othercarrier" });
    await createParcel({ supplierName: "Carrier A", builtyNumber: "GR-888" });
    const res = await createParcel({ supplierName: "Carrier B", builtyNumber: "GR-888", transportId: other._id.toString() });
    expect(res.status).toBe(201);
  });

  it("saves anyway when allowDuplicate is true", async () => {
    await createParcel({ supplierName: "Twice Ltd", billNumber: "TW-1" });
    const res = await createParcel({ supplierName: "Twice Ltd", billNumber: "TW-1", allowDuplicate: true });
    expect(res.status).toBe(201);
  });

  it("checks edits too, but not against the parcel itself", async () => {
    const a = await createParcel({ supplierName: "Edit A", billNumber: "EA-1", builtyNumber: "EA-B1" });
    const b = await createParcel({ supplierName: "Edit B", billNumber: "EB-1", builtyNumber: "EB-B1" });
    const body = (overrides) => ({
      date: "2026-01-01",
      supplierName: "Edit B",
      receiverName: "Bob",
      transportId,
      billNumber: "EB-1",
      builtyNumber: "EB-B1",
      lotNumber: "L2",
      ...overrides,
    });

    const same = await auth(request(app).patch(`/api/parcels/${b.body.data._id}`)).send(body());
    expect(same.status).toBe(200);

    const clash = await auth(request(app).patch(`/api/parcels/${b.body.data._id}`)).send(
      body({ supplierName: "Edit A", billNumber: "EA-1" })
    );
    expect(clash.status).toBe(409);
    expect(a.status).toBe(201);
  });

  it("ignores deleted parcels", async () => {
    const created = await createParcel({ supplierName: "Gone Co", billNumber: "GONE-1" });
    await auth(request(app).patch(`/api/parcels/${created.body.data._id}/open`));
    await auth(request(app).delete(`/api/parcels/${created.body.data._id}`)).send({ confirmPassword: credentials.deletePassword });
    const res = await createParcel({ supplierName: "Gone Co", billNumber: "GONE-1" });
    expect(res.status).toBe(201);
  });
});
