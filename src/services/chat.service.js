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
import { getLocalizedErrorMessage, getOutOfScopeMessage } from '../utils/i18n.js';
import { isExplicitlyOutOfScope, isInFabuniqoScope } from '../utils/scopeGuard.js';
import { ecommerceService } from '../integrations/ecommerce/ecommerce.service.js';
import { DEFAULT_SYSTEM_PROMPT } from '../config/defaultSystemPrompt.js';
import { getActiveSystemPromptText } from './systemPrompt.service.js';
import { logger } from '../utils/logger.js';

const MAX_TOOL_ROUNDS = env.MAX_TOOL_ITERATIONS;
const SMALL_TALK_REGEX =
  /^(hi+|hello+|hey+|namaste|hola|good\s*(morning|afternoon|evening|night)|thanks?|thank\s*you|ok|okay|bye|goodbye)[\s!?.]*$/i;
const NON_PRODUCT_INTENT_REGEX =
  /\b(my\s+orders?|order\s+status|order\s+details|track\s+(my\s+)?(order|shipment)|shipment|parcel|courier|my\s+address|saved\s+address|default\s+address|my\s+profile|my\s+phone|my\s+email|return\s+policy|refund\s+policy|payment\s+method)\b/i;
const PRODUCT_DISCOVERY_REGEX =
  /\b(product|products|item|items|show|find|search|suggest|recommend|buy|looking\s+for|need\s+something|do\s+you\s+have|available|cheap|cheapest|cheaper|budget|under|below|less\s+than|price|discount|sale|offer|deal|best[\s-]?sell|trending|popular|category|categories|similar|more\s+like|gift|dikha|dikhao|batao|chahiye|sasta|andar)\b/i;
const ORDINAL_PRODUCT_REF_REGEX =
  /\b(first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th)\s+(product|item|one)\b/i;
const PINCODE_ONLY_REGEX = /^\D*\b\d{6}\b\D*$/;

function getLatestShownProducts(history = []) {
  for (let i = history.length - 1; i >= 0; i -= 1) {
    const item = history[i];
    if (item?.role === 'assistant' && Array.isArray(item.products) && item.products.length > 0) {
      return item.products;
    }
  }
  return [];
}

function isUnrelatedQuery(message = '') {
  const trimmed = message.trim();
  return (
    SMALL_TALK_REGEX.test(trimmed) ||
    NON_PRODUCT_INTENT_REGEX.test(trimmed) ||
    PINCODE_ONLY_REGEX.test(trimmed)
  );
}

function requiresMandatoryProductSearch(message = '', history = []) {
  if (isUnrelatedQuery(message)) return false;
  const trimmed = message.trim();
  const recentProducts = getLatestShownProducts(history);
  // Allow ordinal follow-ups ("tell me about the second product") to use getProductDetails or previous context
  if (
    ORDINAL_PRODUCT_REF_REGEX.test(trimmed) &&
    recentProducts.length > 0 &&
    !/\b(cheaper|similar|more\s+like|other)\b/i.test(trimmed)
  ) {
    return false;
  }
  return PRODUCT_DISCOVERY_REGEX.test(trimmed);
}

function getDominantRecentCategory(history = []) {
  const recentProducts = getLatestShownProducts(history);
  const counts = new Map();
  for (const product of recentProducts) {
    const category = String(product?.category || '').trim();
    if (category) counts.set(category, (counts.get(category) || 0) + 1);
  }

  let dominantCategory = null;
  let dominantCount = 0;
  for (const [category, count] of counts.entries()) {
    if (count > dominantCount) {
      dominantCategory = category;
      dominantCount = count;
    }
  }
  return dominantCategory;
}

function applySearchContext(message = '', rawArguments = {}, history = []) {
  const args = { ...(rawArguments || {}) };
  if (
    /\b(cheaper|cheapest|lowest\s+price|sasta)\b/i.test(message) &&
    !String(args.category || '').trim()
  ) {
    const recentCategory = getDominantRecentCategory(history);
    if (recentCategory) args.category = recentCategory;
  }
  return args;
}

