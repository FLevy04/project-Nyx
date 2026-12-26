import { ProviderError } from './errors.js';
import { hasVisibleText } from './shaping.js';

/**
 * Extract visible assistant text from an OpenAI-compatible response payload.
 * Never treats reasoning, analysis, tool calls, or refusal as an answer.
 *
 * @param {unknown} payload
 * @returns {{ text: string, finishReason: string }}
 */
export function extractVisibleText(payload) {
  if (!payload || typeof payload !== 'object' || Array.isArray(payload)) {
    throw new ProviderError('provider_bad_response', 'Provider response must be a JSON object.');
  }
  if ('error' in payload && payload.error) {
    throw new ProviderError('provider_bad_response', 'Provider returned an error envelope.');
  }

  const choices = /** @type {any} */ (payload).choices;
  if (!Array.isArray(choices) || choices.length === 0) {
    throw new ProviderError('provider_bad_response', 'Provider response is missing choices.');
  }
  const choice = choices[0];
  if (!choice || typeof choice !== 'object') {
    throw new ProviderError('provider_bad_response', 'Provider response choice is invalid.');
  }
  const finishReason = choice.finish_reason;
  if (typeof finishReason !== 'string' || !finishReason.trim()) {
    throw new ProviderError('provider_bad_response', 'Provider response is missing finish_reason.');
  }

  const message = choice.message;
  if (!message || typeof message !== 'object' || Array.isArray(message)) {
    throw new ProviderError('provider_bad_response', 'Provider response is missing message.');
  }

  let text = '';
  const content = message.content;
  if (typeof content === 'string') {
    text = content;
  } else if (Array.isArray(content)) {
    const parts = [];
    for (const part of content) {
      if (!part || typeof part !== 'object') continue;
      if (part.type === 'text' && typeof part.text === 'string') {
        parts.push(part.text);
      } else if (part.type === undefined && typeof part.text === 'string') {
        parts.push(part.text);
      }
      // Reasoning/image/other part types are intentionally ignored.
    }
    text = parts.join('');
  } else if (content !== null && content !== undefined) {
    throw new ProviderError('provider_bad_response', 'Provider response content has an unsupported type.');
  }

  const hasVisible = hasVisibleText(text);
  const hasRefusal = typeof message.refusal === 'string' && message.refusal.trim().length > 0;
  const hasToolCalls = Array.isArray(message.tool_calls) && message.tool_calls.length > 0;

  if (finishReason === 'content_filter' || hasRefusal || finishReason === 'refusal') {
    throw new ProviderError('provider_empty_response', 'Provider filtered or refused the response content.', {
      retryable: false,
      finishReason,
      rawLength: text.length,
    });
  }

  if (!hasVisible) {
    const retryable = finishReason === 'stop'
      && !hasToolCalls;
    throw new ProviderError('provider_empty_response', 'Provider returned no visible text.', {
      retryable,
      finishReason,
      rawLength: text.length,
    });
  }

  return { text, finishReason };
}
