import crypto from "node:crypto";
import { ecommerceClient } from "./ecommerce.client.js";
import { ECOMMERCE_ENDPOINTS } from "./ecommerce.endpoints.js";
import { getCache, setCache } from "../../config/redis.js";
import { env } from "../../config/env.js";
import { CACHE_PREFIX } from "../../constants/index.js";
import { ExternalServiceError, ForbiddenError, ValidationError } from "../../utils/errors.js";
import { logger } from "../../utils/logger.js";
import { policyService } from "./policy.service.js";
import { lookupPostalPincode } from "../../services/pincode.service.js";

function extractVariantStock(raw = {}) {
  if (typeof raw.stock === "number" || typeof raw.quantity === "number") {
    return Number(raw.stock ?? raw.quantity);
  }
  if (Array.isArray(raw.variants) && raw.variants.length > 0) {
    return raw.variants.reduce(
      (sum, v) => sum + Number(v?.inventory?.quantity ?? v?.availability?.quantity ?? 0),
      0,
    );
  }
  return null;
}

function extractFirstImage(raw = {}) {
  if (raw.imageUrl) return raw.imageUrl;
  if (raw.image) return typeof raw.image === "string" ? raw.image : raw.image?.url || null;
  if (Array.isArray(raw.images) && raw.images.length > 0) {
    const first = raw.images[0];
    return typeof first === "string" ? first : first?.url || null;
  }
  if (Array.isArray(raw.variants)) {
    for (const v of raw.variants) {
      if (Array.isArray(v?.images) && v.images.length > 0) {
        const img = v.images[0];
        const url = typeof img === "string" ? img : img?.url || null;
        if (url) return url;
      }
    }
  }
  return null;
}

function normalizeProduct(raw = {}) {
  const variants = Array.isArray(raw.variants) ? raw.variants : [];
  const activeVariants = variants.filter((v) => v?.isActive !== false);
  const effectiveVariants = activeVariants.length > 0 ? activeVariants : variants;
  const firstVariant = effectiveVariants[0] || null;
  const stockQuantity = extractVariantStock(raw);
  const variantPrices = effectiveVariants
    .map((v) => v?.finalPrice ?? v?.price?.current ?? v?.price?.sale ?? v?.price?.base ?? null)
    .filter((p) => typeof p === "number" && Number.isFinite(p));
  const price =
    raw.minPrice ??
    (variantPrices.length > 0 ? Math.min(...variantPrices) : null) ??
    firstVariant?.finalPrice ??
    firstVariant?.price?.current ??
    raw.price ??
    null;
  const minPrice =
    variantPrices.length > 0
      ? Math.min(...variantPrices)
      : typeof raw.minPrice === "number"
        ? raw.minPrice
        : price;
  const maxPrice =
    variantPrices.length > 0
      ? Math.max(...variantPrices)
      : typeof raw.maxPrice === "number"
        ? raw.maxPrice
        : price;
  const rawOriginal =
    firstVariant?.price?.base ??
    raw.originalPrice ??
    (typeof raw.maxPrice === "number" && typeof price === "number" && raw.maxPrice > price
      ? raw.maxPrice
      : null);
  const originalPrice =
    typeof rawOriginal === "number" && typeof price === "number" && rawOriginal > price
      ? rawOriginal
      : null;
  const rawDiscount =
    firstVariant?.discountPercentage ??
    firstVariant?.price?.discountPercentage ??
    raw.maxDiscountPercentage ??
    null;
  const discountPercentage =
    typeof rawDiscount === "number" && rawDiscount > 0 ? Math.round(rawDiscount) : null;
  const image = extractFirstImage(raw);
  const slug = raw.slug || null;
  const productUrl = slug ? `/product/${encodeURIComponent(slug)}` : raw.url || null;

  return {
    id: String(raw.id || raw._id || ""),
    name: raw.name || raw.title || "",
    description: raw.description || "",
    price,
    minPrice,
    maxPrice,
    originalPrice,
    discountPercentage,
    currency: raw.currency || "INR",
    category: raw.category?.name || raw.category || null,
    inStock:
      typeof raw.inStock === "boolean"
        ? raw.inStock
        : Number(stockQuantity ?? 0) > 0,
    stockQuantity,
    sku: raw.sku || firstVariant?.sku || null,
    image,
    imageUrl: image,
    slug,
    productUrl,
    url: productUrl,
    shipping: raw.shipping
      ? {
          weight: raw.shipping.weight ?? null,
          dimensions: raw.shipping.dimensions || null,
        }
      : null,
  };
}

function resolveOrderItemImage(item = {}) {
  const product = item.productId && typeof item.productId === "object" ? item.productId : null;
  const variantId = String(item.variantId || "");
  const matchedVariant = Array.isArray(product?.variants)
    ? product.variants.find((variant) =>
        String(variant?._id || variant?.id || "") === variantId,
      )
    : null;
  const candidates = [
    item.image,
    item.imageUrl,
    item.productImage,
    item.thumbnail,
    item.thumbnailUrl,
    Array.isArray(item.images) ? item.images[0] : null,
    ...(matchedVariant ? [matchedVariant.images?.[0], matchedVariant.image] : []),
    product ? extractFirstImage(product) : null,
  ];
  for (const c of candidates) {
    if (typeof c === "string" && c.trim()) return c.trim();
    if (c && typeof c.url === "string" && c.url.trim()) return c.url.trim();
  }
  return null;
}