function isExternalMarketplaceRequest(message = '') {
  const text = String(message || '').trim();
  return (
    /\b(?:on|from|via|se|par|pe)\s+(?:amazon|flipkart|myntra|meesho|ajio|nykaa|snapdeal|ebay|walmart|zepto|blinkit|swiggy|zomato)\b/i.test(text) ||
    /\b(?:amazon|flipkart|myntra|meesho|ajio|nykaa|snapdeal|ebay|walmart|zepto|blinkit|swiggy|zomato)\s+(?:se|par|pe|website|app)\b/i.test(text)
  );
}

function detectMandatoryAccountTool(message = '') {
  const text = String(message || '').trim();
  if (/\b(?:coupon|coupons|promo)\b/i.test(text)) return 'getAvailableCoupons';
  if (/\bwishlist\b/i.test(text)) return 'getMyWishlist';
  if (
    /\bcart\b/i.test(text) &&
    !/\b(remove|delete|update|change|clear|increase|decrease)\b/i.test(text) &&
    !/\badd\b\s+(?:this|it|product|item|.*\b(?:to|in|mein|me)\s+cart\b)/i.test(text) &&
    !/\bcart\s+(?:mein|me)\s+add\b/i.test(text)
  ) {
    return 'getMyCart';
  }
  if (/\baddress(?:es)?\b/i.test(text) && !/\b(add|update|edit|delete|remove|change|modify)\b/i.test(text)) {
    return 'getMyAddresses';
  }
  return null;
}

function buildFallbackSearchArgs(message = '', history = []) {
  const text = message.trim();
  const args = { limit: 10 };

  const budgetMatch = text.match(/(?:under|below|less\s+than|max|within|andar)\s*(?:rs\.?|inr|₹)?\s*(\d+)/i)
    || text.match(/(?:rs\.?|inr|₹)\s*(\d+)\s*(?:ke\s+andar|or\s+less|below|under)/i);
  if (budgetMatch) {
    args.maxPrice = Number(budgetMatch[1]);
  }

  if (/\b(sale|discount|discounted|offer|offers|deal|deals|special|specials)\b/i.test(text)) {
    args.onSale = true;
  }
  if (/\b(cheaper|cheapest|lowest\s+price|most\s+affordable|sasta|sabse\s+sasta)\b/i.test(text)) {
    args.sort = 'price-asc';
    if (/\b(cheapest|lowest\s+price|most\s+affordable|sabse\s+sasta)\b/i.test(text)) {
      args.limit = 1;
    }
  } else if (/\b(expensive|highest[\s-]+priced?|most\s+expensive|costly|costliest|sabse\s+mehenga|mehenga|mahanga|sabse\s+mahanga|sabse\s+costly)\b/i.test(text)) {
    args.sort = 'price-desc';
    args.limit = 1;
  } else if (/\b(best[\s-]?sell|bestselling|trending|popular)\b/i.test(text)) {
    args.sort = 'bestsellers';
  }

  // Extract meaningful search terms without hardcoding any category or product names
  const stopWords = new Set([
    'show', 'me', 'some', 'find', 'search', 'for', 'suggest', 'recommend', 'a', 'an', 'the',
    'do', 'you', 'have', 'any', 'is', 'there', 'are', 'what', 'which', 'best', 'good',
    'useful', 'something', 'product', 'products', 'item', 'items', 'under', 'below',
    'less', 'than', 'within', 'budget', 'price', 'rs', 'inr', 'cheaper', 'cheapest',
    'ones', 'one', 'please', 'tell', 'about', 'sale', 'discounted', 'bestselling',
    'bestseller', 'bestsellers', 'trending', 'popular', 'my', 'ke', 'andar', 'koi',
    'bdiya', 'si', 'dikha', 'dikhao', 'dikhaiye', 'bta', 'btao', 'batao', 'chahiye',
    'chaiye', 'need', 'looking', 'similar', 'dio', 'de', 'usme', 'isme', 'jitni',
    'jitne', 'saari', 'sab', 'mai', 'main', 'btata', 'bata', 'hu', 'hoon', 'fir',
    'phir', 'mujhe', 'kaunsi', 'kaunsa', 'bss', 'bas', 'abhi', 'liye', 'toh', 'hai',
    'hain', 'yrr', 'yaar', 'all', 'only', 'just', 'expensive', 'highest', 'priced',
    'costly', 'costliest', 'mehenga', 'mahanga', 'sabse', 'affordable', 'lowest', 'we',
  ]);

  const cleanedTokens = text
    .replace(/₹|\d+/g, ' ')
    .toLowerCase()
    .split(/[^a-z]+/)
    .filter((w) => w.length >= 3 && !stopWords.has(w));

  if (cleanedTokens.length > 0 && !args.onSale && args.sort !== 'bestsellers') {
    args.query = cleanedTokens.slice(0, 3).join(' ');
  } else if (/\bcheaper\b/i.test(text) && !args.query) {
    const prev = getLatestShownProducts(history);
    if (prev[0]?.price && typeof args.maxPrice !== 'number') {
      args.maxPrice = Math.max(1, Math.round(prev[0].price));
    }
  }

  if (!args.query && !args.onSale && !args.sort && typeof args.maxPrice !== 'number') {
    args.query = text.slice(0, 100);
  }

  return applySearchContext(text, args, history);
}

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
  } else if (toolName === 'getMyWishlist' || toolName === 'getMyCart') {
    const items = Array.isArray(result.data.items)
      ? result.data.items
      : Array.isArray(result.data.products)
        ? result.data.products
        : [];
    for (const item of items) {
      const raw = item?.product && typeof item.product === 'object' ? item.product : item;
      const key = raw?.id || raw?._id || raw?.slug || raw?.name;
      if (key && !productMap.has(key)) {
        const resolvedImage =
          raw?.imageUrl ||
          raw?.image ||
          raw?.thumbnail ||
          (Array.isArray(raw?.images) ? raw.images[0] : null) ||
          item?.imageUrl ||
          item?.image ||
          null;
        productMap.set(key, {
          ...raw,
          ...(resolvedImage ? { imageUrl: resolvedImage, image: raw?.image || resolvedImage } : {}),
        });
      }
    }
  }
}

