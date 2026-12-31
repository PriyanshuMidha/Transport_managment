import "./setup.js";
import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import mongoose from "mongoose";
import request from "supertest";
import { createApp } from "../src/app.js";
import { Transport } from "../src/models/Transport.js";
import { DeviceToken } from "../src/models/DeviceToken.js";
import { setPushSender } from "../src/services/pushService.js";
import { connectTestDb, credentials, startTestServer } from "./setup.js";

let app;
let token;
let transportId;
let sent;
let failCodes; // token -> FCM error code to simulate

const auth = (req) => req.set("Authorization", `Bearer ${token}`);
const waitFor = async (check, ms = 2000) => {
  const end = Date.now() + ms;
  while (Date.now() < end) {
    if (check()) return;
    await new Promise((r) => setTimeout(r, 20));
  }
  throw new Error("timed out waiting");
};

let seq = 0;
const createParcel = (overrides = {}) => {
  seq += 1;
  return auth(request(app).post("/api/parcels")).send({
    date: "2026-01-01",
    supplierName: "Push Party",
    receiverName: "Bob",
    transportId,
    billNumber: `PB-${seq}`,
    builtyNumber: `PBT-${seq}`,
    lotNumber: "L1",
    ...overrides,
  });
};

beforeAll(async () => {
  await connectTestDb("push");
  app = await startTestServer(createApp());
  const transport = await Transport.create({ name: "PushTransport", normalizedName: "pushtransport" });
  transportId = transport._id.toString();
  const login = await request(app).post("/api/auth/login").send(credentials.admin);
  token = login.body.data.token;
});

afterAll(async () => {
  setPushSender(undefined);
  await new Promise((resolve) => app.close(resolve));
  await mongoose.connection.close();
});

beforeEach(async () => {
  await DeviceToken.deleteMany({});
  sent = [];
  failCodes = {};
  setPushSender(async (message) => {
    sent.push(message);
    return message.tokens.map((t) =>
      failCodes[t] ? { success: false, errorCode: failCodes[t] } : { success: true }
    );
  });
});

describe("devices + push", () => {
  it("requires auth to register a device", async () => {
    const res = await request(app).post("/api/devices").send({ token: "abc" });
    expect(res.status).toBe(401);
  });

  it("registers a device once, even if sent twice", async () => {
    await auth(request(app).post("/api/devices")).send({ token: "phone-1" }).expect(201);
    await auth(request(app).post("/api/devices")).send({ token: "phone-1" }).expect(201);
    const rows = await DeviceToken.find({});
    expect(rows).toHaveLength(1);
    expect(rows[0].username).toBe("admin");
  });

  it("rejects a missing token", async () => {
    await auth(request(app).post("/api/devices")).send({}).expect(400);
  });

  it("sends a push to other phones with order details, not to the phone that saved it", async () => {
    await auth(request(app).post("/api/devices")).send({ token: "phone-a" });
    await auth(request(app).post("/api/devices")).send({ token: "phone-b" });

    await createParcel({ supplierName: "Sri Latika LLP", billNumber: "INV-77", deviceToken: "phone-a" }).expect(201);
    await waitFor(() => sent.length === 1);

    expect(sent[0].tokens).toEqual(["phone-b"]);
    expect(sent[0].title).toBe("New order: Sri Latika LLP");
    expect(sent[0].body).toContain("Bill INV-77");
    expect(sent[0].body).toContain("PushTransport");
    expect(sent[0].body).toContain("by admin");
    expect(sent[0].data.type).toBe("new-order");
  });

  it("removes tokens FCM says are dead", async () => {
    await auth(request(app).post("/api/devices")).send({ token: "alive" });
    await auth(request(app).post("/api/devices")).send({ token: "uninstalled" });
    failCodes.uninstalled = "messaging/registration-token-not-registered";

    await createParcel().expect(201);
    await waitFor(() => sent.length === 1);
    await new Promise((r) => setTimeout(r, 100));

    const left = (await DeviceToken.find({})).map((d) => d.token);
    expect(left).toEqual(["alive"]);
  });

  it("still saves the order when push fails", async () => {
    await auth(request(app).post("/api/devices")).send({ token: "phone-x" });
    setPushSender(async () => {
      throw new Error("FCM down");
    });
    const res = await createParcel();
    expect(res.status).toBe(201);
  });

  it("sends nothing when no phone is registered", async () => {
    await createParcel().expect(201);
    await new Promise((r) => setTimeout(r, 100));
    expect(sent).toHaveLength(0);
  });

  it("unregisters a device on logout", async () => {
    await auth(request(app).post("/api/devices")).send({ token: "phone-z" });
    await auth(request(app).delete("/api/devices")).send({ token: "phone-z" }).expect(200);
    expect(await DeviceToken.countDocuments()).toBe(0);
  });
});