function normalizeOrder(raw = {}) {
  const rawItems = Array.isArray(raw.items)
    ? raw.items
    : Array.isArray(raw.lineItems)
      ? raw.lineItems
      : raw.item && typeof raw.item === "object"
        ? [raw.item]
        : [];

  const items = rawItems.map((item) => {
    const product = item.productId && typeof item.productId === "object" ? item.productId : null;
    const productId = String(product?._id || product?.id || item.productId || item.product || "");
    const name =
      item.productName ||
      item.name ||
      item.title ||
      product?.name ||
      product?.title ||
      "Product";
    const slug = item.slug || item.productSlug || product?.slug || null;
    const productUrl = slug ? `/product/${encodeURIComponent(slug)}` : null;
    const image = resolveOrderItemImage(item);

    return {
      productId,
      name,
      quantity: Number(item.quantity || 1),
      price: item.price ?? item.unitPrice ?? item.finalPrice ?? item.sellingPrice ?? null,
      image,
      slug,
      productUrl,
    };
  });

  const orderId = String(raw.orderId || raw.id || raw._id || "");
  const orderNumber = raw.orderNumber || raw.number || null;

  return {
    orderId,
    orderNumber,
    status: raw.orderStatus || raw.status || "unknown",
    total: raw.totalAmount ?? raw.total ?? raw.grandTotal ?? null,
    paymentStatus: raw.paymentStatus || raw.payment?.status || null,
    paymentMethod: raw.paymentMethod || raw.payment?.method || null,
    paidAmount: raw.paidAmount ?? raw.payment?.paidAmount ?? null,
    balanceDue: raw.balanceDue ?? raw.dueAmount ?? raw.remainingAmount ?? raw.payment?.dueAmount ?? null,
    currency: raw.currency || "INR",
    deliveryCharges: raw.deliveryCharges ?? raw.shippingCost ?? raw.shipping?.cost ?? null,
    estimatedDeliveryDays:
      raw.estimatedDeliveryDays ??
      raw.estimatedDays ??
      raw.deliveryDays ??
      raw.shipping?.estimatedDays ??
      raw.delivery?.estimatedDays ??
      null,
    createdAt: raw.createdAt || null,
    orderUrl: "/account/orders",
    profileUrl: "/account/profile",
    items,
    shippingAddressSummary: raw.shippingAddress
      ? {
          city: raw.shippingAddress.city || null,
          state: raw.shippingAddress.state || null,
          country: raw.shippingAddress.country || null,
        }
      : null,
  };
}

function normalizeAddress(raw) {
  if (!raw || typeof raw !== "object") return null;
  const lineParts = [
    raw.houseNumber,
    raw.building,
    raw.floor,
    raw.addressLine1,
    raw.addressLine2,
    raw.area,
    raw.landmark,
  ]
    .map((p) => String(p || "").trim())
    .filter(Boolean);

  return {
    id: String(raw._id || raw.id || ""),
    userId: raw.userId ? String(raw.userId) : null,
    label: raw.addressType || "home",
    isDefault: Boolean(raw.isDefault),
    name: raw.fullName || raw.name || null,
    address: lineParts.join(", ") || null,
    city: raw.city || null,
    state: raw.state || null,
    pincode: raw.postalCode || raw.zip || raw.pincode || null,
    country: raw.country || null,
    phone: raw.phone || null,
  };
}

function normalizeProfile(raw) {
  if (!raw || typeof raw !== "object") return null;
  return {
    id: String(raw.id || raw._id || ""),
    name: raw.name || [raw.firstName, raw.lastName].filter(Boolean).join(" ") || null,
    firstName: raw.firstName || null,
    lastName: raw.lastName || null,
    email: raw.email || null,
    phone: raw.phone || null,
    isEmailVerified: Boolean(raw.isEmailVerified),
    isPhoneVerified: Boolean(raw.isPhoneVerified),
  };
}

function normalizeCategoryToken(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/&/g, " and ")
    .replace(/[^a-z0-9]+/g, " ")
    .trim();
}

function flattenCategories(rawCategories = [], parentInfo = null) {
  const result = [];
  for (const cat of rawCategories) {
    if (!cat || typeof cat !== "object") continue;
    const status = cat.status || "active";
    if (status !== "active") continue;

    const id = String(cat._id || cat.id || "");
    if (!id) continue;

    const entry = {
      id,
      name: cat.name || "",
      slug: cat.slug || "",
      description: cat.description || "",
      parent: cat.parent ? String(cat.parent) : parentInfo?.id || null,
      parentName: parentInfo?.name || null,
      level: typeof cat.level === "number" ? cat.level : 0,
      order: typeof cat.order === "number" ? cat.order : 0,
      childrenCount: Array.isArray(cat.children) ? cat.children.length : 0,
    };
    result.push(entry);

    if (Array.isArray(cat.children) && cat.children.length > 0) {
      result.push(...flattenCategories(cat.children, { id: entry.id, name: entry.name }));
    }
  }
  return result;
}

function levenshteinDistance(a = "", b = "") {
  if (a === b) return 0;
  if (!a.length) return b.length;
  if (!b.length) return a.length;
  const prev = Array.from({ length: b.length + 1 }, (_, i) => i);
  for (let i = 1; i <= a.length; i++) {
    let curr = [i];
    for (let j = 1; j <= b.length; j++) {
      const cost = a[i - 1] === b[j - 1] ? 0 : 1;
      curr[j] = Math.min(curr[j - 1] + 1, prev[j] + 1, prev[j - 1] + cost);
    }
    for (let j = 0; j <= b.length; j++) prev[j] = curr[j];
  }
  return prev[b.length];
}

function matchCategoryDynamically(categoryInput, categories = []) {
  const rawNeedle = String(categoryInput || "").trim();
  if (!rawNeedle || !Array.isArray(categories) || categories.length === 0) {
    return { resolved: null, ambiguous: false, candidates: [] };
  }

  const lowerNeedle = rawNeedle.toLowerCase();
  const normalizedNeedle = normalizeCategoryToken(rawNeedle);

  // 1. Exact ID match
  const byId = categories.find((c) => c.id.toLowerCase() === lowerNeedle);
  if (byId) return { resolved: byId, ambiguous: false, candidates: [] };

  // 2. Exact slug match
  const bySlug = categories.find(
    (c) => c.slug && c.slug.toLowerCase() === lowerNeedle,
  );
  if (bySlug) return { resolved: bySlug, ambiguous: false, candidates: [] };

  // 3. Exact or normalized name/slug match
  const byNormalizedExact = categories.find(
    (c) =>
      normalizeCategoryToken(c.name) === normalizedNeedle ||
      normalizeCategoryToken(c.slug) === normalizedNeedle,
  );
  if (byNormalizedExact) {
    return { resolved: byNormalizedExact, ambiguous: false, candidates: [] };
  }

  // 4. Token overlap, partial, and typo-tolerant match across live category name and slug
  const needleTokens = normalizedNeedle
    .split(" ")
    .filter((t) => t.length >= 3 && t !== "and" && t !== "for" && t !== "with");
  const scored = [];

  for (const cat of categories) {
    const catNameNorm = normalizeCategoryToken(cat.name);
    const catSlugNorm = normalizeCategoryToken(cat.slug);
    const catHay = `${catNameNorm} ${catSlugNorm}`.trim();
    const catTokens = Array.from(new Set(catHay.split(" ").filter(Boolean)));

    if (catNameNorm.includes(normalizedNeedle) || catSlugNorm.includes(normalizedNeedle)) {
      scored.push({ cat, score: 100 + normalizedNeedle.length });
      continue;
    }

    if (needleTokens.length > 0) {
      let tokenMatches = 0;
      for (const nt of needleTokens) {
        if (catTokens.includes(nt)) {
          tokenMatches += 1;
        } else if (
          nt.length >= 5 &&
          catTokens.some((ct) => ct.length >= 5 && levenshteinDistance(nt, ct) <= 2)
        ) {
          tokenMatches += 0.8;
        }
      }
      if (tokenMatches > 0) {
        const score = tokenMatches * 10 - Math.abs(catTokens.length - needleTokens.length);
        scored.push({ cat, score });
      }
    }
  }

  if (scored.length === 0) {
    return { resolved: null, ambiguous: false, candidates: [] };
  }

  scored.sort((a, b) => b.score - a.score);
  const topScore = scored[0].score;
  const topMatches = scored.filter((s) => Math.abs(s.score - topScore) < 0.01);

  if (topMatches.length > 1) {
    return {
      resolved: null,
      ambiguous: true,
      candidates: topMatches.map((m) => m.cat),
    };
  }

  return { resolved: scored[0].cat, ambiguous: false, candidates: [] };
}

