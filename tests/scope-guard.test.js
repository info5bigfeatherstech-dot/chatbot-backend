import test from 'node:test';
import assert from 'node:assert/strict';
import { isInFabuniqoScope } from '../src/utils/scopeGuard.js';
import { ChatService } from '../src/services/chat.service.js';
import { Conversation } from '../src/models/Conversation.js';
import { Message } from '../src/models/Message.js';
import { ChatbotCustomer } from '../src/models/ChatbotCustomer.js';

test('isInFabuniqoScope allows greetings, ecommerce queries, pincodes, and valid follow-ups', () => {
  assert.equal(isInFabuniqoScope('Hello!'), true);
  assert.equal(isInFabuniqoScope('Namaste!'), true);
  assert.equal(isInFabuniqoScope('Show me earrings under ₹500'), true);
  assert.equal(isInFabuniqoScope('Mere order ka status kya hai?'), true);
  assert.equal(isInFabuniqoScope('Is delivery available at 110045?'), true);
  assert.equal(isInFabuniqoScope('110045'), true);
  assert.equal(isInFabuniqoScope('What is your return policy?'), true);
  assert.equal(
    isInFabuniqoScope('Tell me more about the second one', [{ role: 'assistant', content: 'Products...' }]),
    true
  );
});

test('isInFabuniqoScope rejects coding, general knowledge, and off-topic queries', () => {
  assert.equal(isInFabuniqoScope('Write a Python function to sort a list'), false);
  assert.equal(isInFabuniqoScope('What is the capital of France?'), false);
  assert.equal(isInFabuniqoScope('Tell me a joke'), false);
  assert.equal(isInFabuniqoScope('Solve this math equation: 2x + 5 = 15'), false);
  assert.equal(
    isInFabuniqoScope('Write a Python script', [{ role: 'assistant', content: 'Products...' }]),
    false
  );
});

test('ChatService blocks out-of-scope queries in English and Hinglish without calling AI or tools', async (t) => {
  t.mock.method(ChatbotCustomer, 'findOneAndUpdate', async () => ({ _id: 'cust_sg_1' }));
  t.mock.method(ChatbotCustomer, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Conversation, 'findOne', async () => ({
    conversationId: 'conv_sg_1',
    language: 'en',
    status: 'active',
    save: async () => {},
  }));
  t.mock.method(Conversation, 'updateOne', async () => ({ modifiedCount: 1 }));
  t.mock.method(Message, 'find', () => ({
    sort: () => ({ limit: () => ({ lean: async () => [] }) }),
  }));
  t.mock.method(Message, 'insertMany', async (docs) => docs);
  t.mock.method(Message, 'updateMany', async () => ({ modifiedCount: 2 }));

  let aiCalled = false;
  let toolCalled = false;
  const service = new ChatService({
    providerFactory: () => ({
      name: 'ollama',
      defaultModel: 'qwen3.5:4b',
      async chat() {
        aiCalled = true;
        return { content: 'Should not be called', toolCalls: [] };
      },
    }),
    executor: {
      async execute() {
        toolCalled = true;
        return { ok: true, data: {} };
      },
      async getEnabledToolDefinitions() {
        return [];
      },
    },
  });

  const enRes = await service.processMessage({
    message: 'Write a Python script to scrape websites',
    conversationId: 'conv_sg_1',
    language: 'en',
  });
  assert.equal(aiCalled, false);
  assert.equal(toolCalled, false);
  assert.equal(enRes.model, 'scope_guard');
  assert.match(enRes.message.content, /Fabuniqo/i);

  const hiRes = await service.processMessage({
    message: 'Tell me a joke about cricket',
    conversationId: 'conv_sg_1',
    language: 'hi-en',
  });
  assert.equal(aiCalled, false);
  assert.equal(toolCalled, false);
  assert.equal(hiRes.model, 'scope_guard');
  assert.match(hiRes.message.content, /Fabuniqo/i);
});
