export const ADMIN_ROLES = Object.freeze({
  SUPER_ADMIN: 'super_admin',
  ADMIN: 'admin',
  ANALYST: 'analyst',
});

export const CONVERSATION_STATUS = Object.freeze({
  ACTIVE: 'active',
  CLOSED: 'closed',
  ARCHIVED: 'archived',
  FLAGGED: 'flagged',
});

export const MESSAGE_ROLES = Object.freeze({
  SYSTEM: 'system',
  USER: 'user',
  ASSISTANT: 'assistant',
  TOOL: 'tool',
});

export const SSE_EVENTS = Object.freeze({
  MESSAGE_START: 'message_start',
  CONTENT: 'content',
  TOOL_STATUS: 'tool_status',
  PRODUCTS: 'products',
  MESSAGE_END: 'message_end',
  ERROR: 'error',
});

export const TOOL_NAMES = Object.freeze({
  SEARCH_PRODUCTS: 'searchProducts',
  GET_CATEGORIES: 'getCategories',
  GET_PRODUCT_DETAILS: 'getProductDetails',
  CHECK_PRODUCT_STOCK: 'checkProductStock',
  GET_MY_ORDERS: 'getMyOrders',
  GET_MY_ORDER_DETAILS: 'getMyOrderDetails',
  TRACK_SHIPMENT: 'trackShipment',
  GET_AVAILABLE_COUPONS: 'getAvailableCoupons',
  GET_MY_PROFILE: 'getMyProfile',
  GET_MY_ADDRESSES: 'getMyAddresses',
  GET_DEFAULT_ADDRESS: 'getDefaultAddress',
  UPDATE_MY_ADDRESS: 'updateMyAddress',
  GET_MY_CART: 'getMyCart',
  GET_MY_WISHLIST: 'getMyWishlist',
  GET_MY_REFERRAL: 'getMyReferral',
  CHECK_DELIVERY_AVAILABILITY: 'checkDeliveryAvailability',
  CALCULATE_DELIVERY_CHARGES: 'calculateDeliveryCharges',
  GET_CART_SHIPPING_QUOTE: 'getCartShippingQuote',
  GET_STORE_POLICY: 'getStorePolicy',
});

export const CACHE_PREFIX = Object.freeze({
  PRODUCT_SEARCH: 'chatbot:product:search:v5:',
  PRODUCT_DETAILS: 'chatbot:product:details:',
  CATEGORIES: 'chatbot:categories:v1:',
  SYSTEM_PROMPT: 'chatbot:system-prompt:',
  CONVERSATION_CONTEXT: 'chatbot:conv:ctx:',
  RATE_LIMIT: 'chatbot:ratelimit:',
});

export const SUPPORTED_LANGUAGES = Object.freeze({
  EN: 'en',
  HI_EN: 'hi-en',
});