export class EcommerceService {
  constructor(client = ecommerceClient) {
    this.client = client;
  }

  async getCartShippingQuote(args = {}, authContext = {}, options = {}) {
    let addressId = args.addressId || null;
    if (!addressId) {
      const addrRes = await this.getMyAddresses(authContext, options);
      addressId = addrRes?.data?.defaultAddress?.id || addrRes?.data?.addresses?.[0]?.id || null;
    }
    if (!addressId && !args.pincode) {
      return {
        data: {
          needsAddress: true,
          message: "No saved delivery address found. Please add or provide a delivery address/pincode.",
        },
        cacheHit: false,
      };
    }
    const fetchQuote = (paymentMethodHint) =>
      this.client.request({
        method: "POST",
        url: ECOMMERCE_ENDPOINTS.CHECKOUT_QUOTE,
        data: {
          ...(addressId ? { addressId } : {}),
          ...(args.pincode ? { pincode: args.pincode } : {}),
          ...(paymentMethodHint ? { paymentMethodHint } : {}),
        },
        customerToken: authContext?.customerToken || null,
        customerCookie: authContext?.customerCookie || null,
        signal: options.signal,
      });

    if (args.paymentMethodHint) {
      const raw = await fetchQuote(args.paymentMethodHint);
      const quote = raw?.quote || raw?.data || raw || {};
      return {
        data: {
          paymentMethodHint: args.paymentMethodHint,
          deliveryCharges: quote.deliveryCharges ?? null,
          gst: quote.taxAmount ?? quote.tax ?? quote.gst ?? quote.gstAmount ?? null,
          subtotal: quote.subtotal ?? null,
          total: quote.amountPayable ?? quote.total ?? null,
          estimatedDays: (quote.estimatedDays ?? quote.deliveryEstimate) ? String(quote.estimatedDays ?? quote.deliveryEstimate) : null,
          deliveryEstimate: quote.deliveryEstimate ?? null,
          currency: "INR",
        },
        cacheHit: false,
      };
    }

    const [onlineRaw, codRaw] = await Promise.all([
      fetchQuote("ONLINE"),
      fetchQuote("COD").catch(() => null),
    ]);
    const onlineQuote = onlineRaw?.quote || onlineRaw?.data || onlineRaw || {};
    const codQuote = codRaw?.quote || codRaw?.data || codRaw || null;
    return {
      data: {
        onlineDeliveryCharges: onlineQuote.deliveryCharges ?? null,
        codOrPartialDeliveryCharges: codQuote?.deliveryCharges ?? null,
        deliveryCharges: onlineQuote.deliveryCharges ?? null,
        gst: onlineQuote.taxAmount ?? onlineQuote.tax ?? onlineQuote.gst ?? onlineQuote.gstAmount ?? null,
        subtotal: onlineQuote.subtotal ?? null,
        total: onlineQuote.amountPayable ?? onlineQuote.total ?? null,
        estimatedDays: (onlineQuote.estimatedDays ?? onlineQuote.deliveryEstimate) ? String(onlineQuote.estimatedDays ?? onlineQuote.deliveryEstimate) : null,
        deliveryEstimate: onlineQuote.deliveryEstimate ?? null,
        currency: "INR",
      },
      cacheHit: false,
    };
  }

  async getMyCart(authContext = {}, options = {}) {
    const raw = await this.client.request({
      method: "GET",
      url: ECOMMERCE_ENDPOINTS.GET_MY_CART,
      customerToken: authContext?.customerToken || null,
      customerCookie: authContext?.customerCookie || null,
      signal: options.signal,
    });
    const cart = raw?.cart || raw?.data || raw || {};
    const rawItems = Array.isArray(cart.items) ? cart.items : Array.isArray(cart) ? cart : [];
    const items = rawItems.map((item) => {
      const product = item?.productId && typeof item.productId === "object" ? item.productId : item?.product || {};
      const resolvedImage =
        item?.imageUrl ||
        item?.image?.url ||
        item?.image ||
        item?.variant?.image ||
        item?.selectedVariant?.image ||
        product?.imageUrl ||
        product?.mainImage?.url ||
        product?.mainImage ||
        product?.image?.url ||
        product?.image ||
        product?.thumbnail ||
        (Array.isArray(product?.images) ? (product.images[0]?.url || product.images[0]) : null) ||
        (Array.isArray(product?.variants)
          ? (product.variants[0]?.images?.[0]?.url || product.variants[0]?.images?.[0] || product.variants[0]?.image)
          : null) ||
        null;
      const rawPrice = item?.price ?? item?.unitPrice ?? item?.finalPrice ?? product?.price ?? null;
      const resolvedPrice =
        rawPrice && typeof rawPrice === "object"
          ? (rawPrice.current ?? rawPrice.promo ?? rawPrice.sale ?? rawPrice.finalPrice ?? rawPrice.base ?? null)
          : rawPrice;
      return {
        id: String(product?._id || product?.id || (typeof item?.productId === "string" ? item.productId : "") || "") || null,
        productId: String(product?._id || product?.id || (typeof item?.productId === "string" ? item.productId : "") || "") || null,
        slug: item?.slug || product?.slug || null,
        name: item?.name || item?.title || product?.name || product?.title || "Product",
        productCode: item?.productCode || product?.productCode || item?.sku || null,
        quantity: Number(item?.quantity ?? 1),
        price: resolvedPrice,
        total: item?.total ?? item?.subtotal ?? null,
        imageUrl: resolvedImage,
        image: resolvedImage,
        inStock: product?.inStock ?? (typeof product?.stock === "number" ? product.stock > 0 : true),
        shipping: product?.shipping || null,
      };
    });
    return {
      data: {
        items,
        itemCount: items.reduce((sum, i) => sum + (i.quantity || 1), 0),
        subtotal: cart?.subtotal ?? cart?.subTotal ?? null,
        total: cart?.total ?? cart?.totalAmount ?? cart?.grandTotal ?? null,
      },
      cacheHit: false,
    };
  }

