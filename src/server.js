import { createServer as createHttpServer } from 'node:http';
import { createHash, randomUUID, timingSafeEqual } from 'node:crypto';
import { collectSecrets } from './config.js';
import { createLogger } from './logger.js';

export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

/**
 * Error mapped directly to an HTTP JSON error response.
 */
export class HttpError extends Error {
  /**
   * @param {number} status
   * @param {string} code
   * @param {string} message
   */
  constructor(status, code, message) {
    super(message);
    this.name = 'HttpError';
    this.status = status;
    this.code = code;
  }
}

/**
 * Constant-time token comparison that does not leak length differences.
 *
 * @param {string} expected
 * @param {string} actual
 * @returns {boolean}
 */
export function secureCompare(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string' || !expected || !actual) {
    return false;
  }
  const expectedHash = createHash('sha256').update(expected, 'utf8').digest();
  const actualHash = createHash('sha256').update(actual, 'utf8').digest();
  return timingSafeEqual(expectedHash, actualHash);
}

/**
 * @param {import('node:http').IncomingMessage} req
 * @returns {string}
 */
function readHeaderString(req, name) {
  const value = req.headers[name];
  if (Array.isArray(value)) return value[0] ?? '';
  return typeof value === 'string' ? value : '';
}

/**
 * Read and parse a JSON object body with a hard byte limit.
 *
 * @param {import('node:http').IncomingMessage} req
 * @param {number} maxBytes
 * @returns {Promise<Record<string, unknown>>}
 */
