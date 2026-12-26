/**
 * Error raised by provider adapters with a stable error code.
 */
export class ProviderError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {{
   *   retryable?: boolean,
   *   status?: number | null,
   *   finishReason?: string | null,
   *   rawLength?: number,
   *   shapedLength?: number,
   * }} [details]
   */
  constructor(code, message, details = {}) {
    super(message);
    this.name = 'ProviderError';
    this.code = code;
    this.retryable = details.retryable ?? false;
    this.status = details.status ?? null;
    this.finishReason = details.finishReason ?? null;
    this.rawLength = details.rawLength ?? 0;
    this.shapedLength = details.shapedLength ?? 0;
  }
}

/**
 * @param {unknown} error
 * @returns {boolean}
 */
export function isProviderError(error) {
  return error instanceof ProviderError;
}
