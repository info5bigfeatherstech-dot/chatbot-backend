import test from 'node:test';
import assert from 'node:assert/strict';
import { ToolRegistry, createDefaultTools } from '../src/tools/registry.js';
import { ToolExecutor } from '../src/tools/executor.js';
import { EcommerceService } from '../src/integrations/ecommerce/ecommerce.service.js';
import { EcommerceClient } from '../src/integrations/ecommerce/ecommerce.client.js';
import { optionalCustomerAuth } from '../src/middleware/auth.middleware.js';
import jwt from 'jsonwebtoken';

test('ToolExecutor rejects unregistered tools', async () => {
  const executor = new ToolExecutor(new ToolRegistry([]), {
    useDbConfig: false,
    recordExecutions: false,
  });

  const res = await executor.execute({
    toolName: 'dropDatabase',
    rawArguments: {},
    authContext: { isAuthenticated: true, externalCustomerId: 'cust_1' },
  });

  assert.equal(res.ok, false);
  assert.match(res.error, /not registered/);
});

test('ToolExecutor validates tool arguments with Zod', async () => {
  const mockService = { searchProducts: async () => ({ data: { products: [] } }) };
  const registry = new ToolRegistry(createDefaultTools(mockService));
  const executor = new ToolExecutor(registry, {
    useDbConfig: false,
    recordExecutions: false,
  });

  const res = await executor.execute({
    toolName: 'searchProducts',
    rawArguments: { query: '' },
    authContext: { isAuthenticated: false },
  });

  assert.equal(res.ok, false);
  assert.match(res.error, /Invalid arguments/);
});

test('ToolExecutor blocks unauthenticated access to order-related tools', async () => {
  const mockService = { getMyOrders: async () => ({ data: { orders: [] } }) };
  const registry = new ToolRegistry(createDefaultTools(mockService));
  const executor = new ToolExecutor(registry, {
    useDbConfig: false,
    recordExecutions: false,
  });

  const res = await executor.execute({
    toolName: 'getMyOrders',
    rawArguments: {},
    authContext: { isAuthenticated: false, externalCustomerId: null },
  });

  assert.equal(res.ok, false);
  assert.equal(res.code, 'AUTH_REQUIRED');
});

test('EcommerceService.getMyOrderDetails enforces customer order ownership', async () => {
  const mockHttpClient = {
    async request() {
      return {
        data: {
          order: {
            id: 'ord_999',
            customerId: 'cust_other',
            status: 'shipped',
          },
        },
      };
    },
  };

  const client = new EcommerceClient({ httpClient: mockHttpClient });
  const service = new EcommerceService(client);

  await assert.rejects(
    () =>
      service.getMyOrderDetails(
        { orderId: 'ord_999' },
        { isAuthenticated: true, externalCustomerId: 'cust_123', customerToken: 'tok' }
      ),
    (err) => err.statusCode === 403 && err.code === 'ACCESS_DENIED'
  );
});

test('EcommerceService.trackShipment removes courier partner information', async () => {
  const client = new EcommerceClient({
    httpClient: {
      async request() {
        return {
          status: 200,
          data: {
            tracking: {
              orderId: 'ord_tracking',
              carrier: 'Xpressbees Surface',
              courierName: 'Xpressbees Surface',
              trackingNumber: 'TRK123',
              status: 'in_transit',
              events: [
                {
                  status: 'In transit',
                  carrier: 'Xpressbees Surface',
                  description: 'Shipment moved via Xpressbees Surface',
                },
              ],
            },
          },
        };
      },
    },
  });
  const service = new EcommerceService(client);
  const { data } = await service.trackShipment(
    { orderId: 'ord_tracking' },
    { externalCustomerId: 'cust_1', customerToken: 'token' }
  );

  assert.equal(Object.hasOwn(data, 'carrier'), false);
  assert.equal(Object.hasOwn(data, 'courierName'), false);
  assert.equal(Object.hasOwn(data.events[0], 'carrier'), false);
  assert.doesNotMatch(data.events[0].description, /Xpressbees/i);
  assert.equal(data.trackingNumber, 'TRK123');
});

test('ToolExecutor handles external ecommerce API failures gracefully', async () => {
  const failingClient = new EcommerceClient({
    httpClient: {
      async request() {
        const err = new Error('connect ECONNREFUSED');
        err.code = 'ECONNREFUSED';
        throw err;
      },
    },
  });
  const service = new EcommerceService(failingClient);
  const registry = new ToolRegistry(createDefaultTools(service));
  const executor = new ToolExecutor(registry, {
    useDbConfig: false,
    recordExecutions: false,
  });

  const res = await executor.execute({
    toolName: 'searchProducts',
    rawArguments: { query: 'laptop' },
    authContext: { isAuthenticated: false },
  });

  assert.equal(res.ok, false);
  assert.match(res.error, /unreachable|ECONNREFUSED/i);
});

