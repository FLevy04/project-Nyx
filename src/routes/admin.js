import { readFileSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';
import {
  assertAutochatTopicsRemainValid,
  assertEndpointConfigCompatible,
  assertMentionInEnabledFallbackTemplates,
  assertValidSettingValue,
  assertWhitelistedSettingKey,
  SETTINGS_SPEC,
} from '../admin/validation.js';
import { buildHealthResponse } from '../health.js';
import { HttpError } from '../http-error.js';
import { hasVisibleText } from '../providers/shaping.js';
import {
  RepositoryValidationError,
  requireInteger,
  requireVisibleString,
} from '../db/repositories/helpers.js';
import {
  createAutochatTopic,
  deleteAutochatTopic,
  getAutochatTopic,
  listAutochatTopics,
  updateAutochatTopic,
} from '../db/repositories/autochatTopics.js';
import {
  deleteCharacter,
  getCharacter,
  upsertCharacter,
} from '../db/repositories/character.js';
import {
  deleteEndpointConfig,
  getEndpointConfig,
  listEndpointConfigs,
  upsertEndpointConfig,
} from '../db/repositories/endpointConfigs.js';
import {
  createEndpointRule,
  deleteEndpointRule,
  listEndpointRules,
  updateEndpointRule,
} from '../db/repositories/endpointRules.js';
import {
  listGenerationLogs,
} from '../db/repositories/generationLogs.js';
import {
  createGlobalLink,
  deleteGlobalLink,
  listGlobalLinks,
  updateGlobalLink,
} from '../db/repositories/globalLinks.js';
import {
  createLore,
  deleteLore,
  getLore,
  listLore,
  updateLore,
} from '../db/repositories/lore.js';
import {
  createRequiredMention,
  deleteRequiredMention,
  listRequiredMentions,
  updateRequiredMention,
} from '../db/repositories/requiredMentions.js';
import {
  deleteSetting,
  getNumberSetting,
  setSetting,
} from '../db/repositories/settings.js';
import {
  createTemplate,
  deleteTemplate,
  listTemplates,
  updateTemplate,
} from '../db/repositories/templates.js';
import {
  createViewerOverride,
  deleteViewerOverride,
  listViewerOverrides,
  updateViewerOverride,
} from '../db/repositories/viewerOverrides.js';
import { sendJsonResponse } from './common.js';

const ADMIN_PUBLIC_DIR = resolve(dirname(fileURLToPath(import.meta.url)), '../../admin/public');

const STATIC_ASSETS = [
  { path: '/admin', file: 'index.html', contentType: 'text/html; charset=utf-8' },
  { path: '/admin/', file: 'index.html', contentType: 'text/html; charset=utf-8' },
  { path: '/admin/index.html', file: 'index.html', contentType: 'text/html; charset=utf-8' },
  { path: '/admin/admin.css', file: 'admin.css', contentType: 'text/css; charset=utf-8' },
  { path: '/admin/admin.js', file: 'admin.js', contentType: 'application/javascript; charset=utf-8' },
];

/**
 * @param {string} message
 * @param {string} field
 * @returns {HttpError}
 */
function validationError(message, field) {
  return new HttpError(400, 'validation_error', message ?? `${field} is invalid.`);
}

/**
 * @param {Record<string, any>} body
 * @param {string} field
 * @param {string} [fallback]
 * @returns {string}
 */
function optionalStringField(body, field, fallback = '') {
  if (!body || !(field in body) || body[field] === undefined) return fallback;
  if (typeof body[field] !== 'string') {
    throw validationError(`${field} must be a string.`, field);
  }
  return body[field];
}

/**
 * @param {Record<string, any>} body
 * @param {string} field
 * @param {string | null} [fallback]
 * @returns {string | null}
 */
function optionalNullableStringField(body, field, fallback = null) {
  if (!body || !(field in body) || body[field] === undefined) return fallback;
  const value = body[field];
  if (value === null) return null;
  if (typeof value !== 'string') {
    throw validationError(`${field} must be a string or null.`, field);
  }
  return value;
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {boolean}
 */
function requireBooleanField(value, field) {
  if (typeof value !== 'boolean') {
    throw validationError(`${field} must be a boolean.`, field);
  }
  return value;
}

/**
 * @param {Record<string, any>} body
 * @param {string} field
 * @param {boolean} fallback
 * @returns {boolean}
 */
function booleanField(body, field, fallback) {
  if (!body || !(field in body) || body[field] === undefined) return fallback;
  return requireBooleanField(body[field], field);
}

/**
 * @param {unknown} value
 * @param {string} field
 * @returns {string}
 */
function httpUrlField(value, field) {
  if (typeof value !== 'string' || !value.trim()) {
    throw validationError(`${field} must be a non-empty string.`, field);
  }
  const url = value.trim();
  let parsed;
  try {
    parsed = new URL(url);
  } catch {
    throw validationError(`${field} must be a valid http(s) URL.`, field);
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw validationError(`${field} must use http or https.`, field);
  }
  return url;
}

/**
 * @param {string} value
 * @returns {string}
 */
function escapeRegExp(value) {
  return value.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
}

/**
 * @param {string} raw
 * @returns {number}
 */
function parseId(raw) {
  const id = Number(raw);
  if (!Number.isSafeInteger(id) || id < 1) {
    throw validationError('id must be a positive integer.', 'id');
  }
  return id;
}

/**
 * @param {string} raw
 * @returns {string}
 */
function decodePathParam(raw) {
  try {
    return decodeURIComponent(raw);
  } catch {
    throw validationError('URL path parameter is malformed.', 'path');
  }
}

/**
 * @param {string | null} raw
 * @param {string} field
 * @param {number} fallback
 * @param {{ min: number, max: number }} bounds
 * @returns {number}
 */
function queryInteger(raw, field, fallback, bounds) {
  if (raw === null || raw === '') return fallback;
  if (!/^\d+$/.test(raw)) {
    throw validationError(`${field} must be an integer.`, field);
  }
  const value = Number(raw);
  if (!Number.isSafeInteger(value) || value < bounds.min || value > bounds.max) {
    throw validationError(`${field} must be between ${bounds.min} and ${bounds.max}.`, field);
  }
  return value;
}

/**
 * @param {unknown} error
 * @returns {unknown}
 */
function mapAdminError(error) {
  if (error instanceof HttpError) return error;
  if (error && typeof error === 'object') {
    const message = typeof error.message === 'string' ? error.message : 'Validation failed.';
    if (/UNIQUE constraint failed/i.test(message)) {
      if (message.includes('viewer_overrides')) {
        return new HttpError(409, 'conflict', 'A viewer override with that username already exists.');
      }
      return new HttpError(409, 'conflict', 'A record with those values already exists.');
    }
    if (error instanceof RepositoryValidationError) {
      return new HttpError(400, 'validation_error', message);
    }
    if (/CHECK constraint failed|NOT NULL constraint failed/i.test(message)) {
      return new HttpError(400, 'validation_error', message);
    }
  }
  return error;
}

/**
 * Run a synchronous database mutation in a transaction so cross-table
 * validation failures roll the change back cleanly.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {() => any} callback
 */
function withTransaction(db, callback) {
  db.exec('BEGIN IMMEDIATE;');
  try {
    const result = callback();
    db.exec('COMMIT;');
    return result;
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Preserve the original error.
    }
    throw error;
  }
}

/**
 * Wrap an admin handler so responses use the standard envelope and repository
 * validation errors become clear 400/409 JSON responses.
 *
 * @param {(context: Record<string, any>) => Promise<any> | any} handler
 */
function withAdminErrors(handler) {
  return async (context) => {
    try {
      const outcome = await handler(context);
      if (outcome !== undefined) {
        const httpStatus = outcome.httpStatus ?? 200;
        const { httpStatus: _httpStatus, ...payload } = outcome;
        sendJsonResponse(context.res, httpStatus, {
          ok: true,
          ...payload,
          requestId: context.requestId,
        });
      }
    } catch (error) {
      throw mapAdminError(error);
    }
  };
}

/**
 * @param {{ path: string, file: string, contentType: string }} asset
 */
function createStaticAssetRoute(asset) {
  return {
    method: 'GET',
    path: asset.path,
    auth: 'none',
    parseJson: false,
    handler({ res }) {
      let content;
      try {
        content = readFileSync(join(ADMIN_PUBLIC_DIR, asset.file));
      } catch {
        throw new HttpError(404, 'not_found', 'Not found.');
      }
      res.statusCode = 200;
      res.setHeader('Content-Type', asset.contentType);
      res.setHeader('Cache-Control', 'no-store');
      res.setHeader('Content-Length', content.length);
      res.end(content);
    },
  };
}

/**
 * Build the standard collection/item CRUD routes for a resource.
 *
 * @param {{
 *   collection: string,
 *   label: string,
 *   listKey: string,
 *   itemKey: string,
 *   keyPattern: string,
 *   parseKey: (raw: string) => any,
 *   list: (db: import('node:sqlite').DatabaseSync, context: Record<string, any>) => any,
 *   get: (db: import('node:sqlite').DatabaseSync, key: any) => any,
 *   create: (db: import('node:sqlite').DatabaseSync, body: Record<string, any>) => any,
 *   update: (db: import('node:sqlite').DatabaseSync, key: any, body: Record<string, any>) => any,
 *   remove: (db: import('node:sqlite').DatabaseSync, key: any) => boolean,
 * }} spec
 */
function createCrudRoutes(spec) {
  const itemPattern = new RegExp(`^${escapeRegExp(spec.collection)}/${spec.keyPattern}$`);
  const routes = [
    {
      method: 'GET',
      path: spec.collection,
      auth: 'admin',
      parseJson: false,
      handler: withAdminErrors((context) => ({
        [spec.listKey]: spec.list(context.db, context),
      })),
    },
    {
      method: 'POST',
      path: spec.collection,
      auth: 'admin',
      parseJson: true,
      handler: withAdminErrors((context) => {
        const item = spec.create(context.db, context.body ?? {});
        if (!item) throw new HttpError(400, 'validation_error', `${spec.label} could not be created.`);
        return { httpStatus: 201, [spec.itemKey]: item };
      }),
    },
    {
      method: 'GET',
      pattern: itemPattern,
      auth: 'admin',
      parseJson: false,
      handler: withAdminErrors((context) => {
        const key = spec.parseKey(context.params[0]);
        const item = spec.get(context.db, key);
        if (!item) throw new HttpError(404, 'not_found', `${spec.label} not found.`);
        return { [spec.itemKey]: item };
      }),
    },
    {
      method: 'PUT',
      pattern: itemPattern,
      auth: 'admin',
      parseJson: true,
      handler: withAdminErrors((context) => {
        const key = spec.parseKey(context.params[0]);
        const item = spec.update(context.db, key, context.body ?? {});
        if (!item) throw new HttpError(404, 'not_found', `${spec.label} not found.`);
        return { [spec.itemKey]: item };
      }),
    },
    {
      method: 'DELETE',
      pattern: itemPattern,
      auth: 'admin',
      parseJson: false,
      handler: withAdminErrors((context) => {
        const key = spec.parseKey(context.params[0]);
        const deleted = spec.remove(context.db, key);
        if (!deleted) throw new HttpError(404, 'not_found', `${spec.label} not found.`);
        return { deleted: true };
      }),
    },
  ];
  return routes;
}

const loreSpec = {
  collection: '/api/admin/lore',
  label: 'Lore',
  listKey: 'lore',
  itemKey: 'lore',
  keyPattern: '(\\d+)',
  parseKey: parseId,
  list(db) {
    return listLore(db);
  },
  get(db, id) {
    return getLore(db, id);
  },
  create(db, body) {
    return createLore(db, {
      kind: body.kind,
      keyword: optionalStringField(body, 'keyword', ''),
      content: body.content,
      enabled: body.enabled,
      priority: body.priority,
      alwaysInclude: body.alwaysInclude,
    });
  },
  update(db, id, body) {
    const patch = {};
    if ('kind' in body) patch.kind = body.kind;
    if ('keyword' in body) patch.keyword = optionalStringField(body, 'keyword', '');
    if ('content' in body) patch.content = body.content;
    if ('enabled' in body) patch.enabled = body.enabled;
    if ('priority' in body) patch.priority = body.priority;
    if ('alwaysInclude' in body) patch.alwaysInclude = body.alwaysInclude;
    return updateLore(db, id, patch);
  },
  remove(db, id) {
    return deleteLore(db, id);
  },
};

const viewerOverrideSpec = {
  collection: '/api/admin/viewer-overrides',
  label: 'Viewer override',
  listKey: 'viewerOverrides',
  itemKey: 'viewerOverride',
  keyPattern: '(\\d+)',
  parseKey: parseId,
  list(db) {
    return listViewerOverrides(db);
  },
  get(db, id) {
    return listViewerOverrides(db).find((item) => item.id === id) ?? null;
  },
  create(db, body) {
    return createViewerOverride(db, {
      username: body.username,
      userId: optionalNullableStringField(body, 'userId', null),
      tonePrompt: body.tonePrompt,
      notes: optionalStringField(body, 'notes', ''),
      enabled: body.enabled,
    });
  },
  update(db, id, body) {
    const existing = listViewerOverrides(db).find((item) => item.id === id);
    if (!existing) return null;
    const patch = {};
    if ('username' in body) patch.username = body.username;
    if ('userId' in body) patch.userId = optionalNullableStringField(body, 'userId', null);
    if ('tonePrompt' in body) patch.tonePrompt = body.tonePrompt;
    if ('notes' in body) patch.notes = optionalStringField(body, 'notes', '');
    if ('enabled' in body) patch.enabled = body.enabled;
    return updateViewerOverride(db, id, patch);
  },
  remove(db, id) {
    return deleteViewerOverride(db, id);
  },
};

const endpointRuleSpec = {
  collection: '/api/admin/endpoint-rules',
  label: 'Endpoint rule',
  listKey: 'endpointRules',
  itemKey: 'endpointRule',
  keyPattern: '(\\d+)',
  parseKey: parseId,
  list(db) {
    return listEndpointRules(db);
  },
  get(db, id) {
    return listEndpointRules(db).find((item) => item.id === id) ?? null;
  },
  create(db, body) {
    return createEndpointRule(db, {
      endpoint: body.endpoint,
      title: body.title,
      instruction: body.instruction,
      enabled: body.enabled,
      priority: body.priority,
    });
  },
  update(db, id, body) {
    const patch = {};
    if ('endpoint' in body) patch.endpoint = body.endpoint;
    if ('title' in body) patch.title = body.title;
    if ('instruction' in body) patch.instruction = body.instruction;
    if ('enabled' in body) patch.enabled = body.enabled;
    if ('priority' in body) patch.priority = body.priority;
    return updateEndpointRule(db, id, patch);
  },
  remove(db, id) {
    return deleteEndpointRule(db, id);
  },
};

const templateSpec = {
  collection: '/api/admin/templates',
  label: 'Template',
  listKey: 'templates',
  itemKey: 'template',
  keyPattern: '(\\d+)',
  parseKey: parseId,
  list(db, context) {
    const endpointRaw = context.url.searchParams.get('endpoint');
    const endpoint = endpointRaw && endpointRaw.trim() ? endpointRaw.trim() : null;
    return listTemplates(db, { endpoint, purpose: 'fallback' });
  },
  get(db, id) {
    return listTemplates(db, { endpoint: null, purpose: 'fallback' }).find((item) => item.id === id) ?? null;
  },
  create(db, body) {
    if (body.purpose !== undefined && body.purpose !== 'fallback') {
      throw validationError('template.purpose must be "fallback".', 'purpose');
    }
    const endpoint = requireVisibleString(body.endpoint, 'template.endpoint');
    return createTemplate(db, {
      endpoint,
      purpose: 'fallback',
      content: body.content,
      enabled: body.enabled,
      priority: body.priority,
    });
  },
  update(db, id, body) {
    if ('purpose' in body && body.purpose !== 'fallback') {
      throw validationError('template.purpose must be "fallback".', 'purpose');
    }
    const existing = listTemplates(db, { endpoint: null, purpose: 'fallback' }).find((item) => item.id === id);
    if (!existing) return null;
    const patch = {};
    if ('endpoint' in body) patch.endpoint = requireVisibleString(body.endpoint, 'template.endpoint');
    if ('content' in body) patch.content = body.content;
    if ('enabled' in body) patch.enabled = body.enabled;
    if ('priority' in body) patch.priority = body.priority;
    return updateTemplate(db, id, patch);
  },
  remove(db, id) {
    return deleteTemplate(db, id);
  },
};

const requiredMentionSpec = {
  collection: '/api/admin/required-mentions',
  label: 'Required mention',
  listKey: 'requiredMentions',
  itemKey: 'requiredMention',
  keyPattern: '(\\d+)',
  parseKey: parseId,
  list(db) {
    return listRequiredMentions(db);
  },
  get(db, id) {
    return listRequiredMentions(db).find((item) => item.id === id) ?? null;
  },
  create(db, body) {
    const endpoint = requireVisibleString(body.endpoint, 'requiredMention.endpoint');
    const label = requireVisibleString(body.label, 'requiredMention.label');
    const needle = requireVisibleString(body.needle, 'requiredMention.needle');
    const enabled = booleanField(body, 'enabled', true);
    if (enabled) assertMentionInEnabledFallbackTemplates(db, endpoint, needle);
    return createRequiredMention(db, { endpoint, label, needle, enabled });
  },
  update(db, id, body) {
    const existing = listRequiredMentions(db).find((item) => item.id === id);
    if (!existing) return null;
    const patch = {};
    if ('endpoint' in body) patch.endpoint = requireVisibleString(body.endpoint, 'requiredMention.endpoint');
    if ('label' in body) patch.label = requireVisibleString(body.label, 'requiredMention.label');
    if ('needle' in body) patch.needle = requireVisibleString(body.needle, 'requiredMention.needle');
    if ('enabled' in body) patch.enabled = requireBooleanField(body.enabled, 'requiredMention.enabled');
    const nextEndpoint = patch.endpoint ?? existing.endpoint;
    const nextNeedle = patch.needle ?? existing.needle;
    const nextEnabled = patch.enabled ?? existing.enabled;
    if (nextEnabled) assertMentionInEnabledFallbackTemplates(db, nextEndpoint, nextNeedle);
    return updateRequiredMention(db, id, patch);
  },
  remove(db, id) {
    return deleteRequiredMention(db, id);
  },
};

const autochatTopicSpec = {
  collection: '/api/admin/autochat-topics',
  label: 'Autochat topic',
  listKey: 'autochatTopics',
  itemKey: 'autochatTopic',
  keyPattern: '(\\d+)',
  parseKey: parseId,
  list(db) {
    return listAutochatTopics(db);
  },
  get(db, id) {
    return getAutochatTopic(db, id);
  },
  create(db, body) {
    return createAutochatTopic(db, {
      title: body.title,
      facts: body.facts,
      mustInclude: body.mustInclude,
      fallbackText: body.fallbackText,
      enabled: body.enabled,
      weight: body.weight,
      cooldownMinutes: body.cooldownMinutes,
      lastUsedAt: optionalNullableStringField(body, 'lastUsedAt', null),
    });
  },
  update(db, id, body) {
    if (!getAutochatTopic(db, id)) return null;
    const patch = {};
    if ('title' in body) patch.title = body.title;
    if ('facts' in body) patch.facts = body.facts;
    if ('mustInclude' in body) patch.mustInclude = body.mustInclude;
    if ('fallbackText' in body) patch.fallbackText = body.fallbackText;
    if ('enabled' in body) patch.enabled = body.enabled;
    if ('weight' in body) patch.weight = body.weight;
    if ('cooldownMinutes' in body) patch.cooldownMinutes = body.cooldownMinutes;
    if ('lastUsedAt' in body) patch.lastUsedAt = optionalNullableStringField(body, 'lastUsedAt', null);
    return updateAutochatTopic(db, id, patch);
  },
  remove(db, id) {
    return deleteAutochatTopic(db, id);
  },
};

const globalLinkSpec = {
  collection: '/api/admin/global-links',
  label: 'Global link',
  listKey: 'globalLinks',
  itemKey: 'globalLink',
  keyPattern: '(\\d+)',
  parseKey: parseId,
  list(db) {
    return listGlobalLinks(db);
  },
  get(db, id) {
    return listGlobalLinks(db).find((item) => item.id === id) ?? null;
  },
  create(db, body) {
    const label = requireVisibleString(body.label, 'globalLink.label');
    return createGlobalLink(db, {
      label,
      url: httpUrlField(body.url, 'globalLink.url'),
      enabled: body.enabled,
    });
  },
  update(db, id, body) {
    const existing = listGlobalLinks(db).find((item) => item.id === id);
    if (!existing) return null;
    const patch = {};
    if ('label' in body) patch.label = requireVisibleString(body.label, 'globalLink.label');
    if ('url' in body) patch.url = httpUrlField(body.url, 'globalLink.url');
    if ('enabled' in body) patch.enabled = requireBooleanField(body.enabled, 'globalLink.enabled');
    return withTransaction(db, () => {
      const updated = updateGlobalLink(db, id, patch);
      assertAutochatTopicsRemainValid(db);
      return updated;
    });
  },
  remove(db, id) {
    return withTransaction(db, () => {
      const deleted = deleteGlobalLink(db, id);
      if (deleted) assertAutochatTopicsRemainValid(db);
      return deleted;
    });
  },
};

const endpointConfigSpec = {
  collection: '/api/admin/endpoint-configs',
  label: 'Endpoint config',
  listKey: 'endpointConfigs',
  itemKey: 'endpointConfig',
  keyPattern: '([^/]+)',
  parseKey(raw) {
    const endpoint = decodePathParam(raw);
    if (!hasVisibleText(endpoint) || endpoint.trim() !== endpoint) {
      throw validationError('Endpoint name is invalid.', 'endpoint');
    }
    return endpoint;
  },
  list(db) {
    return listEndpointConfigs(db);
  },
  get(db, endpoint) {
    return getEndpointConfig(db, endpoint);
  },
  create(db, body) {
    const endpoint = requireVisibleString(body.endpoint, 'endpointConfig.endpoint');
    const maxChars = requireInteger(body.maxChars, 'endpointConfig.maxChars', { min: 1, max: 1000000 });
    const enabled = body.enabled === undefined ? true : requireBooleanField(body.enabled, 'endpointConfig.enabled');
    assertEndpointConfigCompatible(db, endpoint, maxChars);
    return upsertEndpointConfig(db, { endpoint, enabled, maxChars });
  },
  update(db, endpoint, body) {
    const existing = getEndpointConfig(db, endpoint);
    if (!existing) return null;
    const maxChars = 'maxChars' in body
      ? requireInteger(body.maxChars, 'endpointConfig.maxChars', { min: 1, max: 1000000 })
      : existing.maxChars;
    const enabled = 'enabled' in body
      ? requireBooleanField(body.enabled, 'endpointConfig.enabled')
      : existing.enabled;
    assertEndpointConfigCompatible(db, endpoint, maxChars);
    return upsertEndpointConfig(db, { endpoint, enabled, maxChars });
  },
  remove(db, endpoint) {
    return deleteEndpointConfig(db, endpoint);
  },
};

/**
 * @returns {Array<Record<string, any>>}
 */
export function createAdminRoutes() {
  const routes = [];

  for (const asset of STATIC_ASSETS) {
    routes.push(createStaticAssetRoute(asset));
  }

  routes.push({
    method: 'GET',
    path: '/api/admin/health',
    auth: 'admin',
    parseJson: false,
    handler: withAdminErrors(({ db, config }) => {
      const health = buildHealthResponse(db, config);
      return {
        status: health.body.status,
        ready: health.body.ready,
        checks: health.body.checks,
      };
    }),
  });

  const adminLogsHandler = withAdminErrors(({ db, url }) => {
    const endpointRaw = url.searchParams.get('endpoint');
    const endpoint = endpointRaw && endpointRaw.trim() ? endpointRaw.trim() : null;
    const limit = queryInteger(url.searchParams.get('limit'), 'limit', 50, { min: 1, max: 200 });
    const offset = queryInteger(url.searchParams.get('offset'), 'offset', 0, { min: 0, max: 1000000 });
    const rows = listGenerationLogs(db, { endpoint, limit: limit + 1, offset });
    const hasMore = rows.length > limit;
    return {
      logs: hasMore ? rows.slice(0, limit) : rows,
      pagination: { limit, offset, hasMore },
    };
  });
  routes.push({
    method: 'GET',
    path: '/api/admin/logs',
    auth: 'admin',
    parseJson: false,
    handler: adminLogsHandler,
  });
  routes.push({
    method: 'GET',
    path: '/api/admin/generation-logs',
    auth: 'admin',
    parseJson: false,
    handler: adminLogsHandler,
  });

  // Character is a singleton resource.
  routes.push({
    method: 'GET',
    path: '/api/admin/character',
    auth: 'admin',
    parseJson: false,
    handler: withAdminErrors(({ db }) => ({ character: getCharacter(db) })),
  });
  const saveCharacter = withAdminErrors(({ db, body }) => {
    const styleRules = optionalStringField(body ?? {}, 'styleRules', '');
    const character = upsertCharacter(db, {
      name: body?.name,
      corePrompt: body?.corePrompt,
      language: body?.language,
      styleRules,
    });
    return { character };
  });
  routes.push({
    method: 'PUT',
    path: '/api/admin/character',
    auth: 'admin',
    parseJson: true,
    handler: saveCharacter,
  });
  routes.push({
    method: 'POST',
    path: '/api/admin/character',
    auth: 'admin',
    parseJson: true,
    handler: saveCharacter,
  });
  routes.push({
    method: 'DELETE',
    path: '/api/admin/character',
    auth: 'admin',
    parseJson: false,
    handler: withAdminErrors(({ db }) => {
      if (!deleteCharacter(db)) {
        throw new HttpError(404, 'not_found', 'Character is not configured.');
      }
      return { deleted: true };
    }),
  });

  for (const spec of [
    loreSpec,
    viewerOverrideSpec,
    endpointRuleSpec,
    templateSpec,
    requiredMentionSpec,
    autochatTopicSpec,
    globalLinkSpec,
    endpointConfigSpec,
  ]) {
    routes.push(...createCrudRoutes(spec));
  }

  routes.push({
    method: 'GET',
    path: '/api/admin/settings',
    auth: 'admin',
    parseJson: false,
    handler: withAdminErrors(({ db }) => {
      const settings = {};
      const defaults = {};
      const limits = {};
      for (const [key, spec] of Object.entries(SETTINGS_SPEC)) {
        settings[key] = getNumberSetting(db, key, {
          fallback: spec.defaultValue,
          min: spec.min,
          max: spec.max,
        });
        defaults[key] = spec.defaultValue;
        limits[key] = { min: spec.min, max: spec.max };
      }
      return {
        settings,
        defaults,
        limits,
        whitelist: Object.keys(SETTINGS_SPEC),
      };
    }),
  });

  routes.push({
    method: 'PUT',
    path: '/api/admin/settings',
    auth: 'admin',
    parseJson: true,
    handler: withAdminErrors(({ db, body }) => {
      if (body && typeof body === 'object' && typeof body.key === 'string') {
        const value = assertValidSettingValue(body.key, body.value);
        setSetting(db, body.key, value);
        return { setting: { key: body.key, value } };
      }
      if (!body || typeof body !== 'object' || Array.isArray(body)) {
        throw validationError('Setting body must contain key/value fields or whitelisted key values.', 'settings');
      }
      const entries = Object.entries(body);
      if (entries.length === 0) {
        throw validationError('At least one setting key and value is required.', 'settings');
      }
      const validated = entries.map(([key, value]) => [key, assertValidSettingValue(key, value)]);
      for (const [key, value] of validated) setSetting(db, key, value);
      return { settings: Object.fromEntries(validated) };
    }),
  });

  const settingPattern = /^\/api\/admin\/settings\/([^/]+)$/;
  routes.push({
    method: 'GET',
    pattern: settingPattern,
    auth: 'admin',
    parseJson: false,
    handler: withAdminErrors(({ db, params }) => {
      const key = decodePathParam(params[0]);
      assertWhitelistedSettingKey(key);
      const spec = SETTINGS_SPEC[key];
      const value = getNumberSetting(db, key, {
        fallback: spec.defaultValue,
        min: spec.min,
        max: spec.max,
      });
      return {
        setting: {
          key,
          value,
          defaultValue: spec.defaultValue,
          min: spec.min,
          max: spec.max,
        },
      };
    }),
  });
  routes.push({
    method: 'PUT',
    pattern: settingPattern,
    auth: 'admin',
    parseJson: true,
    handler: withAdminErrors(({ db, params, body }) => {
      const key = decodePathParam(params[0]);
      const value = assertValidSettingValue(key, body?.value);
      setSetting(db, key, value);
      return { setting: { key, value } };
    }),
  });
  routes.push({
    method: 'DELETE',
    pattern: settingPattern,
    auth: 'admin',
    parseJson: false,
    handler: withAdminErrors(({ db, params }) => {
      const key = decodePathParam(params[0]);
      assertWhitelistedSettingKey(key);
      const deleted = deleteSetting(db, key);
      return { key, deleted };
    }),
  });

  return routes;
}
