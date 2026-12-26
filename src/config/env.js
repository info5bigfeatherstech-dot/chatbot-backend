import dotenv from "dotenv";
import { z } from "zod";

dotenv.config({ quiet: true });

const booleanFromEnv = z.preprocess((val) => {
  if (typeof val === "boolean") return val;
  if (typeof val === "string") {
    const normalized = val.trim().toLowerCase();
    if (normalized === "true" || normalized === "1") return true;
    if (normalized === "false" || normalized === "0") return false;
  }
  return val;
}, z.boolean());

const envSchema = z
  .object({
    // Server
    NODE_ENV: z
      .enum(["development", "test", "production"])
      .default("development"),
    PORT: z.coerce.number().int().min(1).max(65535).default(5001),

    // Frontends
    ECOMMERCE_FRONTEND_URL: z.string().url().default("http://localhost:5173"),
    CHATBOT_DASHBOARD_URL: z.string().url().default("http://localhost:5174"),

    // AI Provider
    AI_PROVIDER: z.enum(["gemini", "groq", "ollama", "openai"]).default("gemini"),
    AI_MAX_CONCURRENT_REQUESTS: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(10),

    // Google Gemini
    GEMINI_API_KEY: z.string().optional().default(""),
    GEMINI_MODEL: z.string().min(1).default("gemini-3.5-flash"),
    GEMINI_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(300000)
      .default(60000),

    // Groq
    GROQ_API_KEY: z.string().optional().default(""),
    GROQ_BASE_URL: z
      .string()
      .url()
      .default("https://api.groq.com/openai/v1"),
    GROQ_MODEL: z.string().min(1).default("openai/gpt-oss-120b"),
    GROQ_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(300000)
      .default(60000),

    // Ollama
    OLLAMA_BASE_URL: z.string().url().default("http://127.0.0.1:11434"),
    OLLAMA_MODEL: z.string().min(1).default("qwen3.5:4b"),
    OLLAMA_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(300000)
      .default(120000),
    OLLAMA_THINK: booleanFromEnv.default(false),
    OLLAMA_NUM_PREDICT: z.coerce.number().int().min(16).max(4096).default(256),

    // OpenAI (optional unless AI_PROVIDER=openai)
    OPENAI_API_KEY: z.string().optional().default(""),
    OPENAI_MODEL: z.string().optional().default(""),
    OPENAI_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(300000)
      .default(60000),

    // MongoDB
    CHATBOT_MONGODB_URI: z.string().min(1, "CHATBOT_MONGODB_URI is required"),
    CHATBOT_DB_NAME: z.string().min(1).default("chatbot_db"),

    // MongoDB Pool & Timeouts
    MONGODB_MAX_POOL_SIZE: z.coerce.number().int().min(1).max(200).default(20),
    MONGODB_MIN_POOL_SIZE: z.coerce.number().int().min(0).max(50).default(2),
    MONGODB_SERVER_SELECTION_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(500)
      .default(5000),
    MONGODB_CONNECT_TIMEOUT_MS: z.coerce.number().int().min(500).default(10000),
    MONGODB_SOCKET_TIMEOUT_MS: z.coerce.number().int().min(1000).default(45000),
    MONGODB_MAX_IDLE_TIME_MS: z.coerce.number().int().min(1000).default(30000),
    MONGODB_RETRY_WRITES: booleanFromEnv.default(true),

    // Redis
    REDIS_ENABLED: booleanFromEnv.default(true),
    REDIS_URL: z.string().default("redis://127.0.0.1:6379"),
    REDIS_SESSION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(10)
      .max(86400 * 7)
      .optional(),
    CHAT_SESSION_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(10)
      .max(86400 * 7)
      .default(900),
    REDIS_SESSION_PREFIX: z.string().min(1).default("chatbot:session:"),

    // Cache
    CACHE_ENABLED: booleanFromEnv.default(true),
    PRODUCT_CACHE_TTL_SECONDS: z.coerce.number().int().min(1).default(300),
    PRODUCT_DETAILS_CACHE_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .default(300),
    CONVERSATION_CONTEXT_TTL_SECONDS: z.coerce
      .number()
      .int()
      .min(1)
      .default(1800),

    // Ecommerce Backend
    ECOMMERCE_API_BASE_URL: z
      .string()
      .url()
      .default("http://localhost:5000/api"),
    ECOMMERCE_API_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(500)
      .max(120000)
      .default(15000),
    ECOMMERCE_API_KEY: z.string().optional().default(""),
    STORE_CAPABILITIES: z.string().optional().default(""),
    POLICY_SOURCE_PATH: z
      .string()
      .optional()
      .default("../../New folder (2)/src/config/policies.js"),

    // Chat Settings
    CHAT_MAX_MESSAGE_LENGTH: z.coerce
      .number()
      .int()
      .min(10)
      .max(20000)
      .default(4000),
    CHAT_MAX_HISTORY_MESSAGES: z.coerce
      .number()
      .int()
      .min(1)
      .max(100)
      .default(10),
    CHAT_TIMEOUT_MS: z.coerce
      .number()
      .int()
      .min(1000)
      .max(600000)
      .default(150000),
    CHAT_STREAM_ENABLED: booleanFromEnv.default(true),
    CHAT_RETENTION_DAYS: z.coerce.number().int().min(1).max(365).default(30),
    MAX_TOOL_ITERATIONS: z.coerce.number().int().min(1).max(10).default(3),

    // Rate Limiting
    RATE_LIMIT_WINDOW_MS: z.coerce.number().int().min(1000).default(60000),
    RATE_LIMIT_MAX_REQUESTS: z.coerce.number().int().min(1).default(30),

    // Admin Auth
    JWT_SECRET: z.string().min(16, "JWT_SECRET must be at least 16 characters"),
    JWT_EXPIRES_IN: z.string().min(1).default("1d"),

    // Customer Auth
    CUSTOMER_JWT_SECRET: z.string().optional().default(""),

    // Logging
    LOG_LEVEL: z
      .enum(["fatal", "error", "warn", "info", "debug", "trace", "silent"])
      .default("info"),
  })
  .superRefine((data, ctx) => {
    if (data.AI_PROVIDER === "gemini") {
      if (!data.GEMINI_API_KEY || data.GEMINI_API_KEY.trim() === "") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["GEMINI_API_KEY"],
          message: "GEMINI_API_KEY is required when AI_PROVIDER=gemini",
        });
      }
      if (!data.GEMINI_MODEL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["GEMINI_MODEL"],
          message: "GEMINI_MODEL is required when AI_PROVIDER=gemini",
        });
      }
    }

    if (data.AI_PROVIDER === "groq") {
      if (!data.GROQ_API_KEY || data.GROQ_API_KEY.trim() === "") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["GROQ_API_KEY"],
          message: "GROQ_API_KEY is required when AI_PROVIDER=groq",
        });
      }
      if (!data.GROQ_BASE_URL || !data.GROQ_MODEL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["GROQ_BASE_URL"],
          message:
            "GROQ_BASE_URL and GROQ_MODEL are required when AI_PROVIDER=groq",
        });
      }
    }

    if (data.AI_PROVIDER === "openai") {
      if (!data.OPENAI_API_KEY || data.OPENAI_API_KEY.trim() === "") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["OPENAI_API_KEY"],
          message: "OPENAI_API_KEY is required when AI_PROVIDER=openai",
        });
      }
      if (!data.OPENAI_MODEL || data.OPENAI_MODEL.trim() === "") {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["OPENAI_MODEL"],
          message: "OPENAI_MODEL is required when AI_PROVIDER=openai",
        });
      }
    }

    if (data.AI_PROVIDER === "ollama") {
      if (!data.OLLAMA_BASE_URL || !data.OLLAMA_MODEL) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["OLLAMA_BASE_URL"],
          message:
            "OLLAMA_BASE_URL and OLLAMA_MODEL are required when AI_PROVIDER=ollama",
        });
      }
    }

    if (data.MONGODB_MIN_POOL_SIZE > data.MONGODB_MAX_POOL_SIZE) {
      ctx.addIssue({
        code: z.ZodIssueCode.custom,
        path: ["MONGODB_MIN_POOL_SIZE"],
        message: "MONGODB_MIN_POOL_SIZE cannot exceed MONGODB_MAX_POOL_SIZE",
      });
    }

    // Prevent conflicting database names between URI path and CHATBOT_DB_NAME
    try {
      const parsedUri = new URL(data.CHATBOT_MONGODB_URI);
      const uriDbName = parsedUri.pathname.replace(/^\/+/, "").split("/")[0];
      if (uriDbName && uriDbName !== data.CHATBOT_DB_NAME) {
        ctx.addIssue({
          code: z.ZodIssueCode.custom,
          path: ["CHATBOT_DB_NAME"],
          message: `Database name conflict: URI specifies "${uriDbName}" while CHATBOT_DB_NAME is "${data.CHATBOT_DB_NAME}". Omit db name from URI or match CHATBOT_DB_NAME.`,
        });
      }
    } catch {
      // Allow mongodb+srv or custom connection strings that URL() might reject if malformed,
      // Mongoose will validate connection string format on connect.
    }
  });

export function loadEnv(rawEnv = process.env) {
  const result = envSchema.safeParse(rawEnv);
  if (!result.success) {
    const formatted = result.error.issues
      .map((issue) => `  - ${issue.path.join(".") || "env"}: ${issue.message}`)
      .join("\n");
    throw new Error(`Invalid environment configuration:\n${formatted}`);
  }
  return Object.freeze(result.data);
}

export const env = loadEnv();
export default env;
