import axios from 'axios';
import { getCache, setCache } from '../config/redis.js';

const INDIA_POST_BASE_URL = 'https://api.postalpincode.in/pincode';
const POSTAL_CACHE_TTL_SECONDS = 86400; // 24 hours

/**
 * Look up Indian postal location details from India Post API.
 * Never used as a substitute for ecommerce courier serviceability.
 */
export async function lookupPostalPincode(pincode, { signal } = {}) {
  const clean = String(pincode || '').trim();
  if (!/^\d{6}$/.test(clean)) {
    return {
      validFormat: false,
      found: false,
      postalLookupAvailable: true,
      pincode: clean,
      error: 'Pincode must be a 6-digit number.',
    };
  }

  const cacheKey = `pincode:postal:${clean}`;
  const cached = await getCache(cacheKey).catch(() => null);
  if (cached) {
    return { ...cached, cacheHit: true };
  }

  try {
    const res = await axios.get(`${INDIA_POST_BASE_URL}/${encodeURIComponent(clean)}`, {
      timeout: 5000,
      signal,
    });
    const entry = Array.isArray(res.data) ? res.data[0] : null;
    const postOffices = Array.isArray(entry?.PostOffice) ? entry.PostOffice : [];
    const found = entry?.Status === 'Success' && postOffices.length > 0;

    if (!found) {
      return {
        validFormat: true,
        found: false,
        postalLookupAvailable: true,
        pincode: clean,
        message: entry?.Message || 'No postal records found for this pincode.',
      };
    }

    const first = postOffices[0];
    const result = {
      validFormat: true,
      found: true,
      postalLookupAvailable: true,
      pincode: clean,
      district: first.District || null,
      state: first.State || null,
      region: first.Region || null,
      circle: first.Circle || null,
      country: first.Country || 'India',
      postOfficeCount: postOffices.length,
      postOffices: postOffices.slice(0, 10).map((po) => ({
        name: po.Name,
        branchType: po.BranchType,
        deliveryStatus: po.DeliveryStatus,
      })),
    };

    await setCache(cacheKey, result, POSTAL_CACHE_TTL_SECONDS).catch(() => {});
    return result;
  } catch (err) {
    return {
      validFormat: true,
      found: false,
      postalLookupAvailable: false,
      pincode: clean,
      error: err?.message || 'India Post pincode lookup is temporarily unavailable.',
    };
  }
}

export default { lookupPostalPincode };
