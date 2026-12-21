import test from 'node:test';
import assert from 'node:assert/strict';
import { ChatService } from '../src/services/chat.service.js';
import { ToolRegistry, createDefaultTools } from '../src/tools/registry.js';
import { ToolExecutor } from '../src/tools/executor.js';
import { Conversation } from '../src/models/Conversation.js';
import { Message } from '../src/models/Message.js';
import { ChatbotCustomer } from '../src/models/ChatbotCustomer.js';
import { ChatbotSetting } from '../src/models/ChatbotSetting.js';
import { UsageLog } from '../src/models/UsageLog.js';

function mockPersistence(t, historyDocs = []) {
  t.mock.method(ChatbotCustomer, 'findOneAndUpdate', async () => ({ _id: 'cust_ms_1' }));
  t.mock.method(ChatbotCustomer, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Conversation, 'findOne', async () => ({
    conversationId: 'conv_ms_1',
    language: 'en',
    status: 'active',
    save: async () => {},
  }));
  t.mock.method(Conversation, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Message, 'find', () => ({
    sort: () => ({
      limit: () => ({
        lean: async () => historyDocs,
      }),
    }),
  }));
  t.mock.method(Message, 'insertMany', async (docs) => docs);
  t.mock.method(Message, 'updateMany', async () => ({ modifiedCount: 2 }));
  t.mock.method(ChatbotSetting, 'find', () => ({ lean: async () => [] }));
  t.mock.method(UsageLog, 'create', async () => ({}));
}

test('ChatService enforces live searchProducts when AI skips tool call on product query', async (t) => {
  mockPersistence(t);

  let aiRound = 0;
  let searchCallCount = 0;
  const mockProvider = {
    name: 'ollama',
    defaultModel: 'qwen3.5:4b',
    async chat({ messages }) {
      aiRound += 1;
      if (aiRound === 1) {
        // AI tries to answer from memory without calling searchProducts
        return {
          content: 'Sure, I recommend imaginary wireless headphones!',
          toolCalls: [],
          model: 'qwen3.5:4b',
          usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
        };
      }
      // Second round receives real tool output
      const toolMsg = messages.find((m) => m.role === 'tool' && m.name === 'searchProducts');
      assert.ok(toolMsg, 'AI must receive mandatory searchProducts tool output');
      return {
        content: 'Here is a matching gift under ₹500 from our live catalog.',
        toolCalls: [],
        model: 'qwen3.5:4b',
        usage: { promptTokens: 20, completionTokens: 12, totalTokens: 32 },
      };
    },
  };

  const mockEcommerceService = {
    async searchProducts(args) {
      searchCallCount += 1;
      assert.equal(args.maxPrice, 500);
      return {
        data: {
          products: [
            {
              id: 'prod_gift_1',
              name: 'Gift Necklace',
              price: 399,
              productUrl: '/product/gift-necklace',
              inStock: true,
            },
          ],
          total: 1,
        },
        cacheHit: false,
      };
    },
  };

  const registry = new ToolRegistry(createDefaultTools(mockEcommerceService));
  const executor = new ToolExecutor(registry, { useDbConfig: false, recordExecutions: false });
  const service = new ChatService({
    providerFactory: () => mockProvider,
    executor,
  });

  const res = await service.processMessage({
    message: 'Suggest a gift under ₹500',
    conversationId: 'conv_ms_1',
    language: 'en',
  });

  assert.equal(searchCallCount, 1);
  assert.equal(res.toolCallsCount, 1);
  assert.equal(res.products.length, 1);
  assert.equal(res.products[0].id, 'prod_gift_1');
});

