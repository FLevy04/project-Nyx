import { ProviderError } from './errors.js';
import { extractVisibleText } from './extract.js';
import { shapeText } from './shaping.js';

/**
 * @param {number} status
 * @param {string} profileName
 * @returns {ProviderError}
 */
function mapHttpError(status, profileName) {
  if (status === 429) {
    return new ProviderError('provider_rate_limited', `Provider profile ${profileName} rate limited the request.`, {
      retryable: true,
      status,
    });
  }
  if (status === 408 || status >= 500) {
    return new ProviderError('provider_unavailable', `Provider profile ${profileName} is unavailable.`, {
      retryable: true,
      status,
    });
  }
  return new ProviderError('provider_unavailable', `Provider profile ${profileName} rejected the request.`, {
    retryable: false,
    status,
  });
}

/**
 * Request one provider profile with at most one retry and layered deadlines.
 *
 * @param {{
 *   profile: {
 *     name: string,
 *     endpointUrl: string,
 *     apiKey: string,
 *     model: string,
 *     tokenParam: string,
 *     maxOutputTokens: number,
 *     temperature: number,
 *     attemptTimeoutMs: number,
 *     totalBudgetMs: number,
 *   },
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
export async function requestProfile(options) {
  const {
    profile,
    messages,
    deadlineAt,
    maxChars,
    logger,
    requestId = '',
    endpoint = '',
    fetchImpl = globalThis.fetch,
    now = Date.now,
  } = options;

  const requestBody = {
    model: profile.model,
    messages,
    temperature: profile.temperature,
    [profile.tokenParam]: profile.maxOutputTokens,
    stream: false,
  };

  let lastError = null;
  const profileStartedAt = now();
  const profileDeadlineAt = Math.min(deadlineAt, profileStartedAt + profile.totalBudgetMs);

  for (let attempt = 1; attempt <= 2; attempt += 1) {
    const attemptStartedAt = now();
    let status = null;
    let finishReason = null;
    let rawLength = 0;
    let shapedLength = 0;

    const remaining = profileDeadlineAt - attemptStartedAt;
    if (remaining <= 0) {
      lastError = new ProviderError('provider_timeout', 'Provider deadline was exceeded.', {
        retryable: false,
      });
      logger?.warn('provider_attempt', {
        requestId,
        endpoint,
        profile: profile.name,
        model: profile.model,
        attempt,
        statusHttp: null,
        latencyMs: 0,
        finishReason: null,
        rawLength: 0,
        shapedLength: 0,
        errorCode: lastError.code,
      });
      break;
    }

    const timeoutMs = Math.max(1, Math.min(profile.attemptTimeoutMs, remaining));
    const controller = new AbortController();
    const timer = setTimeout(() => controller.abort(), timeoutMs);

    try {
      let response;
      try {
        response = await fetchImpl(profile.endpointUrl, {
          method: 'POST',
          headers: {
            'Content-Type': 'application/json',
            Authorization: `Bearer ${profile.apiKey}`,
          },
          body: JSON.stringify(requestBody),
          signal: controller.signal,
        });
      } catch (error) {
        if (controller.signal.aborted) {
          throw new ProviderError('provider_timeout', 'Provider request timed out.', {
            retryable: true,
          });
        }
        throw new ProviderError('provider_unavailable', 'Provider network request failed.', {
          retryable: true,
        });
      }

      status = response.status;
      if (!response.ok) {
        try {
          if (response.body && typeof response.body.cancel === 'function') {
            await response.body.cancel();
          }
        } catch {
          // Ignore cancellation failures; the HTTP error remains authoritative.
        }
        throw mapHttpError(status, profile.name);
      }

      let rawText;
      try {
        rawText = await response.text();
      } catch (error) {
        if (controller.signal.aborted) {
          throw new ProviderError('provider_timeout', 'Provider response timed out.', {
            retryable: true,
            status,
          });
        }
        throw new ProviderError('provider_unavailable', 'Provider response could not be read.', {
          retryable: true,
          status,
        });
      }

      let payload;
      try {
        payload = JSON.parse(rawText);
      } catch {
        throw new ProviderError('provider_bad_response', 'Provider returned invalid JSON.', {
          retryable: false,
          status,
        });
      }

      const extracted = extractVisibleText(payload);
      finishReason = extracted.finishReason;
      rawLength = extracted.text.length;
      status = response.status;

      const shaped = shapeText(extracted.text, { maxChars });
      shapedLength = shaped.length;
      if (!shaped) {
        throw new ProviderError('provider_empty_response', 'Provider returned no usable text.', {
          retryable: extracted.finishReason === 'stop',
          status,
          finishReason,
          rawLength,
          shapedLength,
        });
      }

      logger?.info('provider_attempt', {
        requestId,
        endpoint,
        profile: profile.name,
        model: profile.model,
        attempt,
        statusHttp: status,
        latencyMs: Math.max(0, now() - attemptStartedAt),
        finishReason,
        rawLength,
        shapedLength,
        errorCode: null,
      });

      return {
        text: shaped,
        finishReason,
        profile: profile.name,
        model: profile.model,
        status,
        attempts: attempt,
      };
    } catch (error) {
      const providerError = error instanceof ProviderError
        ? error
        : new ProviderError('provider_unavailable', 'Provider request failed.', { retryable: true });
      if (providerError.status === null) providerError.status = status;
      if (providerError.finishReason === null) providerError.finishReason = finishReason;
      providerError.rawLength = providerError.rawLength || rawLength;
      providerError.shapedLength = providerError.shapedLength || shapedLength;

      lastError = providerError;
      logger?.warn('provider_attempt', {
        requestId,
        endpoint,
        profile: profile.name,
        model: profile.model,
        attempt,
        statusHttp: status,
        latencyMs: Math.max(0, now() - attemptStartedAt),
        finishReason,
        rawLength,
        shapedLength,
        errorCode: providerError.code,
      });

      const remainingAfter = profileDeadlineAt - now();
      if (
        !providerError.retryable
        || attempt >= 2
        || remainingAfter <= 0
        || providerError.finishReason === 'length'
      ) {
        break;
      }
    } finally {
      clearTimeout(timer);
    }
  }

  throw lastError ?? new ProviderError('provider_unavailable', 'Provider request failed.', { retryable: false });
}
