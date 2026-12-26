import { ProviderError } from './errors.js';
import { requestProfile } from './openai-compatible.js';

/**
 * Build ordered provider profiles from validated deployment config.
 *
 * @param {ReturnType<typeof import('../config.js').loadConfig>} config
 */
export function buildProviderProfiles(config) {
  const profiles = [];
  const primary = config.llmPrimary;
  if (primary?.baseUrl && primary?.apiKey && primary?.model) {
    profiles.push({
      name: 'primary',
      endpointUrl: primary.endpointUrl,
      apiKey: primary.apiKey,
      model: primary.model,
      tokenParam: primary.tokenParam,
      maxOutputTokens: primary.maxOutputTokens,
      temperature: primary.temperature,
      attemptTimeoutMs: primary.attemptTimeoutMs,
      totalBudgetMs: primary.totalBudgetMs,
    });
  }

  const fallback = config.llmFallback;
  if (fallback?.baseUrl && fallback?.apiKey && fallback?.model) {
    profiles.push({
      name: 'fallback',
      endpointUrl: fallback.endpointUrl,
      apiKey: fallback.apiKey,
      model: fallback.model,
      tokenParam: fallback.tokenParam,
      maxOutputTokens: primary.maxOutputTokens,
      temperature: primary.temperature,
      attemptTimeoutMs: primary.attemptTimeoutMs,
      totalBudgetMs: primary.totalBudgetMs,
    });
  }

  return profiles;
}

/**
 * Try configured provider profiles in order within the shared deadline.
 *
 * @param {{
 *   config: ReturnType<typeof import('../config.js').loadConfig>,
 *   messages: Array<{ role: string, content: string }>,
 *   deadlineAt: number,
 *   maxChars: number,
 *   logger?: { info: Function, warn: Function, error: Function },
 *   requestId?: string,
 *   endpoint?: string,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 * }} options
 */
export async function requestFromProviders(options) {
  const profiles = buildProviderProfiles(options.config);
  if (profiles.length === 0) {
    throw new ProviderError('provider_unavailable', 'No LLM provider profile is configured.', {
      retryable: false,
    });
  }

  const now = options.now ?? Date.now;
  let lastError = null;

  for (const profile of profiles) {
    if (now() >= options.deadlineAt) {
      lastError ??= new ProviderError('provider_timeout', 'Provider deadline was exceeded.', {
        retryable: false,
      });
      break;
    }
    try {
      return await requestProfile({
        ...options,
        profile,
        now,
      });
    } catch (error) {
      lastError = error instanceof ProviderError
        ? error
        : new ProviderError('provider_unavailable', 'Provider request failed.', { retryable: false });
      if (now() >= options.deadlineAt) break;
    }
  }

  throw lastError ?? new ProviderError('provider_unavailable', 'All provider profiles failed.', {
    retryable: false,
  });
}
