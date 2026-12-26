import { createServer as createHttpServer } from 'node:http';
import { randomUUID } from 'node:crypto';
import { isAdminEnabled, secureCompare, verifyAdminToken } from './admin/auth.js';
import { collectSecrets } from './config.js';
import { buildHealthResponse } from './health.js';
import { HttpError } from './http-error.js';
import { createLogger } from './logger.js';
import { createDefaultRoutes } from './routes/index.js';

export { HttpError } from './http-error.js';
export { secureCompare, buildHealthResponse };

export const DEFAULT_MAX_BODY_BYTES = 64 * 1024;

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
 * @param {Array<Record<string, any>>} routes
 * @param {string} method
 * @param {string} pathname
 * @returns {{ route: Record<string, any>, params: string[] } | null}
 */
function matchRoute(routes, method, pathname) {
  for (const candidate of routes) {
    if (candidate.method !== method) continue;
    if (candidate.pattern) {
      const match = candidate.pattern.exec(pathname);
      if (match) return { route: candidate, params: match.slice(1) };
    } else if (candidate.path === pathname) {
      return { route: candidate, params: [] };
    }
  }
  return null;
}

/**
 * Create the Nyx HTTP server.
 *
 * @param {{
 *   config: ReturnType<typeof import('./config.js').loadConfig>,
 *   db: import('node:sqlite').DatabaseSync,
 *   logger?: ReturnType<typeof createLogger>,
 *   maxBodyBytes?: number,
 *   now?: () => number,
 *   random?: () => number,
 *   fetchImpl?: typeof fetch,
 *   routes?: Array<{
 *     method: string,
 *     path?: string,
 *     pattern?: RegExp,
 *     auth?: 'api' | 'admin' | 'none',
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
    ...createDefaultRoutes(),
    ...(options.routes ?? []),
  ];

  const now = options.now ?? Date.now;
  const random = options.random ?? Math.random;
  const fetchImpl = options.fetchImpl;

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
      const pathname = url.pathname;
      const isAdminUiPath = pathname === '/admin' || pathname.startsWith('/admin/');
      const isAdminApiPath = pathname === '/api/admin' || pathname.startsWith('/api/admin/');

      if ((isAdminUiPath || isAdminApiPath) && !isAdminEnabled(config)) {
        req.resume();
        responseStatus = 404;
        sendError(res, responseStatus, 'not_found', 'Not found.', requestId);
        return;
      }

      if (isAdminApiPath) {
        const providedAdminToken = readHeaderString(req, 'x-admin-token');
        if (!verifyAdminToken(config, providedAdminToken)) {
          req.resume();
          responseStatus = 401;
          sendError(res, responseStatus, 'unauthorized', 'Unauthorized.', requestId);
          return;
        }
      }

      const matched = matchRoute(routes, method, pathname);
      if (!matched) {
        if (!isAdminApiPath && pathname.startsWith('/api/')) {
          const providedKey = readHeaderString(req, 'x-api-key');
          if (!secureCompare(config.apiKey, providedKey)) {
            req.resume();
            responseStatus = 401;
            sendError(res, responseStatus, 'unauthorized', 'Unauthorized.', requestId);
            return;
          }
        }
        req.resume();
        responseStatus = 404;
        sendError(res, responseStatus, 'not_found', 'Not found.', requestId);
        return;
      }

      const { route, params } = matched;
      if (route.auth === 'api') {
        const providedKey = readHeaderString(req, 'x-api-key');
        if (!secureCompare(config.apiKey, providedKey)) {
          req.resume();
          responseStatus = 401;
          sendError(res, responseStatus, 'unauthorized', 'Unauthorized.', requestId);
          return;
        }
      } else if (route.auth === 'admin') {
        const providedAdminToken = readHeaderString(req, 'x-admin-token');
        if (!verifyAdminToken(config, providedAdminToken)) {
          req.resume();
          responseStatus = 401;
          sendError(res, responseStatus, 'unauthorized', 'Unauthorized.', requestId);
          return;
        }
      }

      let body;
      if (route.parseJson ?? (method !== 'GET' && method !== 'HEAD')) {
        body = await readJsonBody(req, maxBodyBytes);
      }

      await route.handler({
        req,
        res,
        url,
        requestId,
        body,
        config,
        db,
        logger,
        now,
        random,
        fetchImpl,
        params,
      });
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
