import test from 'node:test';
import assert from 'node:assert/strict';
import { EcommerceService } from '../src/integrations/ecommerce/ecommerce.service.js';
import { createDefaultTools, ToolRegistry } from '../src/tools/registry.js';
import { ToolExecutor } from '../src/tools/executor.js';
import { ExternalServiceError } from '../src/utils/errors.js';

test('getCategories dynamically fetches and flattens parent and child categories', async () => {
  const mockClient = {
    async request({ url }) {
      assert.equal(url, '/categories/categories');
      return {
        success: true,
        categories: [
          {
            _id: 'cat_parent_1',
            name: 'Home & Kitchen',
            slug: 'home-and-living',
            status: 'active',
            level: 0,
            children: [
              {
                _id: 'cat_child_1',
                name: 'Kitchen Organizers',
                slug: 'kitchen-organizers',
                status: 'active',
                level: 1,
                parent: 'cat_parent_1',
                children: [],
              },
            ],
          },
          {
            _id: 'cat_inactive',
            name: 'Hidden Category',
            slug: 'hidden',
            status: 'inactive',
          },
        ],
      };
    },
  };

  const service = new EcommerceService(mockClient);
  const { data } = await service.getCategories();

  assert.equal(data.total, 2);
  assert.equal(data.categories[0].id, 'cat_parent_1');
  assert.equal(data.categories[1].id, 'cat_child_1');
  assert.equal(data.categories[1].parent, 'cat_parent_1');
});

