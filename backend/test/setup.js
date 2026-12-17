import bcrypt from "bcryptjs";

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

export const credentials = {
  admin: { username: "admin", password: "adminpass" },
  user: { username: "plazer", password: "userpass" },
  deletePassword: "deletepass",
};
