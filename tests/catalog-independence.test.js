import test from 'node:test';
import assert from 'node:assert/strict';
import { EcommerceService } from '../src/integrations/ecommerce/ecommerce.service.js';
import { isInFabuniqoScope } from '../src/utils/scopeGuard.js';

test('Dynamic category resolution works on a Pet Store catalog with spelling variations', async () => {
  const petClient = {
    async request({ url }) {
      if (url === '/categories/categories') {
        return {
          success: true,
          categories: [
            { _id: 'pet_1', name: 'Dog Food', slug: 'dog-food', status: 'active', children: [] },
            { _id: 'pet_2', name: 'Cat Toys', slug: 'cat-toys', status: 'active', children: [] },
            { _id: 'pet_3', name: 'Aquarium Supplies', slug: 'aquarium-supplies', status: 'active', children: [] },
          ],
        };
      }
      return { success: true, products: [] };
    },
  };

  const service = new EcommerceService(petClient);

  const exact = await service.resolveCategory('Dog Food');
  assert.equal(exact.resolved.id, 'pet_1');
  assert.equal(exact.ambiguous, false);

  const typo = await service.resolveCategory('aquariun supplies');
  assert.equal(typo.resolved.id, 'pet_3');
  assert.equal(typo.ambiguous, false);
});

test('Dynamic category resolution detects ambiguous categories on a Fashion Store catalog', async () => {
  const fashionClient = {
    async request({ url }) {
      if (url === '/categories/categories') {
        return {
          success: true,
          categories: [
            { _id: 'f_1', name: "Men's Shoes", slug: 'mens-shoes', status: 'active', children: [] },
            { _id: 'f_2', name: "Women's Shoes", slug: 'womens-shoes', status: 'active', children: [] },
            { _id: 'f_3', name: 'Winter Jackets', slug: 'winter-jackets', status: 'active', children: [] },
          ],
        };
      }
      return { success: true, products: [] };
    },
  };

  const service = new EcommerceService(fashionClient);

  const ambiguous = await service.resolveCategory('Shoes');
  assert.equal(ambiguous.resolved, null);
  assert.equal(ambiguous.ambiguous, true);
  assert.equal(ambiguous.candidates.length, 2);

  const specific = await service.resolveCategory("Women's Shoes");
  assert.equal(specific.resolved.id, 'f_2');
  assert.equal(specific.ambiguous, false);
});

test('Scope guard handles follow-up messages using conversation context without hardcoded catalog keywords', () => {
  const history = [{ role: 'assistant', content: 'Here are the available items.' }];
  assert.equal(isInFabuniqoScope('any other?', history), true);
  assert.equal(isInFabuniqoScope('what about the second one?', history), true);
  assert.equal(isInFabuniqoScope('Write a Python script', history), false);
});