test('searchProducts resolves newly added categories dynamically without hardcoded mappings', async () => {
  const recordedCalls = [];
  const mockClient = {
    async request({ url, params }) {
      recordedCalls.push({ url, params });
      if (url === '/categories/categories') {
        return {
          success: true,
          categories: [
            {
              _id: '699900000000000000000099',
              name: 'Pet Care & Grooming',
              slug: 'pet-care-grooming',
              status: 'active',
              children: [],
            },
          ],
        };
      }
      if (url === '/products/category/pet-care-grooming') {
        return {
          success: true,
          pagination: { total: 1, page: 1, limit: 20, hasNextPage: false },
          products: [
            {
              _id: 'prod_pet_1',
              title: 'Silicone Pet Grooming Brush',
              slug: 'silicone-pet-grooming-brush',
              minPrice: 199,
              maxPrice: 299,
              maxDiscountPercentage: 33,
              variants: [
                {
                  finalPrice: 199,
                  price: { base: 299, current: 199, discountPercentage: 33 },
                  inventory: { quantity: 10 },
                },
              ],
            },
          ],
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  };

  const service = new EcommerceService(mockClient);
  const { data } = await service.searchProducts({
    category: 'Pet Care',
    maxPrice: 250,
    onSale: true,
  });

  const productCall = recordedCalls.find((c) => c.url === '/products/category/pet-care-grooming');
  assert.ok(productCall, 'Should call /products/category/:slug');
  assert.equal(productCall.params.tags, 'on-sale');
  assert.equal(productCall.params.maxPrice, 250);
  assert.equal(data.resolvedCategory.name, 'Pet Care & Grooming');
  assert.equal(data.products.length, 1);
  assert.equal(data.products[0].id, 'prod_pet_1');
});

test('searchProducts resolves a category named in query and filters by budget', async () => {
  const recordedCalls = [];
  const mockClient = {
    async request({ url, params }) {
      recordedCalls.push({ url, params });
      if (url === '/categories/categories') {
        return {
          success: true,
          categories: [
            {
              _id: 'cat_anklets',
              name: 'Anklets & Toe Rings',
              slug: 'anklets-category',
              status: 'active',
              children: [],
            },
          ],
        };
      }
      if (url === '/products/category/anklets-category') {
        return {
          success: true,
          products: [
            { _id: 'anklet_valid', name: 'Silver Anklet', slug: 'silver-anklet', minPrice: 144, category: { name: 'Anklets & Toe Rings' } },
            { _id: 'earring_wrong', name: 'Jhumka Earrings', slug: 'jhumka-earrings', minPrice: 99, category: { name: 'Earrings & Studs' } },
            { _id: 'anklet_over_budget', name: 'Gold Anklet', slug: 'gold-anklet', minPrice: 199, category: { name: 'Anklets & Toe Rings' } },
          ],
        };
      }
      throw new Error(`Unexpected URL: ${url}`);
    },
  };

  const service = new EcommerceService(mockClient);
  const { data } = await service.searchProducts({
    query: 'Anklets & Toe Rings',
    maxPrice: 150,
  });

  assert.equal(recordedCalls.some((c) => c.url === '/products/category/anklets-category'), true);
  assert.deepEqual(data.products.map((p) => p.id), ['anklet_valid']);
});

test('searchProducts distinguishes empty category from unknown category and API failure', async () => {
  const emptyCatClient = {
    async request({ url }) {
      if (url === '/categories/categories') {
        return {
          success: true,
          categories: [{ _id: 'cat_empty_1', name: 'Empty New Category', slug: 'empty-new', status: 'active' }],
        };
      }
      return {
        success: true,
        pagination: { total: 0, page: 1, limit: 20, hasNextPage: false },
        products: [],
      };
    },
  };

  const service = new EcommerceService(emptyCatClient);

  // Existing category with 0 products
  const emptyRes = await service.searchProducts({ category: 'Empty New Category' });
  assert.equal(emptyRes.data.products.length, 0);
  assert.equal(emptyRes.data.emptyCategory, true);
  assert.equal(emptyRes.data.resolvedCategory.id, 'cat_empty_1');

  // Nonexistent category
  const unknownRes = await service.searchProducts({ category: 'Nonexistent Spacecrafts' });
  assert.equal(unknownRes.data.products.length, 0);
  assert.equal(unknownRes.data.categoryNotFound, true);
  assert.equal(unknownRes.data.availableCategories.length, 1);

  // API failure propagates as ExternalServiceError
  const failingService = new EcommerceService({
    async request() {
      throw new ExternalServiceError('Ecommerce API unavailable', 503);
    },
  });
  await assert.rejects(
    () => failingService.searchProducts({ category: 'Empty New Category' }),
    (err) => err instanceof ExternalServiceError
  );
});

test('getCategories tool is registered in default tool registry and executes cleanly', async () => {
  const mockService = {
    async getCategories() {
      return {
        data: { categories: [{ id: 'c1', name: 'Gifts', slug: 'gifts' }], total: 1 },
        cacheHit: false,
      };
    },
    async searchProducts() {
      return { data: { products: [], total: 0 }, cacheHit: false };
    },
    async getProductDetails() {
      return { data: {}, cacheHit: false };
    },
    async checkProductStock() {
      return { data: {}, cacheHit: false };
    },
    async getMyOrders() {
      return { data: {}, cacheHit: false };
    },
    async getMyOrderDetails() {
      return { data: {}, cacheHit: false };
    },
    async trackShipment() {
      return { data: {}, cacheHit: false };
    },
    async getAvailableCoupons() {
      return { data: {}, cacheHit: false };
    },
    async getMyProfile() {
      return { data: {}, cacheHit: false };
    },
    async getMyAddresses() {
      return { data: {}, cacheHit: false };
    },
    async getDefaultAddress() {
      return { data: {}, cacheHit: false };
    },
    async checkDeliveryAvailability() {
      return { data: {}, cacheHit: false };
    },
  };

  const tools = createDefaultTools(mockService);
  const registry = new ToolRegistry(tools);
  const executor = new ToolExecutor(registry, { useDbConfig: false, recordExecutions: false });
  const result = await executor.execute({
    toolName: 'getCategories',
    rawArguments: {},
    conversationId: 'conv_test_cat',
  });

  assert.equal(result.ok, true);
  assert.equal(result.data.total, 1);
  assert.equal(result.data.categories[0].name, 'Gifts');
});
