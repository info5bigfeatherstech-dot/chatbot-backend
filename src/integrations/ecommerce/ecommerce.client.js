import axios from 'axios';
import { env } from '../../config/env.js';
import {
  ExternalServiceError,
  ForbiddenError,
  GatewayTimeoutError,
  NotFoundError,
  ServiceUnavailableError,
  UnauthorizedError,
} from '../../utils/errors.js';
import { logger } from '../../utils/logger.js';

function urlIncludesOrder(fullUrl = '') {
  return String(fullUrl).toLowerCase().includes('/orders');
}

export class EcommerceClient {
  constructor({
    baseUrl = env.ECOMMERCE_API_BASE_URL,
    timeoutMs = env.ECOMMERCE_API_TIMEOUT_MS,
    apiKey = env.ECOMMERCE_API_KEY,
    httpClient = null,
  } = {}) {
    this.baseUrl = baseUrl.replace(/\/+$/, '');
    this.timeoutMs = timeoutMs;
    this.apiKey = apiKey;

    this.client =
      httpClient ||
      axios.create({
        baseURL: this.baseUrl,
        timeout: this.timeoutMs,
        headers: {
          Accept: 'application/json',
          'Content-Type': 'application/json',
          'x-storefront': 'ecomm',
          ...(this.apiKey ? { 'X-API-Key': this.apiKey } : {}),
        },
      });
  }

  async request({
    method = 'GET',
    url,
    params,
    data,
    customerToken,
    customerCookie,
    timeoutMs,
    signal,
    requestId = null,
  }) {
    const startTime = new Date().toISOString();
    const start = Date.now();
    const fullUrl = `${this.baseUrl}${url}`;
    const headers = {};
    if (customerToken) {
      headers.Authorization = customerToken.startsWith('Bearer ')
        ? customerToken
        : `Bearer ${customerToken}`;
    }
    if (customerCookie) {
      headers.Cookie = customerCookie;
    }

    logger.info(
      {
        requestId,
        operation: 'ecommerce_api_request_started',
        startTime,
        method,
        fullUrl,
        params,
      },
      'Ecommerce API request started'
    );

    try {
      const response = await this.client.request({
        method,
        url,
        params,
        data,
        headers,
        timeout: timeoutMs || this.timeoutMs,
        signal,
      });

      const durationMs = Date.now() - start;
      logger.info(
        {
          requestId,
          operation: 'ecommerce_api_response_received',
          startTime,
          endTime: new Date().toISOString(),
          durationMs,
          success: true,
          method,
          fullUrl,
          status: response.status,
        },
        'Ecommerce API response received'
      );

      return response.data;
    } catch (err) {
      const durationMs = Date.now() - start;
      this._handleError(err, { method, fullUrl, params, durationMs, startTime, requestId });
    }
  }

  _handleError(err, { method, fullUrl, params, durationMs, startTime, requestId }) {
    if (err?.name === 'CanceledError' || err?.code === 'ERR_CANCELED') {
      throw err;
    }

    const axiosCode = err?.code || null;
    const status = err?.response?.status || null;
    const responseBody = err?.response?.data || null;

    logger.warn(
      {
        requestId,
        operation: 'ecommerce_api_response_received',
        startTime,
        endTime: new Date().toISOString(),
        durationMs,
        success: false,
        errorCode: axiosCode || (status ? `HTTP_${status}` : 'EXTERNAL_ERROR'),
        method,
        fullUrl,
        params,
        status,
        axiosMessage: err?.message,
        responseBody,
      },
      'Ecommerce API request failed'
    );

    if (axiosCode === 'ECONNREFUSED' || axiosCode === 'ENOTFOUND') {
      const errOut = new ServiceUnavailableError(
        `Ecommerce service is unreachable (${axiosCode}) at ${fullUrl}`,
        { axiosCode, fullUrl }
      );
      errOut.code = 'ECOMMERCE_API_UNAVAILABLE';
      throw errOut;
    }

    if (axiosCode === 'ECONNRESET') {
      const errOut = new ServiceUnavailableError(
        'Ecommerce service connection was reset (ECONNRESET)',
        { axiosCode, fullUrl }
      );
      errOut.code = 'ECOMMERCE_API_UNAVAILABLE';
      throw errOut;
    }

    if (
      axiosCode === 'ETIMEDOUT' ||
      axiosCode === 'ECONNABORTED' ||
      err?.message?.includes('timeout')
    ) {
      const errOut = new GatewayTimeoutError(
        `Ecommerce service request timed out after ${this.timeoutMs}ms`,
        { axiosCode: axiosCode || 'ETIMEDOUT', timeoutMs: this.timeoutMs }
      );
      errOut.code = 'ECOMMERCE_API_TIMEOUT';
      throw errOut;
    }

    const message =
      (typeof responseBody === 'object' && responseBody?.message) ||
      err?.message ||
      'Ecommerce API error';

    if (status === 401) {
      const errOut = new UnauthorizedError(`Your session has expired or is invalid (HTTP 401): ${message}`);
      errOut.code = 'AUTH_EXPIRED';
      throw errOut;
    }
    if (status === 403) {
      const errOut = new ForbiddenError(`Access denied by ecommerce service (HTTP 403): ${message}`);
      errOut.code = 'ACCESS_DENIED';
      throw errOut;
    }
    if (status === 404) {
      const errOut = new NotFoundError(`Requested ecommerce resource was not found (HTTP 404): ${message}`);
      errOut.code = urlIncludesOrder(fullUrl) ? 'ORDER_NOT_FOUND' : 'NOT_FOUND';
      throw errOut;
    }
    if (status >= 500) {
      const errOut = new ExternalServiceError(
        `Ecommerce backend internal error (HTTP ${status}): ${message}`,
        502,
        { status, responseBody }
      );
      errOut.code = 'ECOMMERCE_API_UNAVAILABLE';
      throw errOut;
    }

    throw new ExternalServiceError(
      `Ecommerce API error${status ? ` (HTTP ${status})` : ''}: ${message}`,
      status && status < 500 ? status : 502,
      { status, responseBody }
    );
  }
}

export const ecommerceClient = new EcommerceClient();
export default ecommerceClient;