  async getMyWishlist(authContext = {}, options = {}) {
    const raw = await this.client.request({
      method: "GET",
      url: ECOMMERCE_ENDPOINTS.GET_MY_WISHLIST,
      customerToken: authContext?.customerToken || null,
      customerCookie: authContext?.customerCookie || null,
      signal: options.signal,
    });
    const wishlist = raw?.wishlist || raw?.data || raw || {};
    const rawItems = Array.isArray(wishlist.items)
      ? wishlist.items
      : Array.isArray(wishlist.products)
        ? wishlist.products
        : Array.isArray(wishlist)
          ? wishlist
          : [];
    const items = rawItems.map((item) => {
      const product = item?.productId && typeof item.productId === "object" ? item.productId : item?.product || item || {};
      return {
        name: item?.name || item?.title || product?.name || product?.title || "Product",
        productCode: item?.productCode || product?.productCode || item?.sku || null,
        price: item?.price ?? item?.finalPrice ?? product?.minPrice ?? product?.price ?? null,
        inStock: typeof item?.inStock === "boolean" ? item.inStock : product?.inStock ?? true,
      };
    });
    return {
      data: {
        items,
        itemCount: items.length,
      },
      cacheHit: false,
    };
  }

  async getMyReferral(authContext = {}, options = {}) {
    const [raw, settingsRaw, policyRaw] = await Promise.all([
      this.client.request({
        method: "GET",
        url: ECOMMERCE_ENDPOINTS.GET_MY_REFERRAL,
        customerToken: authContext?.customerToken || null,
        customerCookie: authContext?.customerCookie || null,
        signal: options.signal,
      }),
      this.client
        .request({
          method: "GET",
          url: ECOMMERCE_ENDPOINTS.GET_REFERRAL_SETTINGS,
          customerToken: authContext?.customerToken || null,
          customerCookie: authContext?.customerCookie || null,
          signal: options.signal,
        })
        .catch(() => null),
      policyService.getStorePolicy({ policyType: "referral-policy" }).catch(() => null),
    ]);
    const referralData = raw?.referral || raw?.data || raw || {};
    const settings = settingsRaw?.settings || settingsRaw?.data || settingsRaw || null;
    const policyRules = policyRaw?.sections?.map((s) => s.content).filter(Boolean).join("\n") || null;
    return {
      data: {
        ...referralData,
        ...(settings ? { referralRulesAndSettings: settings } : {}),
        ...(policyRules ? { referralCodeRules: policyRules } : {}),
      },
      cacheHit: false,
    };
  }

  async getStorePolicy(args = {}, options = {}) {
    void options;
    return { data: await policyService.getStorePolicy(args), cacheHit: false };
  }

  async getCategories(options = {}) {
    const cacheKey = `${CACHE_PREFIX.CATEGORIES}all`;
    const cached = await getCache(cacheKey);
    if (cached && Array.isArray(cached.categories)) {
      return { data: cached, cacheHit: true };
    }

    const raw = await this.client.request({
      method: "GET",
      url: ECOMMERCE_ENDPOINTS.LIST_CATEGORIES,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      requestId: options.requestId,
    });

    const rawList = Array.isArray(raw?.categories)
      ? raw.categories
      : Array.isArray(raw?.data)
        ? raw.data
        : Array.isArray(raw)
          ? raw
          : null;

    if (!Array.isArray(rawList)) {
      logger.warn(
        { stage: "ecommerce_normalization_error", url: ECOMMERCE_ENDPOINTS.LIST_CATEGORIES },
        "Invalid ecommerce categories response format",
      );
      throw new ExternalServiceError(
        "Ecommerce service returned an invalid categories response format",
        502,
      );
    }

    const categories = flattenCategories(rawList);
    const result = {
      categories,
      total: categories.length,
    };

    await setCache(cacheKey, result, env.PRODUCT_CACHE_TTL_SECONDS);
    return { data: result, cacheHit: false };
  }

  async resolveCategory(categoryInput, options = {}) {
    if (!categoryInput || !String(categoryInput).trim()) {
      return { resolved: null, ambiguous: false, candidates: [], categories: [] };
    }
    const { data } = await this.getCategories(options);
    const categories = data?.categories || [];
    const match = matchCategoryDynamically(categoryInput, categories);
    return { ...match, categories };
  }

