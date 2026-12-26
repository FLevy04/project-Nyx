/**
 * Error raised by a repository when caller-provided data fails validation.
 * The admin routes map this error to HTTP 400 without exposing unexpected
 * internal failures.
 */
export class RepositoryValidationError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(message);
    this.name = 'RepositoryValidationError';
  }
}

/**
 * @returns {string}
 */
const GRAPHEME_SEGMENTER = new Intl.Segmenter('en', { granularity: 'grapheme' });

export function nowIso() {
  return new Date().toISOString();
}

/**
 * @param {string} value
 * @returns {number}
 */
export function graphemeLength(value) {
  if (typeof value !== 'string' || value.length === 0) return 0;
  let count = 0;
  for (const _part of GRAPHEME_SEGMENTER.segment(value)) count += 1;
  return count;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function isNonEmptyString(value) {
  return typeof value === 'string' && value.trim().length > 0;
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {string}
 */
export function requireString(value, field) {
  if (!isNonEmptyString(value)) {
    throw new RepositoryValidationError(`${field} must be a non-empty string.`);
  }
  return value.trim();
}

/**
 * Check that a string contains at least one visible character (not only spaces,
 * control characters, or zero-width/BOM characters).
 *
 * @param {unknown} value
 * @returns {boolean}
 */
export function hasVisibleCharacters(value) {
  if (typeof value !== 'string' || value.length === 0) return false;
  const normalized = value.normalize('NFKC').replace(
    /[\u0000-\u001F\u007F-\u009F\u00AD\u200B\u200C\u200D\u2060\uFEFF]/g,
    '',
  );
  return /[\p{L}\p{N}\p{P}\p{S}]/u.test(normalized);
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {string}
 */
export function requireVisibleString(value, field) {
  const text = requireString(value, field);
  if (!hasVisibleCharacters(text)) {
    throw new RepositoryValidationError(`${field} must contain visible text.`);
  }
  return text;
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {number}
 */
export function requireInteger(value, field, { min = Number.MIN_SAFE_INTEGER, max = Number.MAX_SAFE_INTEGER } = {}) {
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new RepositoryValidationError(`${field} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {number}
 */
export function requireNumber(value, field, { min = -Number.MAX_VALUE, max = Number.MAX_VALUE } = {}) {
  if (typeof value !== 'number' || !Number.isFinite(value) || value < min || value > max) {
    throw new RepositoryValidationError(`${field} must be a number between ${min} and ${max}.`);
  }
  return value;
}

/**
 * @param {unknown} value
 * @returns {boolean}
 */
export function parseBoolean(value) {
  return value === 1 || value === true;
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {0 | 1}
 */
export function booleanToInt(value, field = 'value') {
  if (value === undefined) return 0;
  if (typeof value !== 'boolean') throw new RepositoryValidationError(`${field} must be a boolean.`);
  return value ? 1 : 0;
}

/**
 * @param {unknown} value
 * @returns {number}
 */
export function toNumber(value) {
  return Number(value);
}