function collectOrdersFromToolResult(toolName, result, orderMap) {
  if (!result?.ok || !result.data) return;
  if (toolName === 'getMyOrders' && Array.isArray(result.data.orders)) {
    for (const o of result.data.orders) {
      const key = o.orderId || o.orderNumber;
      if (key && !orderMap.has(key)) orderMap.set(key, o);
    }
  } else if (toolName === 'getMyOrderDetails' && (result.data.orderId || result.data.orderNumber)) {
    const key = result.data.orderId || result.data.orderNumber;
    if (key && !orderMap.has(key)) orderMap.set(key, result.data);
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
          .map(({ id: _id, image: _i, imageUrl: _iu, productUrl: _pu, url: _u, ...rest }) => rest),
      },
    };
  }
  const { image: _i, imageUrl: _iu, productUrl: _pu, url: _u, ...restData } = result.data;
  return { ...result, data: restData };
}

/**
 * Ensure the assistant's text response never contradicts structured product results.
 */
export function reconcileProductSearchResponse(content, products, language = 'en', userMessage = '') {
  if (
    userMessage &&
    /\b(change|edit|update|modify)\b.*\baddress\b|\baddress\b.*\b(change|edit|update|modify)\b/i.test(userMessage) &&
    !/\border\b/i.test(userMessage)
  ) {
    return language === 'hi-en'
      ? 'Apna saved address change karne ke liye, kripya apne Profile (/account/profile) par jayein aur wahan se apna address edit karein.'
      : 'To change your saved address, please go to your Profile (/account/profile) and edit your address there.';
  }
  const text = String(content || '').trim();
  const note =
    language === 'hi-en'
      ? '\n\nAgar koi product out of stock hai, toh aap uske product page par jaakar "Notify me when available" form mein apna Email aur Mobile number daal sakte hain taaki stock aane par aapko alert mil jaye.'
      : '\n\nIf a product is out of stock, you can open its product page and fill out the "Notify me when available" form (with your Email and Mobile) to get notified when it is back in stock.';

  if (!Array.isArray(products) || products.length === 0) {
    if (
      /(?:out\s+of\s+stock|stock\s+mein\s+nahi)/i.test(text) &&
      !/notify\s+me|product\s+page|form\s+(?:mein|me|fill)/i.test(text)
    ) {
      return `${content}${note}`;
    }
    return content;
  }

  const falseEmptyPattern = /(?:koi\s+(?:bhi\s+)?products?\s+(?:available\s+)?(?:nahi|nhi)|products?\s+(?:available\s+)?(?:nahi|nhi)\s+h(?:ai|ain)?|no\s+products?\s+(?:found|available)|couldn'?t\s+find\s+any\s+products?|could\s+not\s+find\s+any\s+products?|category\s+(?:is\s+)?empty)/i;
  const hasOutOfStock = products.some((p) => p?.inStock === false);
  let resolved = content;
  if (!text || falseEmptyPattern.test(text)) {
    const count = products.length;
    if (language === 'hi-en') {
      resolved = `Maine aapke liye ${count} product${count === 1 ? '' : 's'} dhoondh liye hain! Neeche diye gaye product cards dekhein:`;
    } else {
      resolved = `I found ${count} product${count === 1 ? '' : 's'} for you! Please check the product cards below:`;
    }
  }

  if (hasOutOfStock && !/notify\s+me|restock|back\s+in\s+stock|out[\s-]+of[\s-]+stock\s+form/i.test(resolved)) {
    resolved = `${resolved}${note}`;
  }

  return resolved;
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

  async _isMessageInScope(message, history) {
    if (isInFabuniqoScope(message, history, { storeCapabilities: env.STORE_CAPABILITIES })) return true;
    if (isExplicitlyOutOfScope(message)) return false;
    try {
      const lookup = await ecommerceService.resolveCategory(message);
      if (lookup?.resolved || lookup?.ambiguous) return true;
    } catch {
      // Ignore category lookup errors during scope check
    }
    return false;
  }

  async _getRuntimeConfig() {
    let providerName = env.AI_PROVIDER;
    let modelOverride = null;
    let systemPrompt = await getActiveSystemPromptText();
    let temperature = 0.4;

    try {
      const settings = await ChatbotSetting.find({
        key: { $in: ['ai.provider', 'ai.model', 'ai.temperature'] },
      }).lean();

      for (const s of settings) {
        if (
          s.key === 'ai.provider' &&
          (s.value === 'gemini' || s.value === 'groq' || s.value === 'ollama' || s.value === 'openai')
        ) {
          providerName = s.value;
        } else if (s.key === 'ai.model' && typeof s.value === 'string' && s.value.trim()) {
          modelOverride = s.value.trim();
        } else if (s.key === 'ai.temperature' && typeof s.value === 'number') {
          temperature = s.value;
        }
      }
    } catch {
      // Fall back to environment defaults if DB settings query fails
    }

    const provider = this.providerFactory(providerName, modelOverride);
    return { provider, systemPrompt: systemPrompt || DEFAULT_SYSTEM_PROMPT, temperature };
  }

  _buildMessages(systemPrompt, history, userMessage, language = SUPPORTED_LANGUAGES.EN) {
    const languageDirective =
      language === SUPPORTED_LANGUAGES.HI_EN
        ? 'LANGUAGE RULE: Respond strictly in Roman Hinglish (Hindi written using English/Latin letters only, e.g., "Namaste! Main aapki kaise madad kar sakta hoon?"). NEVER use Hindi Devanagari script. Even if a tool returns AUTH_REQUIRED or an error, always reply in Roman Hinglish.'
        : 'LANGUAGE RULE: Respond strictly in clear, natural English.';

    const msgs = [{ role: 'system', content: `${systemPrompt}\n\n${languageDirective}` }];
    const includeProductContext = !isUnrelatedQuery(userMessage);
    const latestProducts = includeProductContext ? getLatestShownProducts(history) : [];

    for (const item of history) {
      msgs.push({ role: item.role, content: item.content });
    }

    if (latestProducts.length > 0) {
      const summary = latestProducts
        .map((p, idx) => `${idx + 1}. ${p.name} (id: ${p.id}, price: ₹${p.price ?? 'N/A'})`)
        .join('; ');
      msgs.push({
        role: 'system',
        content: `Recently shown products in this conversation (use getProductDetails with the exact id if customer asks about one of them): ${summary}`,
      });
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

      if (!(await this._isMessageInScope(message, history))) {
        const refusal = getOutOfScopeMessage(activeLanguage);
        const latencyMs = Date.now() - startTime;
        await persistConversationTurn({
          conversationId: conversation.conversationId,
          requestId,
          userContent: message,
          assistantContent: refusal,
          products: [],
          provider: env.AI_PROVIDER,
          model: 'scope_guard',
          latencyMs,
          customerRefId: customerDoc?._id || null,
        });
        return {
          conversationId: conversation.conversationId,
          requestId,
          language: activeLanguage,
          message: { role: 'assistant', content: refusal },
          products: [],
          orders: [],
          provider: env.AI_PROVIDER,
          model: 'scope_guard',
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          toolCallsCount: 0,
          latencyMs,
        };
      }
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

      if (isExternalMarketplaceRequest(message)) {
        const reply =
          activeLanguage === 'hi-en'
            ? 'Main sirf is connected store ke liye madad kar sakta hoon aur kisi external website se order ya search nahi kar sakta. Agar aapko hamare store ke products ya orders mein madad chahiye, toh batayein!'
            : "I can only assist with the currently connected store and cannot place orders or search external websites. Let me know if you'd like help with anything in our store!";
        const latencyMs = Date.now() - startTime;
        if (typeof onEvent === 'function') {
          onEvent(SSE_EVENTS.CONTENT, { delta: reply });
          onEvent(SSE_EVENTS.DONE, {
            conversationId: conversation.conversationId,
            requestId,
            provider: env.AI_PROVIDER,
            model: 'marketplace_guard',
            language: activeLanguage,
            products: [],
            orders: [],
            usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
            toolCallsCount: 0,
            latencyMs,
          });
        }
        await persistConversationTurn({
          conversationId: conversation.conversationId,
          requestId,
          userContent: message,
          assistantContent: reply,
          products: [],
          provider: env.AI_PROVIDER,
          model: 'marketplace_guard',
          latencyMs,
          customerRefId: customerDoc?._id || null,
        });
        return {
          conversationId: conversation.conversationId,
          requestId,
          message: { role: 'assistant', content: reply },
          products: [],
          orders: [],
          provider: env.AI_PROVIDER,
          model: 'marketplace_guard',
          language: activeLanguage,
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          toolCallsCount: 0,
          latencyMs,
        };
      }

      const { provider, systemPrompt, temperature } = await this._getRuntimeConfig();
      const isSmallTalk = SMALL_TALK_REGEX.test(message.trim());
      const tools = isSmallTalk ? [] : await this.executor.getEnabledToolDefinitions();

      const workingMessages = this._buildMessages(systemPrompt, history, message, activeLanguage);

      let totalUsage = { promptTokens: 0, completionTokens: 0, totalTokens: 0 };
      let toolCallsCount = 0;
      let finalContent = '';
      const streamProducts = new Map();
      const streamOrders = new Map();
      let usedModel = provider.defaultModel;
      const turnToolCache = new Map();
      const collectedProducts = new Map();
      const collectedOrders = new Map();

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
          const mandatoryAccountTool = detectMandatoryAccountTool(message);
          if (round === 0 && toolCallsCount === 0 && mandatoryAccountTool) {
            const syntheticId = `call_mandatory_${crypto.randomUUID()}`;
            const forcedResult = await this.executor.execute({
              toolName: mandatoryAccountTool,
              rawArguments: {},
              authContext,
              conversationId: conversation.conversationId,
              requestId,
              language: activeLanguage,
              signal,
            });
            toolCallsCount += 1;
            workingMessages.push({
              role: 'assistant',
              content: '',
              toolCalls: [{ id: syntheticId, name: mandatoryAccountTool, arguments: {} }],
            });
            workingMessages.push({
              role: 'tool',
              toolCallId: syntheticId,
              name: mandatoryAccountTool,
              content: JSON.stringify(sanitizeToolResultForAI(forcedResult)),
            });
            continue;
          }

          if (
            round === 0 &&
            toolCallsCount === 0 &&
            requiresMandatoryProductSearch(message, history)
          ) {
            const derivedArgs = buildFallbackSearchArgs(message, history);
            const syntheticId = `call_mandatory_${crypto.randomUUID()}`;
            logger.info(
              {
                requestId,
                operation: 'mandatory_product_search_enforced',
                arguments: derivedArgs,
              },
              'Enforcing mandatory live searchProducts call'
            );

            toolCallsCount += 1;
            const forcedResult = await this.executor.execute({
              toolName: 'searchProducts',
              rawArguments: derivedArgs,
              authContext,
              conversationId: conversation.conversationId,
              requestId,
              language: activeLanguage,
              signal,
            });
            collectProductsFromToolResult('searchProducts', forcedResult, collectedProducts);

            workingMessages.push({
              role: 'assistant',
              content: '',
              toolCalls: [{ id: syntheticId, name: 'searchProducts', arguments: derivedArgs }],
            });
            workingMessages.push({
              role: 'tool',
              toolCallId: syntheticId,
              name: 'searchProducts',
              content: JSON.stringify(sanitizeToolResultForAI(forcedResult)),
            });
            continue;
          }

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
          const effectiveArguments =
            tc.name === 'searchProducts'
              ? applySearchContext(message, tc.arguments, history)
              : tc.arguments;
          tc.arguments = effectiveArguments;
          const cacheKey = `${tc.name}:${JSON.stringify(effectiveArguments || {})}`;
          let result = turnToolCache.get(cacheKey);
          if (!result) {
            result = await this.executor.execute({
              toolName: tc.name,
              rawArguments: effectiveArguments,
              authContext,
              conversationId: conversation.conversationId,
              requestId,
              language: activeLanguage,
              signal,
            });
            turnToolCache.set(cacheKey, result);
          }

          collectProductsFromToolResult(tc.name, result, collectedProducts);
          collectOrdersFromToolResult(tc.name, result, collectedOrders);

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
      const orders = Array.from(collectedOrders.values());
      finalContent = reconcileProductSearchResponse(finalContent, products, activeLanguage, message);

      await persistConversationTurn({
        conversationId: conversation.conversationId,
        requestId,
        userContent: message,
        assistantContent: finalContent,
        products,
        orders,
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
        orders,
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
    let activeModel = env.GEMINI_MODEL;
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

      if (!(await this._isMessageInScope(message, history))) {
        const refusal = getOutOfScopeMessage(activeLanguage);
        const latencyMs = Date.now() - startTime;
        onEvent(SSE_EVENTS.CONTENT, { delta: refusal });
        await persistConversationTurn({
          conversationId: activeConversationId,
          requestId,
          userContent: message,
          assistantContent: refusal,
          products: [],
          provider: env.AI_PROVIDER,
          model: 'scope_guard',
          latencyMs,
          customerRefId: customerDoc?._id || null,
        });
        onEvent(SSE_EVENTS.MESSAGE_END, {
          conversationId: activeConversationId,
          requestId,
          provider: env.AI_PROVIDER,
          model: 'scope_guard',
          products: [],
          orders: [],
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          toolCallsCount: 0,
          latencyMs,
        });
        return;
      }
      if (isExternalMarketplaceRequest(message)) {
        const reply =
          activeLanguage === 'hi-en'
            ? 'Main sirf is connected store ke liye madad kar sakta hoon aur kisi external website se order ya search nahi kar sakta. Agar aapko hamare store ke products ya orders mein madad chahiye, toh batayein!'
            : "I can only assist with the currently connected store and cannot place orders or search external websites. Let me know if you'd like help with anything in our store!";
        const latencyMs = Date.now() - startTime;
        if (typeof onEvent === 'function') {
          onEvent(SSE_EVENTS.CONTENT, { delta: reply });
          onEvent(SSE_EVENTS.DONE, {
            conversationId: conversation.conversationId,
            requestId,
            provider: env.AI_PROVIDER,
            model: 'marketplace_guard',
            language: activeLanguage,
            products: [],
            orders: [],
            usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
            toolCallsCount: 0,
            latencyMs,
          });
        }
        await persistConversationTurn({
          conversationId: conversation.conversationId,
          requestId,
          userContent: message,
          assistantContent: reply,
          products: [],
          provider: env.AI_PROVIDER,
          model: 'marketplace_guard',
          latencyMs,
          customerRefId: customerDoc?._id || null,
        });
        return {
          conversationId: conversation.conversationId,
          requestId,
          message: { role: 'assistant', content: reply },
          products: [],
          orders: [],
          provider: env.AI_PROVIDER,
          model: 'marketplace_guard',
          language: activeLanguage,
          usage: { promptTokens: 0, completionTokens: 0, totalTokens: 0 },
          toolCallsCount: 0,
          latencyMs,
        };
      }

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
      const streamOrders = new Map();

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
          const mandatoryAccountTool = detectMandatoryAccountTool(message);
          if (round === 0 && toolCallsCount === 0 && mandatoryAccountTool) {
            const syntheticId = `call_mandatory_${crypto.randomUUID()}`;
            const forcedResult = await this.executor.execute({
              toolName: mandatoryAccountTool,
              rawArguments: {},
              authContext,
              conversationId: conversation.conversationId,
              requestId,
              language: activeLanguage,
              signal,
            });
            toolCallsCount += 1;
            workingMessages.push({
              role: 'assistant',
              content: '',
              toolCalls: [{ id: syntheticId, name: mandatoryAccountTool, arguments: {} }],
            });
            workingMessages.push({
              role: 'tool',
              toolCallId: syntheticId,
              name: mandatoryAccountTool,
              content: JSON.stringify(sanitizeToolResultForAI(forcedResult)),
            });
            continue;
          }

          if (
            round === 0 &&
            toolCallsCount === 0 &&
            requiresMandatoryProductSearch(message, history)
          ) {
            const derivedArgs = buildFallbackSearchArgs(message, history);
            const syntheticId = `call_mandatory_${crypto.randomUUID()}`;
            toolCallsCount += 1;

            onEvent(SSE_EVENTS.TOOL_STATUS, {
              callId: syntheticId,
              toolName: 'searchProducts',
              status: 'executing',
            });

            const forcedResult = await this.executor.execute({
              toolName: 'searchProducts',
              rawArguments: derivedArgs,
              authContext,
              conversationId: activeConversationId,
              requestId,
              language: activeLanguage,
              signal,
            });
            collectProductsFromToolResult('searchProducts', forcedResult, streamProducts);

            onEvent(SSE_EVENTS.TOOL_STATUS, {
              callId: syntheticId,
              toolName: 'searchProducts',
              status: forcedResult.ok ? 'completed' : 'failed',
            });

            if (streamProducts.size > 0 && !signal?.aborted) {
              onEvent(SSE_EVENTS.PRODUCTS, {
                products: Array.from(streamProducts.values()),
              });
            }

            workingMessages.push({
              role: 'assistant',
              content: '',
              toolCalls: [{ id: syntheticId, name: 'searchProducts', arguments: derivedArgs }],
            });
            workingMessages.push({
              role: 'tool',
              toolCallId: syntheticId,
              name: 'searchProducts',
              content: JSON.stringify(sanitizeToolResultForAI(forcedResult)),
            });
            continue;
          }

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
          const effectiveArguments =
            tc.name === 'searchProducts'
              ? applySearchContext(message, tc.arguments, history)
              : tc.arguments;
          tc.arguments = effectiveArguments;

          onEvent(SSE_EVENTS.TOOL_STATUS, {
            callId: tc.id,
            toolName: tc.name,
            status: 'executing',
          });

          const result = await this.executor.execute({
            toolName: tc.name,
            rawArguments: effectiveArguments,
            authContext,
            conversationId: activeConversationId,
            requestId,
            language: activeLanguage,
            signal,
          });

          collectProductsFromToolResult(tc.name, result, streamProducts);
          collectOrdersFromToolResult(tc.name, result, streamOrders);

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
      const orders = Array.from(streamOrders.values());
      finalContent = reconcileProductSearchResponse(finalContent, products, activeLanguage, message);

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
        orders,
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