export async function readJsonBody(req, maxBytes = DEFAULT_MAX_BODY_BYTES) {
  const contentType = readHeaderString(req, 'content-type').toLowerCase().split(';')[0].trim();
  if (contentType !== 'application/json') {
    throw new HttpError(400, 'validation_error', 'Content-Type must be application/json.');
  }

  const contentLengthHeader = readHeaderString(req, 'content-length');
  if (contentLengthHeader) {
    const declaredLength = Number(contentLengthHeader);
    if (Number.isFinite(declaredLength) && declaredLength > maxBytes) {
      throw new HttpError(413, 'payload_too_large', 'Request body exceeds the maximum allowed size.');
    }
  }

  /** @type {Buffer[]} */
  const chunks = [];
  let total = 0;

  for await (const chunk of req) {
    const buffer = Buffer.isBuffer(chunk) ? chunk : Buffer.from(chunk);
    total += buffer.length;
    if (total > maxBytes) {
      throw new HttpError(413, 'payload_too_large', 'Request body exceeds the maximum allowed size.');
    }
    chunks.push(buffer);
  }

  const text = Buffer.concat(chunks).toString('utf8').trim();
  if (!text) {
    throw new HttpError(400, 'validation_error', 'Request body must be valid JSON.');
  }

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch {
    throw new HttpError(400, 'validation_error', 'Request body must be valid JSON.');
  }

  if (parsed === null || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new HttpError(400, 'validation_error', 'Request body must be a JSON object.');
  }

  return parsed;
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {unknown} payload
 */
function sendJson(res, status, payload) {
  const body = JSON.stringify(payload);
  res.statusCode = status;
  res.setHeader('Content-Type', 'application/json; charset=utf-8');
  res.setHeader('Cache-Control', 'no-store');
  res.setHeader('Content-Length', Buffer.byteLength(body));
  res.end(body);
}

/**
 * @param {import('node:http').ServerResponse} res
 * @param {number} status
 * @param {string} code
 * @param {string} message
 * @param {string} requestId
 */
function sendError(res, status, code, message, requestId) {
  sendJson(res, status, {
    ok: false,
    error: { code, message, requestId },
  });
}

/**
 * Build the health response without exposing secrets or deployment values.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {ReturnType<typeof import('./config.js').loadConfig>} config
 * @returns {{ statusCode: number, body: Record<string, unknown> }}
 */
export function buildHealthResponse(db, config) {
  let databaseOk = false;
  try {
    const row = db.prepare('SELECT 1 AS ok').get();
    databaseOk = Boolean(row && Number(row.ok) === 1);
  } catch {
    databaseOk = false;
  }

  const checks = {
    database: databaseOk ? 'ok' : 'error',
    apiKeyConfigured: config.apiKeyConfigured,
    llmPrimaryConfigured: config.llmPrimaryConfigured,
    llmFallbackConfigured: config.llmFallbackConfigured,
    adminEnabled: config.adminEnabled,
  };
  const ready = databaseOk && config.apiKeyConfigured && config.llmPrimaryConfigured;

  return {
    statusCode: 200,
    body: {
      ok: true,
      status: ready ? 'ready' : 'degraded',
      ready,
      checks,
    },
  };
}

/**
 * Create the Nyx HTTP server.
 *
 * @param {{
 *   config: ReturnType<typeof import('./config.js').loadConfig>,
 *   db: import('node:sqlite').DatabaseSync,
 *   logger?: ReturnType<typeof createLogger>,
 *   maxBodyBytes?: number,
 *   routes?: Array<{
 *     method: string,
 *     path: string,
 *     auth?: 'api' | 'none',
 *     parseJson?: boolean,
 *     handler: (context: Record<string, any>) => Promise<unknown> | unknown,
 *   }>,
 * }} options
 * @returns {import('node:http').Server}
 */
export function createServer(options) {
  const { config, db, maxBodyBytes = DEFAULT_MAX_BODY_BYTES } = options;
  const logger = options.logger ?? createLogger({ secrets: collectSecrets(config) });

  const routes = [
    {
      method: 'GET',
      path: '/api/health',
      auth: 'none',
      parseJson: false,
      handler({ requestId, res }) {
        const health = buildHealthResponse(db, config);
        sendJson(res, health.statusCode, { ...health.body, requestId });
      },
    },
    ...(options.routes ?? []),
  ];

  const server = createHttpServer(async (req, res) => {
    const startedAt = Date.now();
    const requestId = randomUUID();
    const method = (req.method ?? 'GET').toUpperCase();
    const rawUrl = req.url ?? '/';
    const url = new URL(rawUrl, 'http://localhost');

    res.setHeader('X-Nyx-Request-Id', requestId);
    res.setHeader('Cache-Control', 'no-store');

    let responseStatus = 500;

    try {
      if (url.pathname === '/admin' || url.pathname.startsWith('/admin/')
        || url.pathname === '/api/admin' || url.pathname.startsWith('/api/admin/')) {
        req.resume();
        responseStatus = 404;
        sendError(res, responseStatus, 'not_found', 'Not found.', requestId);
        return;
      }

      const route = routes.find((candidate) => candidate.path === url.pathname && candidate.method === method);
      const isPublic = route && route.auth === 'none';

      if (!isPublic && url.pathname.startsWith('/api/')) {
        const providedKey = readHeaderString(req, 'x-api-key');
        if (!secureCompare(config.apiKey, providedKey)) {
          req.resume();
          responseStatus = 401;
          sendError(res, responseStatus, 'unauthorized', 'Unauthorized.', requestId);
          return;
        }
      }

      if (!route) {
        req.resume();
        responseStatus = 404;
        sendError(res, responseStatus, 'not_found', 'Not found.', requestId);
        return;
      }

      let body;
      if (route.parseJson ?? (method !== 'GET' && method !== 'HEAD')) {
        body = await readJsonBody(req, maxBodyBytes);
      }

      await route.handler({ req, res, url, requestId, body, config, db, logger });
      responseStatus = res.statusCode;
    } catch (error) {
      if (!req.complete) req.resume();

      if (res.headersSent || res.writableEnded) {
        responseStatus = res.statusCode;
        logger.error('request_failed_after_headers', {
          requestId,
          method,
          path: url.pathname,
          error,
        });
        if (!res.writableEnded && !res.destroyed) {
          try {
            res.destroy();
          } catch {
            // Connection may already be closed by the peer.
          }
        }
        return;
      }

      if (error instanceof HttpError) {
        responseStatus = error.status;
        sendError(res, error.status, error.code, error.message, requestId);
      } else {
        responseStatus = 500;
        logger.error('request_failed', {
          requestId,
          method,
          path: url.pathname,
          error,
        });
        sendError(res, 500, 'internal_error', 'Internal server error.', requestId);
      }
    } finally {
      logger.info('request_completed', {
        requestId,
        method,
        path: url.pathname,
        status: responseStatus,
        latencyMs: Date.now() - startedAt,
      });
    }
  });

  return server;
}
