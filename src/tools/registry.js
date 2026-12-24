import { TOOL_NAMES } from '../constants/index.js';
import { ecommerceService } from '../integrations/ecommerce/ecommerce.service.js';
import {
  searchProductsSchema,
  getProductDetailsSchema,
  checkProductStockSchema,
  getMyOrdersSchema,
  getMyOrderDetailsSchema,
  trackShipmentSchema,
  getAvailableCouponsSchema,
  getMyProfileSchema,
  getMyAddressesSchema,
  getCartShippingQuoteSchema,
  updateMyAddressSchema,
  getDefaultAddressSchema,
  getCategoriesSchema,
  getStorePolicySchema,
  checkDeliveryAvailabilitySchema,
  calculateDeliveryChargesSchema,
  TOOL_JSON_SCHEMAS,
} from './schemas/ecommerce.schemas.js';

export function createDefaultTools(service = ecommerceService) {
  return [
    {
      name: TOOL_NAMES.GET_STORE_POLICY,
      description:
        'Retrieve current policy, rules, or customer-support content published on the ecommerce website. Use for return, refund, cancellation, exchange, shipping/delivery, privacy, terms, contact, referral-policy/referral rules, or FAQ questions. Does not require login.',
      requiresAuth: false,
      schema: getStorePolicySchema,
      parameters: TOOL_JSON_SCHEMAS.getStorePolicy,
      execute: (args, _authContext, options) => service.getStorePolicy(args, options),
    },
    {
      name: TOOL_NAMES.GET_CATEGORIES,
      description:
        'Retrieve the live list of active ecommerce categories (ID, name, slug, parent, level) directly from the store catalog.',
      requiresAuth: false,
      schema: getCategoriesSchema,
      parameters: TOOL_JSON_SCHEMAS.getCategories,
      execute: (_args, _authContext, options) => service.getCategories(options),
    },
    {
      name: TOOL_NAMES.SEARCH_PRODUCTS,
      description:
        'Search ecommerce catalog products by keyword, category, sale/discount status (use onSale: true for sale or discounted products), or price range (maxPrice/minPrice). Always call this when the user asks to see, find, or suggest products in English or Hinglish.',
      requiresAuth: false,
      schema: searchProductsSchema,
      parameters: TOOL_JSON_SCHEMAS.searchProducts,
      execute: (args, _authContext, options) => service.searchProducts(args, options),
    },
    {
      name: TOOL_NAMES.GET_PRODUCT_DETAILS,
      description: 'Get detailed information about a specific product by its productId.',
      requiresAuth: false,
      schema: getProductDetailsSchema,
      parameters: TOOL_JSON_SCHEMAS.getProductDetails,
      execute: (args, _authContext, options) => service.getProductDetails(args, options),
    },
    {
      name: TOOL_NAMES.CHECK_PRODUCT_STOCK,
      description: 'Check current inventory availability and stock quantity for a product.',
      requiresAuth: false,
      schema: checkProductStockSchema,
      parameters: TOOL_JSON_SCHEMAS.checkProductStock,
      execute: (args, _authContext, options) => service.checkProductStock(args, options),
    },
    {
      name: TOOL_NAMES.GET_MY_ORDERS,
      description: 'Retrieve recent orders belonging to the authenticated customer.',
      requiresAuth: true,
      schema: getMyOrdersSchema,
      parameters: TOOL_JSON_SCHEMAS.getMyOrders,
      execute: (args, authContext, options) => service.getMyOrders(args, authContext, options),
    },
    {
      name: TOOL_NAMES.GET_MY_ORDER_DETAILS,
      description: 'Retrieve detailed line items and status for a specific order belonging to the authenticated customer.',
      requiresAuth: true,
      schema: getMyOrderDetailsSchema,
      parameters: TOOL_JSON_SCHEMAS.getMyOrderDetails,
      execute: (args, authContext, options) => service.getMyOrderDetails(args, authContext, options),
    },
    {
      name: TOOL_NAMES.TRACK_SHIPMENT,
      description: 'Track shipment tracking number, delivery status, estimated delivery, and events for an authenticated customer order. Never expose or mention the courier/carrier partner name.',
      requiresAuth: true,
      schema: trackShipmentSchema,
      parameters: TOOL_JSON_SCHEMAS.trackShipment,
      execute: (args, authContext, options) => service.trackShipment(args, authContext, options),
    },
    {
      name: TOOL_NAMES.GET_AVAILABLE_COUPONS,
      description: 'List currently available promotional coupons and discount codes.',
      requiresAuth: false,
      schema: getAvailableCouponsSchema,
      parameters: TOOL_JSON_SCHEMAS.getAvailableCoupons,
      execute: (args, authContext, options) =>
        service.getAvailableCoupons(args, authContext, options),
    },
    {
      name: TOOL_NAMES.GET_MY_PROFILE,
      description:
        'Retrieve the authenticated customer profile (name, email, phone). Use when asked about profile name, email, or phone number.',
      requiresAuth: true,
      schema: getMyProfileSchema,
      parameters: TOOL_JSON_SCHEMAS.getMyProfile,
      execute: (_args, authContext, options) => service.getMyProfile(authContext, options),
    },
    {
      name: TOOL_NAMES.GET_MY_ADDRESSES,
      description:
        'Retrieve all saved shipping/delivery addresses belonging to the authenticated customer. Use when asked "Tell me my address" or "Show my saved addresses".',
      requiresAuth: true,
      schema: getMyAddressesSchema,
      parameters: TOOL_JSON_SCHEMAS.getMyAddresses,
      execute: (_args, authContext, options) => service.getMyAddresses(authContext, options),
    },
    {
      name: TOOL_NAMES.GET_MY_CART,
      description:
        'Retrieve the authenticated customer shopping cart items, quantities, and totals.',
      requiresAuth: true,
      schema: getMyProfileSchema,
      parameters: TOOL_JSON_SCHEMAS.getMyProfile,
      execute: (_args, authContext, options) => service.getMyCart(authContext, options),
    },
    {
      name: TOOL_NAMES.GET_CART_SHIPPING_QUOTE,
      description:
        'Calculate exact shipping/delivery charges for the authenticated customer entire cart using POST /checkout/quote. Automatically uses the customer saved default address without asking for weight or dimensions.',
      requiresAuth: true,
      schema: getCartShippingQuoteSchema,
      parameters: TOOL_JSON_SCHEMAS.getCartShippingQuote,
      execute: (args, authContext, options) => service.getCartShippingQuote(args, authContext, options),
    },
    {
      name: TOOL_NAMES.GET_MY_WISHLIST,
      description:
        'Retrieve the authenticated customer saved wishlist items.',
      requiresAuth: true,
      schema: getMyProfileSchema,
      parameters: TOOL_JSON_SCHEMAS.getMyProfile,
      execute: (_args, authContext, options) => service.getMyWishlist(authContext, options),
    },
    {
      name: TOOL_NAMES.GET_MY_REFERRAL,
      description:
        'Retrieve the authenticated customer referral code, referral rewards, and referral status.',
      requiresAuth: true,
      schema: getMyProfileSchema,
      parameters: TOOL_JSON_SCHEMAS.getMyProfile,
      execute: (_args, authContext, options) => service.getMyReferral(authContext, options),
    },
    {
      name: TOOL_NAMES.GET_DEFAULT_ADDRESS,
      description:
        'Retrieve the authenticated customer default saved delivery address (including pincode). Use when asked for the default address OR when the customer asks for delivery estimate/availability/charges without providing a pincode.',
      requiresAuth: true,
      schema: getDefaultAddressSchema,
      parameters: TOOL_JSON_SCHEMAS.getDefaultAddress,
      execute: (_args, authContext, options) => service.getDefaultAddress(authContext, options),
    },
    {
      name: TOOL_NAMES.CHECK_DELIVERY_AVAILABILITY,
      description:
        'Checks whether delivery is available at a given six-digit Indian pincode. Use this only for serviceability; do not present returned charges as exact package charges.',
      requiresAuth: false,
      schema: checkDeliveryAvailabilitySchema,
      parameters: TOOL_JSON_SCHEMAS.checkDeliveryAvailability,
      execute: (args, authContext, options) =>
        service.checkDeliveryAvailability(args, authContext, options),
    },
    {
      name: TOOL_NAMES.CALCULATE_DELIVERY_CHARGES,
      description:
        'Calculates package delivery charges only after customer consent and only when pincode, weight unit/value, and centimetre dimensions are complete.',
      requiresAuth: false,
      schema: calculateDeliveryChargesSchema,
      parameters: TOOL_JSON_SCHEMAS.calculateDeliveryCharges,
      execute: (args, authContext, options) =>
        service.calculateDeliveryCharges(args, authContext, options),
    },
  ];
}

export class ToolRegistry {
  constructor(tools = createDefaultTools()) {
    this.tools = new Map();
    for (const tool of tools) {
      this.register(tool);
    }
  }

  register(tool) {
    if (!tool?.name) throw new Error('Tool must have a unique name');
    this.tools.set(tool.name, tool);
  }

  get(name) {
    return this.tools.get(name) || null;
  }

  has(name) {
    return this.tools.has(name);
  }

  list() {
    return Array.from(this.tools.values());
  }

  toProviderTools(enabledSet = null) {
    return this.list()
      .filter((tool) => !enabledSet || enabledSet.has(tool.name))
      .map((tool) => ({
        name: tool.name,
        description: tool.description,
        parameters: tool.parameters,
      }));
  }
}

export const toolRegistry = new ToolRegistry();
export default toolRegistry;
