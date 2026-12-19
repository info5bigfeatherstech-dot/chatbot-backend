import { env } from '../config/env.js';
import { OllamaProvider } from './OllamaProvider.js';
import { OpenAIProvider } from './OpenAIProvider.js';
import { ValidationError } from '../utils/errors.js';

let cachedProvider = null;
let cachedProviderKey = null;

export function createAIProvider(providerName = env.AI_PROVIDER, overrides = {}) {
  const normalized = (providerName || '').toLowerCase().trim();

  switch (normalized) {
    case 'ollama':
      return new OllamaProvider({
        baseUrl: overrides.baseUrl || env.OLLAMA_BASE_URL,
        model: overrides.model || env.OLLAMA_MODEL,
        timeoutMs: overrides.timeoutMs || env.OLLAMA_TIMEOUT_MS,
        think: overrides.think ?? env.OLLAMA_THINK,
        numPredict: overrides.numPredict ?? env.OLLAMA_NUM_PREDICT,
        httpClient: overrides.httpClient,
      });

    case 'openai':
      return new OpenAIProvider({
        apiKey: overrides.apiKey ?? env.OPENAI_API_KEY,
        model: overrides.model ?? env.OPENAI_MODEL,
        timeoutMs: overrides.timeoutMs || env.OPENAI_TIMEOUT_MS,
        httpClient: overrides.httpClient,
      });

    default:
      throw new ValidationError(`Unsupported AI provider: "${providerName}"`);
  }
}

export function getAIProvider(providerName = env.AI_PROVIDER, modelOverride = null) {
  const key = `${providerName}:${modelOverride || ''}`;
  if (!cachedProvider || cachedProviderKey !== key) {
    cachedProvider = createAIProvider(
      providerName,
      modelOverride ? { model: modelOverride } : {}
    );
    cachedProviderKey = key;
  }
  return cachedProvider;
}

export function resetAIProviderCache() {
  cachedProvider = null;
  cachedProviderKey = null;
}
