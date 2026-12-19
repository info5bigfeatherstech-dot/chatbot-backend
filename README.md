# Ecommerce Chatbot Backend

Production-minded, provider-independent Node.js (ESM) + Express backend for the ecommerce customer chatbot (`chatbot-ui`) and admin dashboard (`chatbot-dashboard-ui`).

## Key Architecture Highlights

- **Provider-Independent AI Layer (`src/providers/`)**:
  - `OllamaProvider` (default, using local `qwen3:4b`) and `OpenAIProvider` implement the shared `AIProvider` interface (`src/providers/interfaces/AIProvider.js`).
  - Provider selection is controlled by `AI_PROVIDER` (`ollama` | `openai`) via `providerFactory.js`.
  - No OpenAI API key is required or called when `AI_PROVIDER=ollama`.
- **Separate MongoDB Database (`chatbot_db`)**:
  - Uses Mongoose connection pooling (`src/config/database.js`) with 9 dedicated collections: `conversations`, `messages`, `chatbot_customers`, `tool_executions`, `usage_logs`, `chatbot_settings`, `tool_configurations`, `admin_users`, and `system_logs`.
  - Never connects to the ecommerce database directly.
- **Resilient Redis Layer (`src/config/redis.js`)**:
  - Cache-aside for product searches, product details, and recent conversation context, plus distributed rate limiting (`src/middleware/rateLimit.middleware.js`).
  - Degrades gracefully to MongoDB / in-memory rate limiting if Redis is disabled or unavailable.
- **Secure Tool Calling (`src/tools/`)**:
  - Centralized `ToolRegistry` and `ToolExecutor` with Zod argument validation, server-side customer identity enforcement, execution timeouts, and audit logging in `tool_executions`.
  - Only registered tools can run: `searchProducts`, `getProductDetails`, `checkProductStock`, `getMyOrders`, `getMyOrderDetails`, `trackShipment`, `getAvailableCoupons`.

---

## Ecommerce Integration Status & Missing API Contracts

> **Important:** No existing ecommerce backend or API specification was present in this workspace when `chatbot-backend` was created.

All ecommerce HTTP calls are isolated in `src/integrations/ecommerce/ecommerce.client.js` and `src/integrations/ecommerce/ecommerce.service.js`, with endpoint paths centralized in `src/integrations/ecommerce/ecommerce.endpoints.js` as **integration placeholders**:

| Tool | Placeholder Endpoint | Auth Required |
|---|---|---|
| `searchProducts` | `GET /products` | No |
| `getProductDetails` | `GET /products/:productId` | No |
| `checkProductStock` | `GET /products/:productId/stock` | No |
| `getMyOrders` | `GET /orders/my-orders` | Yes (Customer Bearer token) |
| `getMyOrderDetails` | `GET /orders/:orderId` | Yes (Customer Bearer token) |
| `trackShipment` | `GET /orders/:orderId/tracking` | Yes (Customer Bearer token) |
| `getAvailableCoupons` | `GET /coupons/available` | Optional |

Before enabling live ecommerce tool calls, update `src/integrations/ecommerce/ecommerce.endpoints.js` and the field normalizers in `src/integrations/ecommerce/ecommerce.service.js` to match your ecommerce backend's actual API contract.

---

## Setup & Running

1. **Install dependencies:**
   ```bash
   cd chatbot-backend
   npm install
   ```

2. **Configure environment:**
   Copy `.env.example` to `.env` and set required values (especially `JWT_SECRET` and `CHATBOT_MONGODB_URI`).
   - Do **not** include a database name in `CHATBOT_MONGODB_URI` if it differs from `CHATBOT_DB_NAME`.
   - `OPENAI_API_KEY` and `OPENAI_MODEL` are only required when `AI_PROVIDER=openai`.

3. **Seed an initial admin user:**
   ```bash
   npm run seed:admin
   ```
   Optional env overrides: `SEED_ADMIN_EMAIL`, `SEED_ADMIN_PASSWORD`, `SEED_ADMIN_NAME`.