  async searchProducts(
    {
      query = "",
      category,
      tags,
      onSale = false,
      minPrice,
      maxPrice,
      minDiscount,
      sort,
      page = 1,
      limit = 20,
    },
    options = {},
  ) {
    const normalizedQuery = String(query || "").trim();
    let categoryInput = category ? String(category).trim() : "";
    let categoryResolvedFromQuery = false;
    const isGenericSaleQuery =
      /^(on[\s-]?)?sale(\s+products|\s+items)?$|^discounted?(\s+products|\s+items)?$|^offers?$|^deals?$/i.test(
        normalizedQuery,
      );
    const isBestsellerQuery =
      sort === "bestsellers" ||
      /^(best[\s-]?sellers?|bestselling|trending|popular)(\s+products|\s+items)?$/i.test(
        normalizedQuery,
      );
    const effectiveOnSale = Boolean(onSale || tags === "on-sale" || isGenericSaleQuery);
    const effectiveTags =
      tags || (effectiveOnSale ? "on-sale" : isBestsellerQuery ? "bestselling-jewelry" : undefined);
    let effectiveQuery = isGenericSaleQuery || isBestsellerQuery ? "" : normalizedQuery;

    let resolvedCategory = null;
    let availableCategories = [];
    if (!categoryInput && normalizedQuery && !isGenericSaleQuery && !isBestsellerQuery) {
      const queryCategoryLookup = await this.resolveCategory(normalizedQuery, options);
      if (queryCategoryLookup.resolved) {
        categoryInput = normalizedQuery;
        resolvedCategory = queryCategoryLookup.resolved;
        availableCategories = queryCategoryLookup.categories;
        categoryResolvedFromQuery = true;
      }
    }

    if (categoryInput) {
      const catLookup = resolvedCategory
        ? { resolved: resolvedCategory, categories: availableCategories }
        : await this.resolveCategory(categoryInput, options);
      resolvedCategory = catLookup.resolved;
      availableCategories = catLookup.categories;

      if (
        !resolvedCategory &&
        !effectiveQuery &&
        !effectiveTags &&
        typeof minPrice !== "number" &&
        typeof maxPrice !== "number" &&
        typeof minDiscount !== "number"
      ) {
        return {
          data: {
            products: [],
            total: 0,
            page,
            limit,
            categoryNotFound: true,
            requestedCategory: category,
            availableCategories: availableCategories.map((c) => ({
              id: c.id,
              name: c.name,
              slug: c.slug,
            })),
            message: `No category matching "${category}" was found in the catalog.`,
          },
          cacheHit: false,
        };
      }
    }

    if (categoryResolvedFromQuery && resolvedCategory) {
      effectiveQuery = "";
    }

    const effectiveCategoryId = resolvedCategory?.id || undefined;

    const cacheHash = crypto
      .createHash("sha256")
      .update(
        JSON.stringify({
          query: effectiveQuery,
          categoryId: effectiveCategoryId || category || null,
          tags: effectiveTags,
          onSale: effectiveOnSale,
          minPrice,
          maxPrice,
          minDiscount,
          sort: sort || null,
          page,
          limit,
        }),
      )
      .digest("hex")
      .slice(0, 24);
    const cacheKey = `${CACHE_PREFIX.PRODUCT_SEARCH}${cacheHash}`;

    const cached = await getCache(cacheKey);
    if (cached) {
      return { data: cached, cacheHit: true };
    }

    const useCategoryEndpoint = Boolean(resolvedCategory?.slug);
    const useListEndpoint = useCategoryEndpoint || Boolean(effectiveTags) || !effectiveQuery;
    const targetUrl = useCategoryEndpoint
      ? ECOMMERCE_ENDPOINTS.LIST_PRODUCTS_BY_CATEGORY(resolvedCategory.slug)
      : useListEndpoint
        ? ECOMMERCE_ENDPOINTS.LIST_PRODUCTS
        : ECOMMERCE_ENDPOINTS.SEARCH_PRODUCTS;

    const fetchPage = async (pageNum) =>
      this.client.request({
        method: "GET",
        url: targetUrl,
        params: {
          ...(!useListEndpoint && effectiveQuery ? { q: effectiveQuery } : {}),
          ...(effectiveTags ? { tags: effectiveTags } : {}),
          ...(effectiveCategoryId && !useCategoryEndpoint ? { category: effectiveCategoryId } : {}),
          ...(typeof minPrice === "number" ? { minPrice } : {}),
          ...(typeof maxPrice === "number" ? { maxPrice } : {}),
          page: pageNum,
          limit: useListEndpoint ? Math.max(limit, 20) : limit,
        },
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        requestId: options.requestId,
      });

    const raw = await fetchPage(page);
    const rawList =
      raw?.products ?? raw?.items ?? raw?.data ?? (Array.isArray(raw) ? raw : null);
    if (!Array.isArray(rawList)) {
      logger.warn(
        {
          stage: "ecommerce_normalization_error",
          url: targetUrl,
          rawType: typeof raw,
        },
        "Invalid ecommerce product search response format",
      );
      throw new ExternalServiceError(
        "Ecommerce service returned an invalid product search response format",
        502,
      );
    }

    const allRawItems = [...rawList];

    // If literal multi-word search on /products/search returned 0 items, retry by individual tokens
    if (!useListEndpoint && allRawItems.length === 0 && effectiveQuery.includes(" ")) {
      const tokens = effectiveQuery
        .split(/\s+/)
        .map((t) => t.replace(/[^a-zA-Z0-9-]/g, "").trim())
        .filter((t) => t.length >= 3)
        .slice(0, 3);

      if (tokens.length > 1) {
        const seenIds = new Set();
        for (const token of tokens) {
          const tokenRaw = await this.client.request({
            method: "GET",
            url: targetUrl,
            params: {
              q: token,
              ...(effectiveCategoryId ? { category: effectiveCategoryId } : {}),
              ...(typeof minPrice === "number" ? { minPrice } : {}),
              ...(typeof maxPrice === "number" ? { maxPrice } : {}),
              page: 1,
              limit,
            },
            timeoutMs: options.timeoutMs,
            signal: options.signal,
            requestId: options.requestId,
          });
          const tokenList =
            tokenRaw?.products ?? tokenRaw?.items ?? tokenRaw?.data ?? [];
          if (Array.isArray(tokenList)) {
            for (const item of tokenList) {
              const id = String(item?._id || item?.id || item?.slug || "");
              if (id && !seenIds.has(id)) {
                seenIds.add(id);
                allRawItems.push(item);
              }
            }
          }
        }
      }
    }

    // Fetch remaining pages when listing sale/all products with server-side pagination
    let currentPage = page;
    let hasNext = Boolean(raw?.pagination?.hasNextPage);
    const isPriceSort = sort === "price-asc" || sort === "price-desc";
    while (
      useListEndpoint &&
      hasNext &&
      (effectiveOnSale || isPriceSort || allRawItems.length < limit) &&
      currentPage < page + (isPriceSort ? 9 : 4)
    ) {
      currentPage += 1;
      const nextRaw = await fetchPage(currentPage);
      const nextList = nextRaw?.products ?? nextRaw?.items ?? nextRaw?.data ?? [];
      if (!Array.isArray(nextList) || nextList.length === 0) break;
      allRawItems.push(...nextList);
      hasNext = Boolean(nextRaw?.pagination?.hasNextPage);
    }

    let items;
    try {
      items = allRawItems
        .filter((rawItem) => {
          if (!useCategoryEndpoint || !resolvedCategory) return true;
          const rawCategory = rawItem?.category;
          const rawCategoryId =
            typeof rawCategory === "object"
              ? String(rawCategory?._id || rawCategory?.id || "")
              : "";
          const rawCategoryName =
            typeof rawCategory === "object"
              ? String(rawCategory?.name || "")
              : typeof rawCategory === "string"
                ? rawCategory
                : "";
          if (rawCategoryId && rawCategoryId !== resolvedCategory.id) return false;
          if (
            rawCategoryName &&
            normalizeCategoryToken(rawCategoryName) !== normalizeCategoryToken(resolvedCategory.name)
          ) {
            return false;
          }
          return true;
        })
        .map(normalizeProduct);
    } catch (normErr) {
      logger.warn(
        { stage: "ecommerce_normalization_error", err: normErr.message },
        "Failed to normalize ecommerce product list",
      );
      throw new ExternalServiceError("Failed to normalize product search results", 502);
    }

    if (effectiveOnSale) {
      items = items.filter(
        (p) =>
          (typeof p.discountPercentage === "number" && p.discountPercentage > 0) ||
          effectiveTags === "on-sale",
      );
    }

    if (useListEndpoint && effectiveQuery) {
      const qNeedle = effectiveQuery.toLowerCase();
      items = items.filter((p) =>
        `${p.name || ""} ${p.category || ""} ${p.description || ""}`
          .toLowerCase()
          .includes(qNeedle),
      );
    }

    if (typeof minPrice === "number") {
      items = items.filter((p) => typeof p.price === "number" && p.price >= minPrice);
    }
    if (typeof maxPrice === "number") {
      items = items.filter((p) => typeof p.price === "number" && p.price <= maxPrice);
    }
    if (typeof minDiscount === "number") {
      items = items.filter(
        (p) => typeof p.discountPercentage === "number" && p.discountPercentage >= minDiscount,
      );
    }

    if (sort === "price-asc") {
      items.sort((a, b) => (a.minPrice ?? a.price ?? Infinity) - (b.minPrice ?? b.price ?? Infinity));
    } else if (sort === "price-desc") {
      items.sort((a, b) => (b.maxPrice ?? b.price ?? -Infinity) - (a.maxPrice ?? a.price ?? -Infinity));
      items = items.map((p) =>
        typeof p.maxPrice === "number" && (p.price == null || p.maxPrice > p.price)
          ? { ...p, price: p.maxPrice }
          : p,
      );
    } else if (sort === "discount-desc") {
      items.sort(
        (a, b) => (b.discountPercentage ?? 0) - (a.discountPercentage ?? 0),
      );
    }

    const maxReturn = Math.min(Number(limit) || 20, 50);
    const compactItems = items.slice(0, maxReturn).map((p) => ({
      id: p.id,
      name: p.name,
      productCode: p.productCode || p.sku || null,
      price: p.price,
      originalPrice: p.originalPrice,
      discountPercentage: p.discountPercentage,
      currency: p.currency,
      category: p.category,
      inStock: p.inStock,
      image: p.image,
      slug: p.slug,
      productUrl: p.productUrl,
      url: p.url,
      shipping: p.shipping || null,
    }));

    const result = {
      products: compactItems,
      total: compactItems.length,
      page,
      limit,
      pagination: raw?.pagination || {
        total: compactItems.length,
        page,
        limit,
        hasNextPage: false,
      },
      ...(resolvedCategory
        ? {
            resolvedCategory: {
              id: resolvedCategory.id,
              name: resolvedCategory.name,
              slug: resolvedCategory.slug,
            },
          }
        : {}),
      ...(compactItems.length === 0
        ? {
            emptyCategory: Boolean(resolvedCategory),
            message: resolvedCategory
              ? `No products are currently available in the "${resolvedCategory.name}" category.`
              : "No matching products were found.",
          }
        : {}),
    };

    logger.info(
      {
        stage: "search_products_normalized",
        query: effectiveQuery,
        categoryId: effectiveCategoryId || null,
        categoryName: resolvedCategory?.name || null,
        tags: effectiveTags || null,
        onSale: effectiveOnSale,
        maxPrice,
        minPrice,
        returnedCount: compactItems.length,
      },
      "Normalized searchProducts results",
    );

    await setCache(cacheKey, result, env.PRODUCT_CACHE_TTL_SECONDS);
    return { data: result, cacheHit: false };
  }

