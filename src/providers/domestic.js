'use strict';

const { ProviderError } = require('./errors');

// Cheap, high-quota provider used for proactive/reminders and summaries.
function createDomesticProvider(config, log) {
  const { apiKey, baseUrl, model } = config.providerSettings.cheap;
  const { timeoutMs } = config.proactive;

  async function generate({ system, user, maxTokens }) {
    if (!apiKey || !baseUrl || !model) {
      throw new ProviderError(503, 'provider_unavailable', 'Cheap provider is not configured');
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
          temperature: 0.5,
          max_tokens: maxTokens,
          messages: [
            { role: 'system', content: system },
            { role: 'user', content: user }
          ]
        }),
        signal: AbortSignal.timeout(timeoutMs)
      });
    } catch (err) {
      if (log) log.warn('cheap provider request failed', { message: err.message });
      throw new ProviderError(503, 'provider_unavailable', 'Cheap provider request failed');
    }

    if (response.status === 429) {
      throw new ProviderError(429, 'provider_rate_limited', 'Cheap provider rate limit reached');
    }
    if (!response.ok) {
      if (log) log.error('cheap provider error', { status: response.status });
      throw new ProviderError(502, 'provider_error', 'Cheap provider returned an error');
    }

    let data;
    try {
      data = await response.json();
    } catch {
      throw new ProviderError(502, 'provider_error', 'Invalid cheap provider response');
    }
    const content = data && data.choices && data.choices[0] && data.choices[0].message
      ? data.choices[0].message.content
      : null;
    if (typeof content !== 'string' || !content.trim()) {
      throw new ProviderError(502, 'provider_error', 'Empty cheap provider response');
    }
    return content;
  }

  return { generate };
}

module.exports = { createDomesticProvider };
