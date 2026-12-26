import { ContextError } from '../brain/context.js';
import { generateReply, GenerationError } from '../brain/generate.js';
import { HttpError } from '../http-error.js';
import { hasVisibleText } from '../providers/shaping.js';

/**
 * Read a required non-empty, visible string field.
 *
 * @param {Record<string, any>} body
 * @param {string} field
 * @returns {string}
 */
export function requireField(body, field) {
  const value = body?.[field];
  if (typeof value !== 'string' || !value.trim() || !hasVisibleText(value)) {
    throw new HttpError(400, 'validation_error', `${field} must be a non-empty string.`);
  }
  return value.trim();
}

/**
 * Read an optional string field. Missing or null values become an empty
 * string; non-string values are rejected.
 *
 * @param {Record<string, any>} body
 * @param {string} field
 * @returns {string}
 */
export function optionalField(body, field) {
  const value = body?.[field];
  if (value === undefined || value === null) return '';
  if (typeof value !== 'string') {
    throw new HttpError(400, 'validation_error', `${field} must be a string when provided.`);
  }
  return value.trim();
}

/**
 * Send a JSON response with no-store caching.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
export function sendJsonResponse(res, status, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

/**
 * Run a synchronous function inside a short SQLite write transaction.
 *
 * @template T
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {() => T} fn
 * @returns {T}
 */
export function runInTransaction(db, fn) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = fn();
    db.exec('COMMIT;');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Preserve original error.
    }
    throw error;
  }
}

/**
 * @param {string} code
 * @returns {number}
 */
function statusForCode(code) {
  return code === 'validation_error' ? 400 : 503;
}

/**
 * Send a generated or fallback reply as plain UTF-8 text with contract headers.
 *
 * @param {import('node:http').ServerResponse} res
 * @param {{ text: string, replyKind: string }} result
 * @param {string} requestId
 */
export function sendPlainReply(res, result, requestId) {
  if (!result || typeof result.text !== 'string' || !hasVisibleText(result.text)) {
    throw new HttpError(503, 'provider_empty_response', 'Unable to produce a non-empty reply.');
  }
  const body = result.text;
  res.statusCode = 200;
  res.setHeader('Content-Type', 'text/plain; charset=utf-8');
  res.setHeader('X-Nyx-Reply-Kind', result.replyKind);
  res.setHeader('X-Nyx-Request-Id', requestId);
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(body, 'utf8'));
  res.end(body);
}

/**
 * Invoke the shared generation pipeline from a route, map pipeline/context
 * errors to HTTP errors, and write the plain-text success response.
 *
 * @param {Record<string, any>} context
 * @param {string} endpoint
 * @param {Record<string, any>} input
 */
export async function runGenerationRoute(context, endpoint, input) {
  const { db, config, logger, requestId } = context;
  let result;
  try {
    result = await generateReply({
      db,
      config,
      endpoint,
      input,
      logger,
      requestId,
      now: context.now,
      fetchImpl: context.fetchImpl,
    });
  } catch (error) {
    if (error instanceof HttpError) throw error;
    if (error instanceof GenerationError) {
      throw new HttpError(error.status ?? statusForCode(error.code), error.code, error.message);
    }
    if (error instanceof ContextError) {
      throw new HttpError(statusForCode(error.code), error.code, error.message);
    }
    throw error;
  }

  sendPlainReply(context.res, result, requestId);
  return result;
}