  async getProductDetails({ productId }, options = {}) {
    const cacheKey = `${CACHE_PREFIX.PRODUCT_DETAILS}${productId}`;
    const cached = await getCache(cacheKey);
    if (cached) {
      return { data: cached, cacheHit: true };
    }

    const raw = await this.client.request({
      method: "GET",
      url: ECOMMERCE_ENDPOINTS.GET_PRODUCT_DETAILS(productId),
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      requestId: options.requestId,
    });

    const product = normalizeProduct(raw?.product || raw?.data || raw);
    await setCache(cacheKey, product, env.PRODUCT_DETAILS_CACHE_TTL_SECONDS);
    return { data: product, cacheHit: false };
  }

  async checkProductStock({ productId }, options = {}) {
    const raw = await this.client.request({
      method: "GET",
      url: ECOMMERCE_ENDPOINTS.CHECK_PRODUCT_STOCK(productId),
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      requestId: options.requestId,
    });

    const payload = raw?.product || raw?.data || raw || {};
    const variantStock = extractVariantStock(payload);
    const quantity = Number(
      variantStock ?? payload.stock ?? payload.quantity ?? payload.availableQuantity ?? 0,
    );
    const inStock =
      typeof payload.inStock === "boolean" ? payload.inStock : quantity > 0;
    return {
      data: {
        productId: String(payload.id || payload._id || payload.productId || productId),
        inStock,
        quantity,
        warehouseStatus:
          payload.status || (inStock ? "in_stock" : "out_of_stock"),
      },
      cacheHit: false,
    };
  }

