import { z } from 'zod';

export const searchProductsSchema = z
  .object({
    query: z.string().trim().max(200).optional().default(''),
    category: z.string().trim().max(100).optional(),
    tags: z.string().trim().max(100).optional(),
    onSale: z.boolean().optional(),
    minPrice: z.coerce.number().min(0).optional(),
    maxPrice: z.coerce.number().min(0).optional(),
    minDiscount: z.coerce.number().min(0).max(100).optional(),
    sort: z.enum(['price-asc', 'price-desc', 'discount-desc', 'bestsellers']).optional(),
    page: z.coerce.number().int().min(1).max(50).default(1),
    limit: z.coerce.number().int().min(1).max(50).default(20),
  })
  .refine(
    (data) =>
      Boolean(data.query) ||
      Boolean(data.category) ||
      Boolean(data.tags) ||
      Boolean(data.onSale) ||
      Boolean(data.sort) ||
      typeof data.minPrice === 'number' ||
      typeof data.maxPrice === 'number' ||
      typeof data.minDiscount === 'number',
    {
      message: 'Provide a search query, category, sale/tag filter, or price filter',
      path: ['query'],
    }
  );

export const getProductDetailsSchema = z.object({
  productId: z.string().trim().min(1, 'productId is required').max(100),
});

export const checkProductStockSchema = z.object({
  productId: z.string().trim().min(1, 'productId is required').max(100),
});

export const getMyOrdersSchema = z.object({
  page: z.coerce.number().int().min(1).max(50).default(1),
  limit: z.coerce.number().int().min(1).max(20).default(10),
  status: z.string().trim().max(50).optional(),
});

export const getMyOrderDetailsSchema = z.object({
  orderId: z.string().trim().min(1, 'orderId is required').max(100),
});

export const trackShipmentSchema = z.object({
  orderId: z.string().trim().min(1, 'orderId is required').max(100),
});

export const getAvailableCouponsSchema = z.object({
  category: z.string().trim().max(100).nullish(),
});

export const getMyProfileSchema = z.object({});

export const getMyAddressesSchema = z.object({});

export const getDefaultAddressSchema = z.object({});

export const getCategoriesSchema = z.object({});

export const getStorePolicySchema = z
  .object({
    policyType: z
      .enum([
        'return',
        'refund',
        'exchange',
        'cancellation',
        'shipping',
        'privacy',
        'terms',
        'contact',
        'faq',
      ])
      .optional(),
    query: z.string().trim().max(300).optional(),
  })
  .refine((data) => Boolean(data.policyType) || Boolean(data.query), {
    message: 'Provide policyType or a policy-related query',
  });

export const checkDeliveryAvailabilitySchema = z.object({
  pincode: z.preprocess(
    (value) => (typeof value === 'number' ? String(value) : value),
    z
      .string({ required_error: 'pincode is required' })
      .trim()
      .regex(/^\d{6}$/, 'Pincode must be a 6-digit Indian pincode'),
  ),
});

export const calculateDeliveryChargesSchema = z.object({
  pincode: z.preprocess(
    (value) => (typeof value === 'number' ? String(value) : value),
    z
      .string({ required_error: 'pincode is required' })
      .trim()
      .regex(/^\d{6}$/, 'Pincode must be a 6-digit Indian pincode'),
  ),
  consent: z.literal(true, { required_error: 'Customer consent is required' }),
  weight: z.coerce.number().positive('Weight must be greater than zero'),
  weightUnit: z.enum(['g', 'kg']),
  lengthCm: z.coerce.number().positive('Length must be greater than zero'),
  widthCm: z.coerce.number().positive('Width must be greater than zero'),
  heightCm: z.coerce.number().positive('Height must be greater than zero'),
  quantity: z.coerce.number().int().positive().optional().default(1),
});

