import mongoose from "mongoose";
import { env } from "./env.js";
import { logger } from "../utils/logger.js";

let isConnected = false;
let listenersAttached = false;

function attachListeners() {
  if (listenersAttached) return;
  listenersAttached = true;

  mongoose.connection.on("connected", () => {
    isConnected = true;
    logger.info({ dbName: env.CHATBOT_DB_NAME }, "MongoDB connected");
  });

  mongoose.connection.on("disconnected", () => {
    isConnected = false;
    logger.warn({ dbName: env.CHATBOT_DB_NAME }, "MongoDB disconnected");
  });

  mongoose.connection.on("reconnected", () => {
    isConnected = true;
    logger.info({ dbName: env.CHATBOT_DB_NAME }, "MongoDB reconnected");
  });

  mongoose.connection.on("error", (err) => {
    isConnected = false;
    logger.error({ err: err.message }, "MongoDB connection error");
  });
}

export async function connectDatabase() {
  if (mongoose.connection.readyState === 1) {
    isConnected = true;
    return mongoose.connection;
  }

  attachListeners();

  const options = {
    dbName: env.CHATBOT_DB_NAME,
    maxPoolSize: env.MONGODB_MAX_POOL_SIZE,
    minPoolSize: env.MONGODB_MIN_POOL_SIZE,
    serverSelectionTimeoutMS: env.MONGODB_SERVER_SELECTION_TIMEOUT_MS,
    connectTimeoutMS: env.MONGODB_CONNECT_TIMEOUT_MS,
    socketTimeoutMS: env.MONGODB_SOCKET_TIMEOUT_MS,
    maxIdleTimeMS: env.MONGODB_MAX_IDLE_TIME_MS,
    retryWrites: env.MONGODB_RETRY_WRITES,
  };

  await mongoose.connect(env.CHATBOT_MONGODB_URI, options);
  isConnected = mongoose.connection.readyState === 1;
  return mongoose.connection;
}

export async function disconnectDatabase() {
  if (mongoose.connection.readyState === 0) return;
  await mongoose.disconnect();
  isConnected = false;
  logger.info("MongoDB disconnected gracefully");
}

export function getDatabaseStatus() {
  const states = {
    0: "disconnected",
    1: "connected",
    2: "connecting",
    3: "disconnecting",
  };

  return {
    connected: mongoose.connection.readyState === 1 && isConnected,
    state: states[mongoose.connection.readyState] || "unknown",
    dbName: mongoose.connection.name || env.CHATBOT_DB_NAME,
  };
}
