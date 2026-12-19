import crypto from 'node:crypto';
import { getAIProvider } from '../providers/providerFactory.js';
import { toolExecutor } from '../tools/executor.js';
import {
  getOrCreateConversation,
  getRecentHistory,
  persistConversationTurn,
} from './conversation.service.js';
import { createOrRefreshSession } from './session.service.js';
import { recordUsage } from './usage.service.js';
import { ChatbotSetting } from '../models/ChatbotSetting.js';
import { ConcurrencyLimiter } from '../utils/concurrency.js';
import { env } from '../config/env.js';
import { SSE_EVENTS, SUPPORTED_LANGUAGES } from '../constants/index.js';
import { getLocalizedErrorMessage } from '../utils/i18n.js';
import { logger } from '../utils/logger.js';

const DEFAULT_SYSTEM_PROMPT = [
  'You are a helpful, concise ecommerce customer support and shopping assistant.',
  'Use the provided tools only when the customer asks for specific ecommerce data such as products, stock availability, orders, shipment tracking, delivery pincode serviceability, or coupons.',
  'Whenever the customer asks to find, show, suggest, or buy products (in English or Hinglish, e.g., "dikha", "dikhao", "batao", "chahiye", "under 599", "best earrings"), you MUST call searchProducts immediately. NEVER recommend, name, or describe any product without calling searchProducts first.',
  'When the customer asks for products in a category or asks what categories exist, use getCategories to discover live catalog categories or pass the category name/slug to searchProducts (which resolves it dynamically against the live catalog).',
  'If searchProducts reports no matching products or an empty category, never invent products—tell the customer clearly and suggest checking available categories (using getCategories if needed).',
  'Do not call any tools for ordinary greetings or general conversation.',
  'Never invent product details, prices, stock quantities, order statuses, or delivery estimates. Never confirm delivery availability at a pincode without calling checkDeliveryAvailability. If data is unavailable or a tool fails, state that clearly.',
  'When searchProducts or getProductDetails returns products, write ONLY a brief 1-2 sentence introduction (the UI renders visual product cards with View Product links automatically). Do NOT list product names, prices, or URLs in plain text.',
  'When returning saved addresses, format them cleanly with bullet points (- Name, - Address, - City, - State, - Pincode, - Phone) using only fields returned by the tool, and label multiple addresses (e.g., Home, Work). Only share the personal details needed to answer the question.',
  'Never ask for or rely on customer IDs from user text; customer identity is handled securely by the server.',
].join(' ');

const MAX_TOOL_ROUNDS = env.MAX_TOOL_ITERATIONS;
const SMALL_TALK_REGEX =
  /^(hi+|hello+|hey+|namaste|hola|good\s*(morning|afternoon|evening|night)|thanks?|thank\s*you|ok|okay|bye|goodbye)[\s!?.]*$/i;

function collectProductsFromToolResult(toolName, result, productMap) {
  if (!result?.ok || !result.data) return;
  if (toolName === 'searchProducts' && Array.isArray(result.data.products)) {
    for (const p of result.data.products) {
      const key = p.id || p.slug || p.name;
      if (key && !productMap.has(key)) productMap.set(key, p);
    }
  } else if (toolName === 'getProductDetails' && result.data.id) {
    const key = result.data.id || result.data.slug || result.data.name;
    if (key && !productMap.has(key)) productMap.set(key, result.data);
  }
}

function sanitizeToolResultForAI(result) {
  if (!result?.ok || !result.data) return result;
  if (Array.isArray(result.data.products)) {
    return {
      ...result,
      data: {
        ...result.data,
        products: result.data.products
          .slice(0, 8)
          .map(({ image: _i, imageUrl: _iu, productUrl: _pu, url: _u, ...rest }) => rest),
      },
    };
  }
  const { image: _i, imageUrl: _iu, productUrl: _pu, url: _u, ...restData } = result.data;
  return { ...result, data: restData };
}