4. **Start the server:**
   ```bash
   npm run dev   # development (with --watch)
   npm start     # production
   ```

5. **Run automated tests:**
   ```bash
   npm test
   ```

---

## API Reference

### Health

- `GET /health` — Server, MongoDB (`chatbot_db`), and Redis status.

### Customer Chat APIs (`/api/chat`)

Customer identity is derived strictly from verified server-side JWT (`Authorization: Bearer <token>` or `X-Customer-Token` when `CUSTOMER_JWT_SECRET` is configured). Guest sessions may pass `X-Session-Id`.

- `GET /api/chat/health` — Database, Redis, and active AI provider health check.
- `POST /api/chat/message`
  - Body: `{ "message": "string", "conversationId": "optional", "sessionId": "optional", "requestId": "optional" }`
  - Response: `{ "success": true, "data": { "conversationId", "requestId", "message": { "role": "assistant", "content" }, "provider", "model", "usage", "toolCallsCount", "latencyMs" } }`
- `POST /api/chat/stream`
  - Same request body as `/message`.
  - Returns `text/event-stream` (SSE) with events:
    - `message_start`: `{ conversationId, requestId }`
    - `tool_status`: `{ callId, toolName, status: "executing" | "completed" | "failed" }`
    - `content`: `{ delta }`
    - `message_end`: `{ conversationId, requestId, provider, model, usage, toolCallsCount, latencyMs }`
    - `error`: `{ code, message }`
- `GET /api/chat/conversations/:id` — Returns conversation metadata and message history (enforces conversation ownership).

### Admin Dashboard APIs (`/api/admin`)

All endpoints except `/api/admin/auth/login` require `Authorization: Bearer <admin_jwt>`.
Roles: `super_admin`, `admin`, `analyst`.

- **Auth**
  - `POST /api/admin/auth/login` — Body: `{ email, password }` -> returns `{ token, expiresIn, admin }`
  - `POST /api/admin/auth/logout`
  - `GET /api/admin/auth/me`
- **Dashboard**
  - `GET /api/admin/dashboard/stats`
- **Conversations**
  - `GET /api/admin/conversations?page=1&limit=20&status=&search=`
  - `GET /api/admin/conversations/:id`
  - `PATCH /api/admin/conversations/:id` (`super_admin`, `admin`)
- **Customers**
  - `GET /api/admin/customers?page=1&limit=20&search=`
  - `GET /api/admin/customers/:id`
- **Tools**
  - `GET /api/admin/tools`
  - `PATCH /api/admin/tools/:id` (`super_admin`, `admin`)
- **AI Provider**
  - `GET /api/admin/ai-provider`
  - `PATCH /api/admin/ai-provider` (`super_admin`, `admin`)
  - `GET /api/admin/ai-provider/health`
- **Usage, Logs & Performance**
  - `GET /api/admin/usage?page=1&limit=20&provider=&status=&startDate=&endDate=`
  - `GET /api/admin/usage/summary?startDate=&endDate=`
  - `GET /api/admin/logs?page=1&limit=20&level=&category=`
  - `GET /api/admin/performance`
- **Settings**
  - `GET /api/admin/settings`
  - `PATCH /api/admin/settings` (`super_admin`, `admin`)
  - `GET /api/admin/security/settings`
  - `PATCH /api/admin/security/settings` (`super_admin` only)

---

## Troubleshooting

- **Startup fails with `Invalid environment configuration`**: Check `.env` against `.env.example`. Ensure `JWT_SECRET` is at least 16 characters and `CHATBOT_MONGODB_URI` does not specify a conflicting database name.
- **Ollama unreachable (`503 SERVICE_UNAVAILABLE`)**: Ensure Ollama is running (`ollama serve`) on `OLLAMA_BASE_URL` and the configured model (`qwen3:4b`) is pulled (`ollama pull qwen3:4b`).
- **Redis errors**: The backend logs a warning and continues operating with MongoDB and in-memory rate limiting. Verify `REDIS_URL` or set `REDIS_ENABLED=false` if Redis is not used.
