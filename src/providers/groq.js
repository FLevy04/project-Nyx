'use strict';

const { ProviderError } = require('./errors');

function createGroqProvider(config, log) {
  const { apiKey, model, baseUrl } = config.providerSettings.quality;
  const { timeoutMs, temperature } = config.reactive;

  async function generate({ system, user, maxTokens }) {
    if (!apiKey || !model) {
      throw new ProviderError(503, 'provider_unavailable', 'Quality provider is not configured');
    }

    let response;
    try {
      response = await fetch(baseUrl, {
        method: 'POST',
        headers: {
          'Content-Type': 'application/json',
          Authorization: `Bearer ${apiKey}`
        },
        body: JSON.stringify({
          model,
          temperature,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user }
          ]
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      if (log) log.warn('quality provider request failed', { message: err.message });
      throw new ProviderError(503, 'provider_unavailable', 'Quality provider request failed');
    }

    if (response.status === 429) {
      throw new ProviderError(429, 'provider_rate_limited', 'Quality provider rate limit reached');
    }
    if (!response.ok) {
      if (log) log.error('quality provider error', { status: response.status });
      throw new ProviderError(502, 'provider_error', 'Quality provider returned an error');
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new ProviderError(502, 'provider_error', 'Invalid quality provider response');
    }
    const content = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : null;
    if (typeof content !== 'string' || !content.trim()) {
      throw new ProviderError(502, 'provider_error', 'Empty quality provider response');
    }
    return content;
  }

  return { generate };
}

module.exports = { createGroqProvider, ProviderError };