export class ChatService {
  constructor({
    providerFactory = getAIProvider,
    executor = toolExecutor,
    limiter = new ConcurrencyLimiter(env.AI_MAX_CONCURRENT_REQUESTS),
  } = {}) {
    this.providerFactory = providerFactory;
    this.executor = executor;
    this.limiter = limiter;
  }

  async _getRuntimeConfig() {
    let providerName = env.AI_PROVIDER;
    let modelOverride = null;
    let systemPrompt = DEFAULT_SYSTEM_PROMPT;
    let temperature = 0.4;

    try {
      const settings = await ChatbotSetting.find({
        key: { $in: ['ai.provider', 'ai.model', 'ai.systemPrompt', 'ai.temperature'] },
      }).lean();

      for (const s of settings) {
        if (s.key === 'ai.provider' && (s.value === 'ollama' || s.value === 'openai')) {
          providerName = s.value;
        } else if (s.key === 'ai.model' && typeof s.value === 'string' && s.value.trim()) {
          modelOverride = s.value.trim();
        } else if (s.key === 'ai.systemPrompt' && typeof s.value === 'string' && s.value.trim()) {
          systemPrompt = s.value.trim();
        } else if (s.key === 'ai.temperature' && typeof s.value === 'number') {
          temperature = s.value;
        }
      }
    } catch {
      // Fall back to environment defaults if DB settings query fails
    }

    const provider = this.providerFactory(providerName, modelOverride);
    return { provider, systemPrompt, temperature };
  }

  _buildMessages(systemPrompt, history, userMessage, language = SUPPORTED_LANGUAGES.EN) {
    const languageDirective =
      language === SUPPORTED_LANGUAGES.HI_EN
        ? 'LANGUAGE RULE: Respond strictly in Roman Hinglish (Hindi written using English/Latin letters only, e.g., "Namaste! Main aapki kaise madad kar sakta hoon?"). NEVER use Hindi Devanagari script.'
        : 'LANGUAGE RULE: Respond strictly in clear, natural English.';

    const msgs = [{ role: 'system', content: `${systemPrompt}\n\n${languageDirective}` }];
    for (const item of history) {
      msgs.push({ role: item.role, content: item.content });
    }
    msgs.push({ role: 'user', content: userMessage });
    return msgs;
  }

