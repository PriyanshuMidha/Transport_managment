import mongoose from "mongoose";

export const connectDatabase = async (mongoUri) => {
  if (!mongoUri) {
    throw new Error("MONGO_URI is required. Use the same MongoDB connection string that works in MongoDB Compass.");
  }

  await mongoose.connect(mongoUri, {
    // Keep a few connections open so a request after a quiet period doesn't pay for a
    // fresh TCP + TLS + auth handshake to a distant database (several round trips).
    minPoolSize: 3,
    maxIdleTimeMS: 0,
  });
  console.log(`MongoDB connected: ${mongoose.connection.host}/${mongoose.connection.name}`);
};