test('ChatService preserves the recent product category for cheapest follow-ups', async (t) => {
  mockPersistence(t, [
    {
      role: 'assistant',
      content: 'Here are anklets.',
      products: [
        { id: 'anklet_1', name: 'New anklet', price: 128, category: 'Anklets & Toe Rings' },
        { id: 'anklet_2', name: 'Other anklet', price: 144, category: 'Anklets & Toe Rings' },
      ],
    },
  ]);

  let aiRound = 0;
  const mockProvider = {
    name: 'ollama',
    defaultModel: 'qwen3.5:4b',
    async chat() {
      aiRound += 1;
      if (aiRound === 1) {
        return {
          content: '',
          toolCalls: [{
            id: 'tc_cheapest',
            name: 'searchProducts',
            arguments: { sort: 'price-asc', limit: 20 },
          }],
          model: 'qwen3.5:4b',
          usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
        };
      }
      return {
        content: 'The cheapest anklet is ₹128.',
        toolCalls: [],
        model: 'qwen3.5:4b',
        usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
      };
    },
  };

  const mockEcommerceService = {
    async searchProducts(args) {
      assert.equal(args.category, 'Anklets & Toe Rings');
      assert.equal(args.sort, 'price-asc');
      return {
        data: {
          products: [
            { id: 'anklet_1', name: 'New anklet', price: 128, category: 'Anklets & Toe Rings' },
          ],
          total: 1,
        },
        cacheHit: false,
      };
    },
  };

  const registry = new ToolRegistry(createDefaultTools(mockEcommerceService));
  const executor = new ToolExecutor(registry, { useDbConfig: false, recordExecutions: false });
  const service = new ChatService({
    providerFactory: () => mockProvider,
    executor,
  });

  const res = await service.processMessage({
    message: 'Which one is the cheapest',
    conversationId: 'conv_ms_1',
    language: 'en',
  });

  assert.equal(res.products.length, 1);
  assert.equal(res.products[0].category, 'Anklets & Toe Rings');
});

test('ChatService does NOT trigger searchProducts for greetings, orders, or addresses', async (t) => {
  mockPersistence(t, [
    {
      role: 'assistant',
      content: 'Here are some earrings.',
      products: [{ id: 'p1', name: 'Jhumka', price: 99, slug: 'jhumka' }],
      createdAt: new Date(),
    },
  ]);

  let searchCalled = false;
  let capturedMessages = [];
  const mockProvider = {
    name: 'ollama',
    defaultModel: 'qwen3.5:4b',
    async chat({ messages }) {
      capturedMessages = messages;
      return {
        content: 'Handled without product search.',
        toolCalls: [],
        model: 'qwen3.5:4b',
        usage: { promptTokens: 5, completionTokens: 5, totalTokens: 10 },
      };
    },
  };

  const mockEcommerceService = {
    async searchProducts() {
      searchCalled = true;
      return { data: { products: [] }, cacheHit: false };
    },
  };

  const registry = new ToolRegistry(createDefaultTools(mockEcommerceService));
  const executor = new ToolExecutor(registry, { useDbConfig: false, recordExecutions: false });
  const service = new ChatService({
    providerFactory: () => mockProvider,
    executor,
  });

  for (const msg of ['Hello!', 'Where is my order?', 'Tell me my saved address']) {
    await service.processMessage({
      message: msg,
      conversationId: 'conv_ms_1',
      language: 'en',
    });
    assert.equal(searchCalled, false, `Should not call searchProducts for "${msg}"`);
    const staleCtx = capturedMessages.some((m) =>
      String(m.content || '').includes('Recently shown products')
    );
    assert.equal(staleCtx, false, `Should not inject stale product context for "${msg}"`);
  }
});

test('ChatService does NOT execute duplicate searchProducts when AI already called it', async (t) => {
  mockPersistence(t);

  let aiRound = 0;
  let searchCallCount = 0;
  const mockProvider = {
    name: 'ollama',
    defaultModel: 'qwen3.5:4b',
    async chat() {
      aiRound += 1;
      if (aiRound === 1) {
        return {
          content: '',
          toolCalls: [{ id: 'tc_1', name: 'searchProducts', arguments: { sort: 'bestsellers' } }],
          model: 'qwen3.5:4b',
          usage: { promptTokens: 10, completionTokens: 10, totalTokens: 20 },
        };
      }
      return {
        content: 'Here are our best-selling products.',
        toolCalls: [],
        model: 'qwen3.5:4b',
        usage: { promptTokens: 15, completionTokens: 10, totalTokens: 25 },
      };
    },
  };

  const mockEcommerceService = {
    async searchProducts() {
      searchCallCount += 1;
      return {
        data: {
          products: [{ id: 'b1', name: 'Bestseller Item', price: 199, productUrl: '/product/b1' }],
          total: 1,
        },
        cacheHit: false,
      };
    },
  };

  const registry = new ToolRegistry(createDefaultTools(mockEcommerceService));
  const executor = new ToolExecutor(registry, { useDbConfig: false, recordExecutions: false });
  const service = new ChatService({
    providerFactory: () => mockProvider,
    executor,
  });

  const res = await service.processMessage({
    message: 'What are your best-selling products?',
    conversationId: 'conv_ms_1',
    language: 'en',
  });

  assert.equal(searchCallCount, 1);
  assert.equal(res.toolCallsCount, 1);
  assert.equal(res.products.length, 1);
});