test('ToolExecutor allows price-only searchProducts without keyword and filters via /products/all', async () => {
  let calledUrl = null;
  const mockClient = new EcommerceClient({
    httpClient: {
      async request(cfg) {
        calledUrl = cfg.url;
        return {
          status: 200,
          data: {
            products: [
              { _id: 'p1', name: 'Ring', minPrice: 144, inStock: true },
              { _id: 'p2', name: 'Necklace', minPrice: 499, inStock: true },
            ],
          },
        };
      },
    },
  });
  const service = new EcommerceService(mockClient);
  const registry = new ToolRegistry(createDefaultTools(service));
  const executor = new ToolExecutor(registry, {
    useDbConfig: false,
    recordExecutions: false,
  });

  const res = await executor.execute({
    toolName: 'searchProducts',
    rawArguments: { query: '', maxPrice: 199 },
    authContext: { isAuthenticated: false },
  });

  assert.equal(res.ok, true);
  assert.equal(calledUrl, '/products/all');
  assert.equal(res.data.products.length, 1);
  assert.equal(res.data.products[0].name, 'Ring');
});

test('EcommerceService.getMyOrders hydrates item previews omitted by list response', async () => {
  const calls = [];
  const mockHttpClient = {
    async request(cfg) {
      calls.push(cfg);
      if (cfg.url === '/orders/items') {
        return {
          status: 200,
          data: {
            success: true,
            orders: [
              {
                orderId: 'ord_preview',
                orderNumber: 'FAB-ECOMM-1',
                orderStatus: 'pending',
                totalAmount: 100,
              },
            ],
          },
        };
      }
      if (cfg.url === '/orders/items/ord_preview') {
        return {
          status: 200,
          data: {
            success: true,
            order: {
              orderId: 'ord_preview',
              items: [
                {
                  productId: {
                    _id: 'prod_1',
                    name: 'Sample Product',
                    slug: 'sample-product',
                    imageUrl: 'https://example.com/sample.webp',
                  },
                  quantity: 2,
                  price: 50,
                },
              ],
            },
          },
        };
      }
      throw new Error(`Unexpected URL: ${cfg.url}`);
    },
  };
  const client = new EcommerceClient({ httpClient: mockHttpClient });
  const service = new EcommerceService(client);
  const { data } = await service.getMyOrders(
    {},
    { customerToken: 'token', externalCustomerId: 'cust_1' }
  );

  assert.equal(calls.some((call) => call.url === '/orders/items/ord_preview'), true);
  assert.equal(data.orders.length, 1);
  assert.equal(data.orders[0].items.length, 1);
  assert.equal(data.orders[0].items[0].name, 'Sample Product');
  assert.equal(data.orders[0].items[0].image, 'https://example.com/sample.webp');
});

test('EcommerceClient differentiates AUTH_EXPIRED (401), ACCESS_DENIED (403), ORDER_NOT_FOUND (404), and ECOMMERCE_API_TIMEOUT', async () => {
  const makeStatusClient = (status) =>
    new EcommerceClient({
      httpClient: {
        async request() {
          const err = new Error(`HTTP ${status}`);
          err.response = { status, data: { message: `Status ${status}` } };
          throw err;
        },
      },
    });

  await assert.rejects(
    () => makeStatusClient(401).request({ url: '/orders/items' }),
    (e) => e.code === 'AUTH_EXPIRED' && e.statusCode === 401
  );
  await assert.rejects(
    () => makeStatusClient(403).request({ url: '/orders/items' }),
    (e) => e.code === 'ACCESS_DENIED' && e.statusCode === 403
  );
  await assert.rejects(
    () => makeStatusClient(404).request({ url: '/orders/items/ord_missing' }),
    (e) => e.code === 'ORDER_NOT_FOUND' && e.statusCode === 404
  );

  const timeoutClient = new EcommerceClient({
    httpClient: {
      async request() {
        const err = new Error('timeout of 15000ms exceeded');
        err.code = 'ECONNABORTED';
        throw err;
      },
    },
  });
  await assert.rejects(
    () => timeoutClient.request({ url: '/orders/items' }),
    (e) => e.code === 'ECOMMERCE_API_TIMEOUT' && e.statusCode === 504
  );
});

