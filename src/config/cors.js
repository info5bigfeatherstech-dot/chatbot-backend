import cors from 'cors';
import { env } from './env.js';

const allowedOrigins = new Set(
  [env.ECOMMERCE_FRONTEND_URL, env.CHATBOT_DASHBOARD_URL].filter(Boolean)
);

export const corsOptions = {
  origin(origin, callback) {
    // Allow non-browser / server-to-server requests (curl, health checks, tests)
    if (!origin) {
      return callback(null, true);
    }
    if (allowedOrigins.has(origin)) {
      return callback(null, true);
    }
    return callback(new Error(`CORS origin not allowed: ${origin}`), false);
  },
  credentials: true,
  methods: ['GET', 'POST', 'PUT', 'PATCH', 'DELETE', 'OPTIONS'],
  allowedHeaders: ['Content-Type', 'Authorization', 'X-Customer-Token', 'X-Request-Id'],
};

export const corsMiddleware = cors(corsOptions);
export default corsMiddleware;