  async getMyOrders(
    { page = 1, limit = 10, status },
    authContext,
    options = {},
  ) {
    const raw = await this.client.request({
      method: "GET",
      url: ECOMMERCE_ENDPOINTS.GET_MY_ORDERS,
      params: { page, limit, ...(status ? { status } : {}) },
      customerToken: authContext.customerToken,
      customerCookie: authContext.customerCookie,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      requestId: options.requestId,
    });

    const list = Array.isArray(raw?.orders || raw?.data || raw)
      ? raw?.orders || raw?.data || raw
      : [];

    // Defense-in-depth: filter out any order that explicitly carries a different customerId
    const ownedOrders = list
      .filter((o) => {
        const ownerId = o.customerId || o.userId || o.customer;
        return (
          !authContext.externalCustomerId ||
          !ownerId ||
          String(ownerId) === String(authContext.externalCustomerId)
        );
      })
      .map(normalizeOrder);

    const hydratedOrders = await Promise.all(
      ownedOrders.map(async (order) => {
        if (order.items.length > 0 || !order.orderId) return order;
        try {
          const detailPayload = await this.client.request({
            method: "GET",
            url: ECOMMERCE_ENDPOINTS.GET_MY_ORDER_DETAILS(order.orderId),
            customerToken: authContext.customerToken,
            customerCookie: authContext.customerCookie,
            timeoutMs: options.timeoutMs,
            signal: options.signal,
            requestId: options.requestId,
          });
          const detailRaw = detailPayload?.order || detailPayload?.data || detailPayload || {};
          const detail = normalizeOrder(detailRaw);
          return detail.items.length > 0 ? { ...order, items: detail.items } : order;
        } catch (err) {
          logger.warn(
            { stage: "order_item_preview_hydration_failed", orderId: order.orderId, err: err.message },
            "Failed to hydrate order item previews",
          );
          return order;
        }
      }),
    );

    return {
      data: {
        orders: hydratedOrders,
        total: Number(raw?.total ?? hydratedOrders.length),
        page,
        limit,
      },
      cacheHit: false,
    };
  }

  async getMyOrderDetails({ orderId }, authContext, options = {}) {
    const raw = await this.client.request({
      method: "GET",
      url: ECOMMERCE_ENDPOINTS.GET_MY_ORDER_DETAILS(orderId),
      customerToken: authContext.customerToken,
      customerCookie: authContext.customerCookie,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      requestId: options.requestId,
    });

    const orderRaw = raw?.order || raw?.data || raw || {};
    const ownerId = orderRaw.customerId || orderRaw.userId || orderRaw.customer;
    if (
      authContext.externalCustomerId &&
      ownerId &&
      String(ownerId) !== String(authContext.externalCustomerId)
    ) {
      const err = new ForbiddenError(
        "Order does not belong to the authenticated customer",
      );
      err.code = "ACCESS_DENIED";
      throw err;
    }

    return {
      data: normalizeOrder(orderRaw),
      cacheHit: false,
    };
  }

  async trackShipment({ orderId }, authContext, options = {}) {
    const raw = await this.client.request({
      method: "GET",
      url: ECOMMERCE_ENDPOINTS.TRACK_SHIPMENT(orderId),
      customerToken: authContext.customerToken,
      customerCookie: authContext.customerCookie,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      requestId: options.requestId,
    });

    const tracking = raw?.tracking || raw?.data || raw || {};
    const ownerId = tracking.customerId || tracking.userId;
    if (
      authContext.externalCustomerId &&
      ownerId &&
      String(ownerId) !== String(authContext.externalCustomerId)
    ) {
      const err = new ForbiddenError(
        "Shipment tracking does not belong to the authenticated customer",
      );
      err.code = "ACCESS_DENIED";
      throw err;
    }

    const partnerNames = [
      tracking.carrier,
      tracking.courier,
      tracking.courierName,
      tracking.shippingCarrier,
    ]
      .map((value) => String(value || "").trim())
      .filter(Boolean);
    const partnerNameTokens = partnerNames.flatMap((name) => {
      const tokens = name.split(/[\s/-]+/).filter((token) => token.length >= 4);
      return [name, ...tokens];
    });
    const redactPartnerNames = (value) => {
      if (typeof value !== "string") return value;
      let sanitized = value;
      for (const partnerName of partnerNameTokens) {
        const escaped = partnerName.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
        sanitized = sanitized.replace(new RegExp(escaped, "gi"), "");
      }
      return sanitized.replace(/\s{2,}/g, " ").trim();
    };
    const sanitizeTrackingEvent = (event) => {
      if (!event || typeof event !== "object") return event;
      const sanitized = {};
      for (const [key, value] of Object.entries(event)) {
        if (/^(carrier|courier|courierName|shippingCarrier|provider)$/i.test(key)) continue;
        sanitized[key] =
          typeof value === "string"
            ? redactPartnerNames(value)
            : value;
      }
      return sanitized;
    };

    return {
      data: {
        orderId: String(tracking.orderId || orderId),
        trackingNumber: tracking.trackingNumber || null,
        status: tracking.status || "unknown",
        estimatedDelivery: tracking.estimatedDelivery || null,
        events: (Array.isArray(tracking.events) ? tracking.events : []).map(sanitizeTrackingEvent),
      },
      cacheHit: false,
    };
  }

  async getAvailableCoupons(params = {}, authContext = {}, options = {}) {
    const raw = await this.client.request({
      method: "GET",
      url: ECOMMERCE_ENDPOINTS.GET_AVAILABLE_COUPONS,
      params: { category: params.category },
      customerToken: authContext.customerToken,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      requestId: options.requestId,
    });

    const coupons = Array.isArray(raw?.coupons || raw?.data || raw)
      ? raw?.coupons || raw?.data || raw
      : [];

    return {
      data: {
        coupons: coupons.map((c) => ({
          code: c.code,
          description: c.description || "",
          discountType: c.discountType || c.type || "percentage",
          discountValue: c.discountValue ?? c.value ?? null,
          minOrderAmount: c.minOrderAmount ?? null,
          expiresAt: c.expiresAt || null,
        })),
      },
      cacheHit: false,
    };
  }

  async getMyProfile(authContext, options = {}) {
    const raw = await this.client.request({
      method: "GET",
      url: ECOMMERCE_ENDPOINTS.GET_MY_PROFILE,
      customerToken: authContext.customerToken,
      customerCookie: authContext.customerCookie,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      requestId: options.requestId,
    });

    const rawUser = raw?.user || raw?.data?.user || raw?.data || null;
    const profile = normalizeProfile(rawUser);
    if (!profile || !profile.id) {
      throw new ExternalServiceError(
        "Ecommerce service returned an invalid profile response format",
        502,
      );
    }

    if (
      authContext.externalCustomerId &&
      profile.id !== String(authContext.externalCustomerId)
    ) {
      const err = new ForbiddenError(
        "Profile does not belong to the authenticated customer",
      );
      err.code = "ACCESS_DENIED";
      throw err;
    }

    const { id: _id, ...safeProfile } = profile;
    return {
      data: safeProfile,
      cacheHit: false,
    };
  }