test('optionalCustomerAuth extracts userId from Bearer JWT and preserves transient cookie', () => {
  const token = jwt.sign({ userId: 'cust_777' }, 'any-secret');
  const req = {
    headers: {
      authorization: `Bearer ${token}`,
      cookie: 'refreshToken=secret_cookie',
    },
    body: {},
  };
  let nextErr = null;
  optionalCustomerAuth(req, {}, (err) => {
    nextErr = err || null;
  });

  assert.equal(nextErr, null);
  assert.equal(req.customerAuth.isAuthenticated, true);
  assert.equal(req.customerAuth.externalCustomerId, 'cust_777');
  assert.equal(req.customerAuth.customerToken, token);
  assert.equal(req.customerAuth.customerCookie, 'refreshToken=secret_cookie');
});

test('getMyProfile, getMyAddresses, and getDefaultAddress require authentication', async () => {
  const registry = new ToolRegistry(createDefaultTools({}));
  const executor = new ToolExecutor(registry, { useDbConfig: false, recordExecutions: false });

  for (const toolName of ['getMyProfile', 'getMyAddresses', 'getDefaultAddress']) {
    const res = await executor.execute({
      toolName,
      rawArguments: {},
      authContext: { isAuthenticated: false, externalCustomerId: null },
    });
    assert.equal(res.ok, false);
    assert.equal(res.code, 'AUTH_REQUIRED');
  }
});

test('getMyProfile and getMyAddresses normalize responses and enforce ownership', async () => {
  const mockClient = new EcommerceClient({
    httpClient: {
      async request(cfg) {
        if (cfg.url === '/auth/me') {
          return {
            status: 200,
            data: {
              user: {
                _id: 'cust_123',
                name: 'Aarav Sharma',
                email: 'aarav@example.com',
                phone: '9876543210',
              },
            },
          };
        }
        if (cfg.url === '/addresses') {
          return {
            status: 200,
            data: {
              defaultAddress: {
                _id: 'addr_1',
                userId: 'cust_123',
                fullName: 'Aarav Sharma',
                phone: '9876543210',
                addressLine1: '12 MG Road',
                city: 'Bengaluru',
                state: 'Karnataka',
                postalCode: '560001',
                addressType: 'home',
                isDefault: true,
              },
              addresses: [
                {
                  _id: 'addr_2',
                  userId: 'cust_other',
                  fullName: 'Other User',
                  addressLine1: '99 Secret St',
                  city: 'Mumbai',
                  state: 'MH',
                  postalCode: '400001',
                },
              ],
            },
          };
        }
        return { status: 404, data: {} };
      },
    },
  });

  const service = new EcommerceService(mockClient);
  const auth = { isAuthenticated: true, externalCustomerId: 'cust_123', customerToken: 'tok' };

  const prof = await service.getMyProfile(auth);
  assert.equal(prof.data.name, 'Aarav Sharma');
  assert.equal(prof.data.phone, '9876543210');

  const addrs = await service.getMyAddresses(auth);
  assert.equal(addrs.data.count, 1);
  assert.equal(addrs.data.addresses[0].city, 'Bengaluru');
  assert.equal(addrs.data.addresses[0].pincode, '560001');

  const def = await service.getDefaultAddress(auth);
  assert.equal(def.data.defaultAddress.id, 'addr_1');
  assert.equal(def.data.defaultAddress.label, 'home');
});

test('searchProducts routes sale/discounted queries to /products/all?tags=on-sale and combines filters', async () => {
  const calls = [];
  const mockClient = new EcommerceClient({
    httpClient: {
      async request(cfg) {
        calls.push(cfg);
        if (cfg.url === '/categories/categories') {
          return {
            status: 200,
            data: {
              categories: [
                { _id: 'cat_jwl', name: 'Jewellery', slug: 'jewellery', status: 'active' },
              ],
            },
          };
        }
        return {
          status: 200,
          data: {
            products: [
              {
                _id: 's1',
                name: 'Anklet Set',
                minPrice: 144,
                maxDiscountPercentage: 28,
                category: { name: 'Jewellery' },
                inStock: true,
              },
              {
                _id: 's2',
                name: 'Heavy Necklace',
                minPrice: 800,
                maxDiscountPercentage: 51,
                category: { name: 'Necklace Sets' },
                inStock: false,
              },
            ],
          },
        };
      },
    },
  });

  const service = new EcommerceService(mockClient);
  const res = await service.searchProducts({ query: 'sale' });
  assert.equal(calls[0].url, '/products/all');
  assert.equal(calls[0].params.tags, 'on-sale');
  assert.equal(res.data.products.length, 2);

  const filtered = await service.searchProducts({
    onSale: true,
    category: 'jewellery',
    maxPrice: 500,
  });
  assert.equal(filtered.data.products.length, 1);
  assert.equal(filtered.data.products[0].id, 's1');
});