export const TOOL_JSON_SCHEMAS = {
  calculateDeliveryCharges: {
    type: 'object',
    properties: {
      pincode: { type: 'string', description: 'Six-digit Indian destination pincode.' },
      consent: { type: 'boolean', description: 'Must be true only after the customer agrees to calculate exact charges.' },
      weight: { type: 'number', description: 'Positive product/package weight.' },
      weightUnit: { type: 'string', enum: ['g', 'kg'], description: 'Weight unit explicitly provided or known.' },
      lengthCm: { type: 'number', description: 'Length in centimetres.' },
      widthCm: { type: 'number', description: 'Width in centimetres.' },
      heightCm: { type: 'number', description: 'Height in centimetres.' },
      quantity: { type: 'integer', description: 'Optional package quantity (default 1).' },
    },
    required: ['pincode', 'consent', 'weight', 'weightUnit', 'lengthCm', 'widthCm', 'heightCm'],
  },
  getStorePolicy: {
    type: 'object',
    properties: {
      policyType: {
        type: 'string',
        enum: ['return', 'refund', 'exchange', 'cancellation', 'shipping', 'privacy', 'terms', 'contact', 'faq'],
        description: 'Optional store policy area.',
      },
      query: { type: 'string', description: 'Optional customer policy question or relevant policy query.' },
    },
    required: [],
  },
  getCategories: {
    type: 'object',
    properties: {},
    required: [],
  },
  searchProducts: {
    type: 'object',
    properties: {
      query: {
        type: 'string',
        description:
          'Optional product keyword. Leave empty when searching generally for sale/discounted products or price ranges.',
      },
      category: {
        type: 'string',
        description:
          'Optional category name, slug, or ID (resolved dynamically from the live ecommerce categories catalog).',
      },
      onSale: {
        type: 'boolean',
        description:
          'Set true when the customer asks for sale products, discounted items, offers, or deals.',
      },
      tags: { type: 'string', description: 'Optional tag filter such as "on-sale" or "festive-offer"' },
      minPrice: { type: 'number', description: 'Optional minimum price' },
      maxPrice: { type: 'number', description: 'Optional maximum price' },
      minDiscount: { type: 'number', description: 'Optional minimum discount percentage (0-100)' },
      sort: {
        type: 'string',
        enum: ['price-asc', 'price-desc', 'discount-desc', 'bestsellers'],
        description: 'Optional sort/discovery mode: price-asc for cheapest, price-desc for highest price, discount-desc for biggest discounts, bestsellers for popular/best-selling products.',
      },
      page: { type: 'integer', description: 'Page number (default 1)' },
      limit: { type: 'integer', description: 'Items per page (default 20)' },
    },
    required: [],
  },
  getProductDetails: {
    type: 'object',
    properties: {
      productId: { type: 'string', description: 'The unique product ID' },
    },
    required: ['productId'],
  },
  checkProductStock: {
    type: 'object',
    properties: {
      productId: { type: 'string', description: 'The unique product ID' },
    },
    required: ['productId'],
  },
  getMyOrders: {
    type: 'object',
    properties: {
      page: { type: 'integer', description: 'Page number (default 1)' },
      limit: { type: 'integer', description: 'Orders per page (max 20)' },
      status: { type: 'string', description: 'Optional order status filter' },
    },
    required: [],
  },
  getMyOrderDetails: {
    type: 'object',
    properties: {
      orderId: { type: 'string', description: 'The unique order ID' },
    },
    required: ['orderId'],
  },
  trackShipment: {
    type: 'object',
    properties: {
      orderId: { type: 'string', description: 'The unique order ID to track' },
    },
    required: ['orderId'],
  },
  getAvailableCoupons: {
    type: 'object',
    properties: {
      category: { type: ['string', 'null'], description: 'Optional category for coupon filtering' },
    },
    required: [],
  },
  getMyProfile: {
    type: 'object',
    properties: {},
    required: [],
  },
  getMyAddresses: {
    type: 'object',
    properties: {},
    required: [],
  },
  getDefaultAddress: {
    type: 'object',
    properties: {},
    required: [],
  },
  checkDeliveryAvailability: {
    type: 'object',
    properties: {
      pincode: {
        type: 'string',
        description:
          'Six-digit Indian delivery pincode (e.g. "110045"). Must be a 6-digit string.',
      },
    },
    required: ['pincode'],
  },
  getCartShippingQuote: {
    type: 'object',
    properties: {
      addressId: { type: 'string', description: 'Optional saved address ID. If omitted, uses default saved address.' },
      pincode: { type: 'string', description: 'Optional 6-digit destination pincode.' },
      paymentMethodHint: {
        type: 'string',
        enum: ['ONLINE', 'COD', 'PARTIAL'],
        description: 'Optional payment method hint (ONLINE, COD, or PARTIAL). If omitted, quotes both ONLINE and COD/PARTIAL.',
      },
    },
    required: [],
  },
  updateMyAddress: {
    type: 'object',
    properties: {
      addressId: { type: 'string', description: 'ID of the saved address to update.' },
      houseNumber: { type: 'string', description: 'Updated house/flat number.' },
      addressLine1: { type: 'string', description: 'Updated street / address line 1.' },
      addressLine2: { type: 'string', description: 'Updated address line 2.' },
      area: { type: 'string', description: 'Updated area / locality.' },
      landmark: { type: 'string', description: 'Updated landmark.' },
      city: { type: 'string', description: 'Updated city.' },
      state: { type: 'string', description: 'Updated state.' },
      pincode: { type: 'string', description: 'Updated 6-digit Indian pincode.' },
      label: { type: 'string', description: 'Address label (e.g. Home, Work).' },
      confirmed: {
        type: 'boolean',
        description: 'Must be true only after the customer explicitly confirms the summary of changes.',
      },
    },
    required: ['addressId', 'confirmed'],
  },
};

export const getCartShippingQuoteSchema = z.object({
  addressId: z.string().trim().optional(),
  pincode: z.string().trim().regex(/^\d{6}$/, 'Pincode must be a 6-digit number').optional(),
  paymentMethodHint: z.enum(['ONLINE', 'COD', 'PARTIAL']).optional(),
});

export const updateMyAddressSchema = z.object({
  addressId: z.string().trim().min(1, 'Address ID is required'),
  houseNumber: z.string().trim().optional(),
  addressLine1: z.string().trim().optional(),
  addressLine2: z.string().trim().optional(),
  area: z.string().trim().optional(),
  landmark: z.string().trim().optional(),
  city: z.string().trim().optional(),
  state: z.string().trim().optional(),
  pincode: z.string().trim().regex(/^\d{6}$/, 'Pincode must be a 6-digit number').optional(),
  label: z.string().trim().optional(),
  confirmed: z.literal(true, {
    errorMap: () => ({ message: 'Customer confirmation is required before updating an address.' }),
  }),
});
