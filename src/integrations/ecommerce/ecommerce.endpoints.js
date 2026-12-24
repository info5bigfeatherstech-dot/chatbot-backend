/**
 * Centralized Ecommerce Backend API Endpoint Contract Configuration.
 *
 * Mapped to the running ecommerce backend (http://127.0.0.1:8081/api)
 * matching the storefront route catalog.
 */
export const ECOMMERCE_ENDPOINTS = Object.freeze({
  SEARCH_PRODUCTS: "/products/search",
  LIST_PRODUCTS: "/products/all",
  LIST_PRODUCTS_BY_CATEGORY: (slug) =>
    `/products/category/${encodeURIComponent(slug)}`,
  LIST_CATEGORIES: "/categories/categories",
  GET_CATEGORY_BY_ID: (categoryId) =>
    `/categories/categories/${encodeURIComponent(categoryId)}`,
  GET_PRODUCT_DETAILS: (productId) =>
    `/products/detailed/${encodeURIComponent(productId)}`,
  CHECK_PRODUCT_STOCK: (productId) =>
    `/products/detailed/${encodeURIComponent(productId)}`,
  GET_MY_ORDERS: "/orders/items",
  GET_MY_ORDER_DETAILS: (orderId) =>
    `/orders/items/${encodeURIComponent(orderId)}`,
  TRACK_SHIPMENT: (orderId) =>
    `/orders/items/${encodeURIComponent(orderId)}/track`,
  GET_AVAILABLE_COUPONS: "/coupons/available",
  GET_MY_PROFILE: "/auth/me",
  GET_MY_ADDRESSES: "/addresses",
  UPDATE_MY_ADDRESS: (addressId) =>
    `/addresses/${encodeURIComponent(String(addressId))}`,
  GET_MY_CART: "/cart",
  GET_MY_WISHLIST: "/wishlist",
  GET_MY_REFERRAL: "/referral/me",
  GET_REFERRAL_SETTINGS: "/referral/settings",
  CHECKOUT_QUOTE: "/checkout/quote",
  CHECK_DELIVERY_AVAILABILITY: (pincode) =>
    `/delivery/delivery-charges/${encodeURIComponent(pincode)}`,
  CALCULATE_DELIVERY_CHARGES: (pincode) =>
    `/delivery/delivery-charges/${encodeURIComponent(pincode)}`,
});

export default ECOMMERCE_ENDPOINTS;