test('checkDeliveryAvailability validates 6-digit string pincode and handles serviceable/non-serviceable/invalid responses', async () => {
  const calls = [];
  const mockClient = new EcommerceClient({
    httpClient: {
      async request(cfg) {
        calls.push(cfg);
        if (cfg.url === '/delivery/delivery-charges/110045') {
          return {
            status: 200,
            data: {
              success: true,
              isServiceable: true,
              deliveryCharges: 89.72,
              estimatedDays: '5',
              courierName: 'Xpressbees Surface',
            },
          };
        }
        if (cfg.url === '/delivery/delivery-charges/999999') {
          return {
            status: 200,
            data: {
              success: true,
              isServiceable: false,
              deliveryCharges: 0,
              estimatedDays: null,
              courierName: null,
            },
          };
        }
        return { status: 200, data: { unexpected: true } };
      },
    },
  });

  const service = new EcommerceService(mockClient);
  const registry = new ToolRegistry(createDefaultTools(service));
  const executor = new ToolExecutor(registry, { useDbConfig: false, recordExecutions: false });

  // Invalid pincode "123"
  const invalidRes = await executor.execute({
    toolName: 'checkDeliveryAvailability',
    rawArguments: { pincode: '123' },
  });
  assert.equal(invalidRes.ok, false);
  assert.match(invalidRes.error, /6-digit/i);

  // Numeric tool arguments are normalized to strings for 6-digit pincodes
  const numRes = await executor.execute({
    toolName: 'checkDeliveryAvailability',
    rawArguments: { pincode: 110045 },
  });
  assert.equal(numRes.ok, true);
  assert.equal(numRes.data.pincode, '110045');

  // Serviceable pincode + auth forwarding
  const okRes = await executor.execute({
    toolName: 'checkDeliveryAvailability',
    rawArguments: { pincode: '110045' },
    authContext: { customerToken: 'cust_tok', customerCookie: 'sid=1' },
  });
  assert.equal(okRes.ok, true);
  assert.equal(okRes.data.isServiceable, true);
  assert.equal(okRes.data.estimatedDays, '5');
  assert.equal(Object.hasOwn(okRes.data, 'deliveryCharges'), false);
  const authenticatedCall = calls.find((call) => call.headers?.Authorization);
  assert.equal(authenticatedCall?.headers.Authorization, 'Bearer cust_tok');
  assert.equal(authenticatedCall?.headers.Cookie, 'sid=1');

  // Non-serviceable pincode
  const nonServ = await executor.execute({
    toolName: 'checkDeliveryAvailability',
    rawArguments: { pincode: '999999' },
  });
  assert.equal(nonServ.ok, true);
  assert.equal(nonServ.data.isServiceable, false);

  // Malformed response format
  const badFmt = await executor.execute({
    toolName: 'checkDeliveryAvailability',
    rawArguments: { pincode: '110001' },
  });
  assert.equal(badFmt.ok, false);
  assert.match(badFmt.error, /invalid delivery serviceability/i);
});

test('calculateDeliveryCharges requires consent and complete dimensions', async () => {
  const calls = [];
  const client = new EcommerceClient({
    httpClient: {
      async request(cfg) {
        calls.push(cfg);
        return {
          status: 200,
          data: {
            success: true,
            isServiceable: true,
            deliveryCharges: 57.62,
            estimatedDays: '4',
            currency: 'INR',
          },
        };
      },
    },
  });
  const service = new EcommerceService(client);
  const registry = new ToolRegistry(createDefaultTools(service));
  const executor = new ToolExecutor(registry, { useDbConfig: false, recordExecutions: false });

  const missingConsent = await executor.execute({
    toolName: 'calculateDeliveryCharges',
    rawArguments: {
      pincode: '110008',
      consent: false,
      weight: 500,
      weightUnit: 'g',
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
    },
  });
  assert.equal(missingConsent.ok, false);

  const result = await executor.execute({
    toolName: 'calculateDeliveryCharges',
    rawArguments: {
      pincode: '110008',
      consent: true,
      weight: 500,
      weightUnit: 'g',
      lengthCm: 20,
      widthCm: 15,
      heightCm: 10,
    },
  });
  assert.equal(result.ok, true);
  assert.equal(result.data.package.weightKg, 0.5);
  assert.equal(calls[0].params.weight, 0.5);
  assert.equal(calls[0].params.length, 20);
  assert.equal(calls[0].params.width, 15);
  assert.equal(calls[0].params.height, 10);
  assert.equal(result.data.deliveryCharges, 57.62);
});
