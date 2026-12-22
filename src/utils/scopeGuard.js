const GREETING_REGEX =
  /^(hi+|hello+|hey+|namaste|hola|good\s*(morning|afternoon|evening|night)|thanks?|thank\s*you|shukriya|dhanyavaad|ok|okay|bye|goodbye|alvida)[\s!?.]*$/i;

const EXPLICIT_OUT_OF_SCOPE_REGEX =
  /\b(python|javascript|typescript|java\b|c\+\+|c#|html|css|sql|react|node\.js|coding|program|algorithm|debug|write\s+(a\s+)?code|write\s+(a\s+)?function|capital\s+of|prime\s+minister|president\s+of|who\s+invented|who\s+is\s+the\s+(ceo|founder|pm)|weather|forecast|temperature\s+in|cricket|football|movie|song|lyrics|recipe|cook|poem|essay|story|joke|riddle|homework|equation|solve\s+for|integral|derivative|translate\s+to)\b/i;

// Generic, catalog-independent ecommerce & support intent signals
const IN_SCOPE_REGEX =
  /\b(store|shop|website|product|products|item|items|category|categories|catalog|catalogue|order|orders|track|tracking|shipment|delivery|deliver|pincode|pin\s*code|shipping|courier|cart|checkout|payment|pay|upi|cod|cash\s+on\s+delivery|card|wallet|refund|return|exchange|replace|cancel|cancellation|warranty|policy|policies|privacy|terms|account|profile|address|addresses|coupon|coupons|promo|discount|sale|offer|deal|price|cost|mrp|cheap|cheapest|cheaper|budget|under|below|stock|available|availability|in\s+stock|out\s+of\s+stock|buy|purchase|gift|bestseller|bestselling|trending|popular|show|find|search|suggest|recommend|dikha|dikhao|dikhaiye|bta|btao|batao|chahiye|dekhna|kya\s+kya|hai\s+kya|hain\s+kya|sasta|khareed|bhej|kahan|kab|becho|bechte|milta|milega|support|contact|email|phone|number|helpline)\b/i;

const FOLLOW_UP_REGEX =
  /\b(yes|no|yeah|nope|haan|nahi|show\s+more|tell\s+me\s+more|cheaper\s+ones?|similar|first|second|third|fourth|fifth|1st|2nd|3rd|4th|5th|what\s+about|how\s+about|any\s+other|details?|those|them|these|this\s+one|that\s+one)\b/i;

const PINCODE_OR_PRICE_REGEX = /(\b\d{6}\b|₹\s*\d+|\brs\.?\s*\d+\b|\$\s*\d+)/i;

export function isExplicitlyOutOfScope(message = '') {
  return EXPLICIT_OUT_OF_SCOPE_REGEX.test(String(message || '').trim());
}

/**
 * Catalog-independent backend scope guard.
 * Allows greetings, generic ecommerce/support queries, and active conversation follow-ups,
 * while rejecting general knowledge, coding, entertainment, and off-topic requests.
 */
export function isInFabuniqoScope(message = '', history = [], options = {}) {
  const trimmed = String(message || '').trim();
  if (!trimmed) return false;

  if (GREETING_REGEX.test(trimmed)) return true;
  if (EXPLICIT_OUT_OF_SCOPE_REGEX.test(trimmed)) return false;
  if (IN_SCOPE_REGEX.test(trimmed) || PINCODE_OR_PRICE_REGEX.test(trimmed)) return true;

  const capabilitiesRaw = options?.storeCapabilities;
  const capabilities = Array.isArray(capabilitiesRaw)
    ? capabilitiesRaw
    : String(capabilitiesRaw || '')
        .split(',')
        .map((s) => s.trim())
        .filter(Boolean);
  if (capabilities.length > 0) {
    const escaped = capabilities.map((c) => c.replace(/[.*+?^${}()|[\]\\]/g, '\\$&'));
    const capRegex = new RegExp(`\\b(${escaped.join('|')})\\b`, 'i');
    if (capRegex.test(trimmed)) return true;
  }

  if (Array.isArray(history) && history.length > 0 && FOLLOW_UP_REGEX.test(trimmed)) {
    return true;
  }

  return false;
}

export default isInFabuniqoScope;