  async getMyAddresses(authContext, options = {}) {
    const raw = await this.client.request({
      method: "GET",
      url: ECOMMERCE_ENDPOINTS.GET_MY_ADDRESSES,
      customerToken: authContext.customerToken,
      customerCookie: authContext.customerCookie,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      requestId: options.requestId,
    });

    if (!raw || typeof raw !== "object") {
      throw new ExternalServiceError(
        "Ecommerce service returned an invalid addresses response format",
        502,
      );
    }

    const rawDefault = raw.defaultAddress ? normalizeAddress(raw.defaultAddress) : null;
    const rawList = Array.isArray(raw.addresses)
      ? raw.addresses.map(normalizeAddress).filter(Boolean)
      : [];

    const combined = [
      ...(rawDefault ? [rawDefault] : []),
      ...rawList.filter((a) => !rawDefault || a.id !== rawDefault.id),
    ];

    // Defense-in-depth: never return an address belonging to another userId
    const owned = combined
      .filter(
        (addr) =>
          !addr.userId ||
          !authContext.externalCustomerId ||
          addr.userId === String(authContext.externalCustomerId),
      )
      .map(({ userId: _uid, ...rest }) => rest);

    const defaultAddr = owned.find((a) => a.isDefault) || (rawDefault ? owned[0] : null) || null;

    return {
      data: {
        count: owned.length,
        defaultAddress: defaultAddr,
        addresses: owned,
        ...(owned.length === 0 ? { message: "No saved addresses found." } : {}),
      },
      cacheHit: false,
    };
  }

  async updateMyAddress(args = {}, authContext = {}, options = {}) {
    const { addressId, confirmed: _confirmed, ...fields } = args;
    const raw = await this.client.request({
      method: "PUT",
      url: ECOMMERCE_ENDPOINTS.UPDATE_MY_ADDRESS(addressId),
      data: fields,
      customerToken: authContext?.customerToken || null,
      customerCookie: authContext?.customerCookie || null,
      signal: options.signal,
    });
    const updated = normalizeAddress(raw?.address || raw?.data || raw);
    return {
      data: {
        updated: true,
        address: updated,
      },
      cacheHit: false,
    };
  }

  async getDefaultAddress(authContext, options = {}) {
    const res = await this.getMyAddresses(authContext, options);
    const defaultAddress = res.data.defaultAddress;
    const pincode = String(
      defaultAddress?.pincode || defaultAddress?.postalCode || defaultAddress?.zipCode || "",
    ).trim();
    let deliveryEstimate = null;
    if (/^\d{6}$/.test(pincode)) {
      try {
        const deliveryRes = await this.checkDeliveryAvailability({ pincode }, authContext, options);
        deliveryEstimate = deliveryRes?.data || null;
      } catch {
        // Non-fatal: still return the default address even if delivery estimate lookup fails
      }
    }
    return {
      data: {
        defaultAddress,
        ...(deliveryEstimate ? { deliveryEstimate } : {}),
        ...(!defaultAddress
          ? { message: "No default saved address is currently set." }
          : {}),
      },
      cacheHit: false,
    };
  }

  async checkDeliveryAvailability({ pincode }, authContext = {}, options = {}) {
    const [raw, postalLocation] = await Promise.all([
      this.client.request({
        method: "GET",
        url: ECOMMERCE_ENDPOINTS.CHECK_DELIVERY_AVAILABILITY(pincode),
        customerToken: authContext?.customerToken,
        customerCookie: authContext?.customerCookie,
        timeoutMs: options.timeoutMs,
        signal: options.signal,
        requestId: options.requestId,
      }),
      lookupPostalPincode(pincode, { signal: options.signal }),
    ]);

    if (!raw || typeof raw !== "object" || typeof raw.isServiceable !== "boolean") {
      throw new ExternalServiceError(
        "Ecommerce service returned an invalid delivery serviceability response format",
        502,
      );
    }

    const isServiceable = raw.isServiceable;
    return {
      data: {
        pincode,
        isServiceable,
        estimatedDays:
          isServiceable && raw.estimatedDays != null
            ? String(raw.estimatedDays)
            : null,
        message: isServiceable
          ? `Delivery is available at pincode ${pincode}.`
          : `Delivery is currently not available at pincode ${pincode}.`,
        postalLocation,
      },
      cacheHit: false,
    };
  }

  async calculateDeliveryCharges(
    { pincode, consent, weight, weightUnit, lengthCm, widthCm, heightCm, quantity = 1 },
    authContext = {},
    options = {},
  ) {
    if (consent !== true) {
      throw new ValidationError("Customer consent is required before calculating delivery charges");
    }
    const weightKg = weightUnit === "g" ? Number(weight) / 1000 : Number(weight);
    if (!Number.isFinite(weightKg) || weightKg <= 0) {
      throw new ValidationError("Weight must be greater than zero");
    }

    const raw = await this.client.request({
      method: "GET",
      url: ECOMMERCE_ENDPOINTS.CALCULATE_DELIVERY_CHARGES(pincode),
      params: {
        weight: weightKg,
        length: lengthCm,
        width: widthCm,
        height: heightCm,
        quantity,
      },
      customerToken: authContext?.customerToken,
      customerCookie: authContext?.customerCookie,
      timeoutMs: options.timeoutMs,
      signal: options.signal,
      requestId: options.requestId,
    });

    if (!raw || typeof raw !== "object" || typeof raw.isServiceable !== "boolean") {
      throw new ExternalServiceError(
        "Ecommerce service returned an invalid delivery charge response format",
        502,
      );
    }

    return {
      data: {
        pincode,
        isServiceable: raw.isServiceable,
        deliveryCharges: raw.isServiceable ? Number(raw.deliveryCharges ?? 0) : null,
        estimatedDays: raw.isServiceable && raw.estimatedDays != null ? String(raw.estimatedDays) : null,
        currency: raw.currency || "INR",
        package: {
          weight: Number(weight),
          weightUnit,
          weightKg,
          lengthCm: Number(lengthCm),
          widthCm: Number(widthCm),
          heightCm: Number(heightCm),
          quantity: Number(quantity),
        },
      },
      cacheHit: false,
    };
  }
}

export const ecommerceService = new EcommerceService();
export default ecommerceService;
