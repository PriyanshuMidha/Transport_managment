import bcrypt from "bcryptjs";
import mongoose from "mongoose";

process.env.JWT_SECRET = "test-jwt-secret";
process.env.JWT_EXPIRES_IN = "1h";
// TEST_MONGO_URI lets you point tests at a throwaway Mongo instead of the default local one.
process.env.MONGO_URI = process.env.TEST_MONGO_URI || "mongodb://127.0.0.1:27017/transport_stock_test";
process.env.CLIENT_ORIGIN = "http://localhost:5173";
process.env.ADMIN_USERNAME = "admin";
process.env.ADMIN_PASSWORD_HASH = bcrypt.hashSync("adminpass", 4);
process.env.USER_USERNAME = "plazer";
process.env.USER_PASSWORD_HASH = bcrypt.hashSync("userpass", 4);
process.env.DELETE_PASSWORD_HASH = bcrypt.hashSync("deletepass", 4);

// Vitest runs test files in parallel. Each file gets its own database so one file's
// dropDatabase() can't wipe data another file is still using (this broke CI).
export const connectTestDb = async (name) => {
  await mongoose.connect(process.env.MONGO_URI, { dbName: `transport_stock_test_${name}` });
  await mongoose.connection.dropDatabase();
};

// One server per test file, bound to 127.0.0.1. Passing the bare app to supertest makes it
// listen on "::" per request, and on macOS that port can already be held on 127.0.0.1 by
// another process, which then answers supertest's request (random 404s).
export const startTestServer = (app) =>
  new Promise((resolve) => {
    const server = app.listen(0, "127.0.0.1", () => resolve(server));
  });

export const credentials = {
  admin: { username: "admin", password: "adminpass" },
  user: { username: "plazer", password: "userpass" },
  deletePassword: "deletepass",
};