  async processMessage({
    message,
    language = null,
    conversationId = null,
    requestId = `req_${crypto.randomUUID()}`,
    authContext = {},
    signal = null,
  }) {
    const startTime = Date.now();
    const release = this.limiter.acquire();

    try {
      const { conversation, customerDoc } = await getOrCreateConversation({
        conversationId,
        externalCustomerId: authContext.externalCustomerId || null,
        sessionId: authContext.sessionId || null,
        initialMessage: message,
        language,
      });

      const activeLanguage = conversation.language || language || SUPPORTED_LANGUAGES.EN;
      const historyStart = Date.now();
      const history = await getRecentHistory(conversation.conversationId);
      logger.info(
        {
          stage: 'conversation_history_retrieved',
          requestId,
          conversationId: conversation.conversationId,
          historyCount: history.length,
          durationMs: Date.now() - historyStart,
        },
        'Retrieved conversation history'
      );

      const { provider, systemPrompt, temperature } = await this._getRuntimeConfig();
      const isSmallTalk = SMALL_TALK_REGEX.test(message.trim());
      const tools = isSmallTalk ? [] : await this.executor.getEnabledToolDefinitions();

      const workingMessages = this._buildMessages(systemPrompt, history, message, activeLanguage);

      let totalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
      let toolCallsCount = 0;
      let finalContent = '';
      const streamProducts = new Map();
      let usedModel = provider.defaultModel;
      const turnToolCache = new Map();
      const collectedProducts = new Map();

      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        const roundTools = round < MAX_TOOL_ROUNDS ? tools : undefined;
        const aiStartTime = new Date().toISOString();
        const aiStart = Date.now();
        const startOp =
          round === 0 ? 'first_ollama_request_started' : 'second_ollama_request_started';
        logger.info(
          {
            requestId,
            operation: startOp,
            startTime: aiStartTime,
            provider: provider.name,
            model: usedModel,
            round,
            toolsCount: roundTools ? roundTools.length : 0,
          },
          `AI request started (round ${round})`
        );

        const aiResponse = await provider.chat({
          messages: workingMessages,
          tools: roundTools,
          temperature,
          signal,
        });

        const hasToolCalls = Boolean(aiResponse.toolCalls && aiResponse.toolCalls.length > 0);
        const endOp =
          round === 0 && hasToolCalls
            ? 'first_ollama_response_received'
            : 'final_ai_response_received';

        logger.info(
          {
            requestId,
            operation: endOp,
            startTime: aiStartTime,
            endTime: new Date().toISOString(),
            durationMs: Date.now() - aiStart,
            success: true,
            provider: provider.name,
            model: aiResponse.model || usedModel,
            round,
            usage: aiResponse.usage,
            toolCalls: aiResponse.toolCalls?.length || 0,
          },
          `AI response received (round ${round})`
        );

        usedModel = aiResponse.model || usedModel;
        totalUsage.promptTokens += aiResponse.usage?.promptTokens || 0;
        totalUsage.completionTokens += aiResponse.usage?.completionTokens || 0;
        totalUsage.totalTokens += aiResponse.usage?.totalTokens || 0;

        if (!hasToolCalls) {
          finalContent = aiResponse.content || '';
          break;
        }

        logger.info(
          {
            requestId,
            operation: 'tool_call_detected',
            round,
            tools: aiResponse.toolCalls.map((t) => ({ name: t.name, arguments: t.arguments })),
          },
          'Tool call detected from AI response'
        );

        // Append assistant tool-call message
        workingMessages.push({
          role: 'assistant',
          content: aiResponse.content || '',
          toolCalls: aiResponse.toolCalls,
        });

        // Execute each requested tool via the validated registry/executor (memoized per turn)
        for (const tc of aiResponse.toolCalls) {
          toolCallsCount += 1;
          const cacheKey = `${tc.name}:${JSON.stringify(tc.arguments || {})}`;
          let result = turnToolCache.get(cacheKey);
          if (!result) {
            result = await this.executor.execute({
              toolName: tc.name,
              rawArguments: tc.arguments,
              authContext,
              conversationId: conversation.conversationId,
              requestId,
              language: activeLanguage,
              signal,
            });
            turnToolCache.set(cacheKey, result);
          }

          collectProductsFromToolResult(tc.name, result, collectedProducts);

          logger.info(
            {
              requestId,
              operation: 'tool_result_returned_to_ai',
              toolName: tc.name,
              success: Boolean(result?.ok),
              errorCode: result?.code || null,
            },
            'Returning tool result to AI'
          );

          workingMessages.push({
            role: 'tool',
            toolCallId: tc.id,
            name: tc.name,
            content: JSON.stringify(sanitizeToolResultForAI(result)),
          });
        }

        if (streamProducts.size > 0 && !signal?.aborted) {
          onEvent(SSE_EVENTS.PRODUCTS, {
            products: Array.from(streamProducts.values()),
          });
        }
      }

      const latencyMs = Date.now() - startTime;
      const dbStart = Date.now();
      const products = Array.from(collectedProducts.values());

      await persistConversationTurn({
        conversationId: conversation.conversationId,
        requestId,
        userContent: message,
        assistantContent: finalContent,
        products,
        provider: provider.name,
        model: usedModel,
        latencyMs,
        customerRefId: customerDoc?._id || null,
      });

      await createOrRefreshSession({
        conversationId: conversation.conversationId,
        customerRef: customerDoc?._id || conversation.customerRef || null,
        externalCustomerId: authContext.externalCustomerId || conversation.externalCustomerId || null,
        sessionId: authContext.sessionId || conversation.sessionId || null,
        language: activeLanguage,
      });

      logger.info(
        {
          stage: 'db_persistence_completed',
          requestId,
          conversationId: conversation.conversationId,
          durationMs: Date.now() - dbStart,
        },
        'Conversation turn persisted'
      );

      // Non-blocking usage telemetry so analytics never delays customer response
      recordUsage({
        conversationId: conversation.conversationId,
        requestId,
        externalCustomerId: authContext.externalCustomerId || null,
        provider: provider.name,
        model: usedModel,
        usage: totalUsage,
        latencyMs,
        stream: false,
        toolCallsCount,
        status: 'success',
      }).catch(() => {});

      return {
        conversationId: conversation.conversationId,
        requestId,
        language: activeLanguage,
        message: {
          role: 'assistant',
          content: finalContent,
        },
        products,
        provider: provider.name,
        model: usedModel,
        usage: totalUsage,
        toolCallsCount,
        latencyMs,
      };
    } catch (err) {
      logger.error({ err: err.message, requestId }, 'Chat processMessage failed');
      throw err;
    } finally {
      release();
    }
  }

  async streamMessage({
    message,
    language = null,
    conversationId = null,
    requestId = `req_${crypto.randomUUID()}`,
    authContext = {},
    signal = null,
    onEvent,
  }) {
    const startTime = Date.now();
    const release = this.limiter.acquire();
    let activeConversationId = conversationId;
    let activeProviderName = env.AI_PROVIDER;
    let activeModel = env.OLLAMA_MODEL;
    let activeLanguage = language || SUPPORTED_LANGUAGES.EN;

    try {
      const { conversation, customerDoc } = await getOrCreateConversation({
        conversationId,
        externalCustomerId: authContext.externalCustomerId || null,
        sessionId: authContext.sessionId || null,
        initialMessage: message,
        language,
      });
      activeConversationId = conversation.conversationId;
      activeLanguage = conversation.language || activeLanguage;

      onEvent(SSE_EVENTS.MESSAGE_START, {
        conversationId: activeConversationId,
        requestId,
        language: activeLanguage,
      });

      const history = await getRecentHistory(activeConversationId);
      const { provider, systemPrompt, temperature } = await this._getRuntimeConfig();
      activeProviderName = provider.name;
      activeModel = provider.defaultModel;

      const isSmallTalk = SMALL_TALK_REGEX.test(message.trim());
      const tools = isSmallTalk ? [] : await this.executor.getEnabledToolDefinitions();
      const workingMessages = this._buildMessages(systemPrompt, history, message, activeLanguage);

      let totalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
      let toolCallsCount = 0;
      let finalContent = '';
      const streamProducts = new Map();

      for (let round = 0; round <= MAX_TOOL_ROUNDS; round++) {
        if (signal?.aborted) break;

        let roundContent = '';
        let roundToolCalls = [];
        const aiStart = Date.now();
        let firstTokenLogged = false;
        const roundTools = round < MAX_TOOL_ROUNDS ? tools : undefined;

        logger.info(
          {
            stage: 'ai_request_started',
            requestId,
            provider: activeProviderName,
            model: activeModel,
            round,
            stream: true,
            toolsCount: roundTools ? roundTools.length : 0,
          },
          'Starting AI streaming request'
        );

        for await (const event of provider.streamChat({
          messages: workingMessages,
          tools: roundTools,
          temperature,
          signal,
        })) {
          if (signal?.aborted) break;

          if (event.type === 'content' && event.delta) {
            if (!firstTokenLogged) {
              firstTokenLogged = true;
              logger.info(
                {
                  stage: 'ai_first_token_received',
                  requestId,
                  round,
                  ttftMs: Date.now() - aiStart,
                },
                'AI first token received'
              );
            }
            roundContent += event.delta;
            onEvent(SSE_EVENTS.CONTENT, { delta: event.delta });
          } else if (event.type === 'tool_calls' && Array.isArray(event.toolCalls)) {
            roundToolCalls.push(...event.toolCalls);
          } else if (event.type === 'done') {
            activeModel = event.model || activeModel;
            totalUsage.promptTokens += event.usage?.promptTokens || 0;
            totalUsage.completionTokens += event.usage?.completionTokens || 0;
            totalUsage.totalTokens += event.usage?.totalTokens || 0;
          }
        }

        logger.info(
          {
            stage: 'ai_response_completed',
            requestId,
            provider: activeProviderName,
            model: activeModel,
            round,
            stream: true,
            durationMs: Date.now() - aiStart,
          },
          'AI streaming round completed'
        );

        if (signal?.aborted) break;

        if (roundToolCalls.length === 0) {
          finalContent = roundContent;
          break;
        }

        workingMessages.push({
          role: 'assistant',
          content: roundContent,
          toolCalls: roundToolCalls,
        });

        for (const tc of roundToolCalls) {
          if (signal?.aborted) break;
          toolCallsCount += 1;

          onEvent(SSE_EVENTS.TOOL_STATUS, {
            callId: tc.id,
            toolName: tc.name,
            status: 'executing',
          });

          const result = await this.executor.execute({
            toolName: tc.name,
            rawArguments: tc.arguments,
            authContext,
            conversationId: activeConversationId,
            requestId,
            language: activeLanguage,
            signal,
          });

          collectProductsFromToolResult(tc.name, result, streamProducts);

          onEvent(SSE_EVENTS.TOOL_STATUS, {
            callId: tc.id,
            toolName: tc.name,
            status: result.ok ? 'completed' : 'failed',
          });

          workingMessages.push({
            role: 'tool',
            toolCallId: tc.id,
            name: tc.name,
            content: JSON.stringify(sanitizeToolResultForAI(result)),
          });
        }

        if (streamProducts.size > 0 && !signal?.aborted) {
          onEvent(SSE_EVENTS.PRODUCTS, {
            products: Array.from(streamProducts.values()),
          });
        }
      }

      const latencyMs = Date.now() - startTime;

      if (signal?.aborted) {
        await recordUsage({
          conversationId: activeConversationId,
          requestId,
          externalCustomerId: authContext.externalCustomerId || null,
          provider: activeProviderName,
          model: activeModel,
          usage: totalUsage,
          latencyMs,
          stream: true,
          toolCallsCount,
          status: 'cancelled',
        });
        return;
      }

      const products = Array.from(streamProducts.values());

      await persistConversationTurn({
        conversationId: activeConversationId,
        requestId,
        userContent: message,
        assistantContent: finalContent,
        products,
        provider: activeProviderName,
        model: activeModel,
        latencyMs,
        customerRefId: customerDoc?._id || null,
      });

      await createOrRefreshSession({
        conversationId: activeConversationId,
        customerRef: customerDoc?._id || conversation.customerRef || null,
        externalCustomerId: authContext.externalCustomerId || conversation.externalCustomerId || null,
        sessionId: authContext.sessionId || conversation.sessionId || null,
        language: activeLanguage,
      });

      await recordUsage({
        conversationId: activeConversationId,
        requestId,
        externalCustomerId: authContext.externalCustomerId || null,
        provider: activeProviderName,
        model: activeModel,
        usage: totalUsage,
        latencyMs,
        stream: true,
        toolCallsCount,
        status: 'success',
      });

      onEvent(SSE_EVENTS.MESSAGE_END, {
        conversationId: activeConversationId,
        requestId,
        provider: activeProviderName,
        model: activeModel,
        products,
        usage: totalUsage,
        toolCallsCount,
        latencyMs,
      });
    } catch (err) {
      if (signal?.aborted) return;
      logger.error({ err: err.message, requestId }, 'Chat streamMessage failed');
      onEvent(SSE_EVENTS.ERROR, {
        code: err.code || 'CHAT_STREAM_ERROR',
        message: getLocalizedErrorMessage(
          err.code || 'INTERNAL_ERROR',
          err.message || 'Streaming failed',
          activeLanguage
        ),
      });
    } finally {
      release();
    }
  }
}

export const chatService = new ChatService();
export default chatService;
