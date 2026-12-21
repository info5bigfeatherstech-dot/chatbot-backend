import test from 'node:test';
import assert from 'node:assert/strict';
import path from 'node:path';
import { PolicyService } from '../src/integrations/ecommerce/policy.service.js';

const sourcePath = path.resolve(
  'D:\\ecomm\\New folder (2)\\src\\config\\policies.js',
);

test('getStorePolicy retrieves real website return policy content', async () => {
  const service = new PolicyService(sourcePath);
  const result = await service.getStorePolicy({
    policyType: 'return',
    query: 'How many days do I have to return a product?',
  });

  assert.equal(result.found, true);
  assert.equal(result.slug, 'return-refund');
  assert.ok(result.sections.some((section) => /24 hours/i.test(section.content)));
});

test('getStorePolicy retrieves shipping policy and reports missing FAQ source', async () => {
  const service = new PolicyService(sourcePath);
  const shipping = await service.getStorePolicy({
    policyType: 'shipping',
    query: 'What are the shipping charges?',
  });
  const faq = await service.getStorePolicy({ policyType: 'faq' });

  assert.equal(shipping.found, true);
  assert.equal(shipping.slug, 'shipping-policy');
  assert.ok(shipping.sections.some((section) => /Shipping Charges/i.test(section.heading)));
  assert.equal(faq.found, false);
});
