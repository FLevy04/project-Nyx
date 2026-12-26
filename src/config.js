import { readFileSync } from 'node:fs';
import { isIP } from 'node:net';
import { dirname, isAbsolute, resolve } from 'node:path';
import { fileURLToPath } from 'node:url';

export const PROJECT_ROOT = resolve(dirname(fileURLToPath(import.meta.url)), '..');
export const DEFAULT_ENV_FILE = resolve(PROJECT_ROOT, '.env');

/**
 * Resolve a path from configuration relative to the project root.
 *
 * @param {string} value
 * @returns {string}
 */
export function resolveFromProjectRoot(value) {
  if (value === ':memory:' || isAbsolute(value)) return value;
  return resolve(PROJECT_ROOT, value);
}

/**
 * Error raised when deployment configuration is invalid.
 */
export class ConfigError extends Error {
  /**
   * @param {string} message
   */
  constructor(message) {
    super(message);
    this.name = 'ConfigError';
  }
}

/**
 * Parse dotenv-style file contents without mutating process.env.
 *
 * @param {string} content
 * @returns {Record<string, string>}
 */
export function parseEnvFile(content) {
  /** @type {Record<string, string>} */
  const result = {};
  const lines = content.split(/\r?\n/);

  for (let index = 0; index < lines.length; index += 1) {
    let line = lines[index].trim();
    if (!line || line.startsWith('#')) continue;
    if (line.startsWith('export ')) line = line.slice('export '.length).trim();

    const equalsIndex = line.indexOf('=');
    if (equalsIndex <= 0) {
      throw new ConfigError(`Invalid .env entry on line ${index + 1}: expected KEY=VALUE.`);
    }

    const key = line.slice(0, equalsIndex).trim();
    if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(key)) {
      throw new ConfigError(`Invalid .env key on line ${index + 1}.`);
    }

    let value = line.slice(equalsIndex + 1).trim();
    if (value.startsWith('"')) {
      if (!value.endsWith('"') || value.length < 2) {
        throw new ConfigError(`Unterminated quoted value for ${key}.`);
      }
      value = value.slice(1, -1)
        .replace(/\\n/g, '\n')
        .replace(/\\r/g, '\r')
        .replace(/\\t/g, '\t')
        .replace(/\\"/g, '"')
        .replace(/\\\\/g, '\\');
    } else if (value.startsWith("'")) {
      if (!value.endsWith("'") || value.length < 2) {
        throw new ConfigError(`Unterminated quoted value for ${key}.`);
      }
      value = value.slice(1, -1);
    } else {
      const commentIndex = value.search(/\s#/);
      if (commentIndex >= 0) value = value.slice(0, commentIndex).trim();
    }

    result[key] = value;
  }

  return result;
}

/**
 * Load an env file if present. Missing files are treated as empty.
 *
 * @param {string} filePath
 * @returns {Record<string, string>}
 */
export function loadEnvFile(filePath) {
  try {
    return parseEnvFile(readFileSync(filePath, 'utf8'));
  } catch (error) {
    if (error && typeof error === 'object' && 'code' in error && error.code === 'ENOENT') {
      return {};
    }
    if (error instanceof ConfigError) throw error;
    throw new ConfigError(`Unable to read environment file: ${filePath}`);
  }
}

/**
 * @param {string} value
 * @returns {boolean}
 */
function isLoopbackHost(value) {
  const host = value.toLowerCase();
  if (host === 'localhost' || host === '::1' || host === '[::1]') return true;
  if (host.endsWith('.localhost')) return true;
  if (isIP(host) === 4) return host.startsWith('127.');
  return false;
}

/**
 * Normalize a provider base URL or full chat-completions endpoint.
 *
 * @param {string} rawValue
 * @param {string} varName
 * @returns {{ baseUrl: string, endpointUrl: string }}
 */
export function normalizeProviderUrl(rawValue, varName) {
  let parsed;
  try {
    parsed = new URL(rawValue);
  } catch {
    throw new ConfigError(`${varName} must be a valid http(s) URL.`);
  }

  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    throw new ConfigError(`${varName} must use http or https.`);
  }
  if (parsed.username || parsed.password) {
    throw new ConfigError(`${varName} must not contain credentials.`);
  }
  if (parsed.search || parsed.hash) {
    throw new ConfigError(`${varName} must not contain a query string or fragment.`);
  }

  const trimmedPath = parsed.pathname.replace(/\/+$/, '');
  const endpointSuffix = '/chat/completions';
  let basePath = trimmedPath;
  let endpointPath;

  if (basePath.endsWith(endpointSuffix)) {
    endpointPath = basePath;
    basePath = basePath.slice(0, -endpointSuffix.length);
  } else {
    endpointPath = `${basePath}${endpointSuffix}`;
  }

  return {
    baseUrl: `${parsed.origin}${basePath}`,
    endpointUrl: `${parsed.origin}${endpointPath}`,
  };
}

/**
 * @param {string} rawValue
 * @param {string} name
 * @returns {number}
 */
function parseInteger(rawValue, name, { min, max }) {
  if (!/^[+-]?\d+$/.test(rawValue)) {
    throw new ConfigError(`${name} must be an integer.`);
  }
  const value = Number(rawValue);
  if (!Number.isSafeInteger(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be an integer between ${min} and ${max}.`);
  }
  return value;
}

/**
 * @param {string} rawValue
 * @param {string} name
 * @returns {number}
 */
function parseNumber(rawValue, name, { min, max }) {
  if (!/^[+-]?(?:\d+\.?\d*|\.\d+)$/.test(rawValue)) {
    throw new ConfigError(`${name} must be a number.`);
  }
  const value = Number(rawValue);
  if (!Number.isFinite(value) || value < min || value > max) {
    throw new ConfigError(`${name} must be a number between ${min} and ${max}.`);
  }
  return value;
}

/**
 * @param {string} rawValue
 * @param {string} name
 * @returns {string}
 */
function parseTokenParam(rawValue, name) {
  if (!/^[A-Za-z_][A-Za-z0-9_]*$/.test(rawValue)) {
    throw new ConfigError(`${name} must be a valid parameter name.`);
  }
  return rawValue;
}

/**
 * @param {string} rawValue
 * @param {string} name
 * @returns {string}
 */
function parseSecret(rawValue, name) {
  if (/[\r\n\0]/.test(rawValue)) {
    throw new ConfigError(`${name} must be a single-line value.`);
  }
  return rawValue;
}

/**
 * Load and validate configuration from an env file plus environment overrides.
 *
 * Missing LLM credentials or API_KEY on loopback do not throw; they are
 * reported through readiness flags so the process can start degraded.
 *
 * @param {{
 *   env?: Record<string, string | undefined>,
 *   envFile?: string | null,
 * }} [options]
 */
export function loadConfig(options = {}) {
  const { env = process.env } = options;
  const envFile = options.envFile === undefined ? DEFAULT_ENV_FILE : options.envFile;
  const resolvedEnvFile = envFile === null
    ? null
    : (isAbsolute(envFile) ? envFile : resolve(PROJECT_ROOT, envFile));
  const fileValues = resolvedEnvFile === null ? {} : loadEnvFile(resolvedEnvFile);
  /** @type {Record<string, string>} */
  const merged = { ...fileValues };

  for (const [key, value] of Object.entries(env)) {
    if (value !== undefined) merged[key] = String(value);
  }

  /**
   * @param {string} name
   * @returns {string}
   */
  const read = (name) => (merged[name] ?? '').trim();

  const host = read('HOST');
  if (!host) throw new ConfigError('HOST is required.');
  if (/[\s/]/.test(host)) throw new ConfigError('HOST must be a hostname or IP address without spaces.');

  const rawPort = read('PORT');
  if (!rawPort) throw new ConfigError('PORT is required.');
  const port = parseInteger(rawPort, 'PORT', { min: 1, max: 65535 });

  const rawDbPath = read('DB_PATH');
  if (!rawDbPath) throw new ConfigError('DB_PATH is required.');
  const dbPath = resolveFromProjectRoot(rawDbPath);

  const apiKey = parseSecret(read('API_KEY'), 'API_KEY');
  const adminToken = parseSecret(read('ADMIN_TOKEN'), 'ADMIN_TOKEN');

  if (!isLoopbackHost(host) && !apiKey) {
    throw new ConfigError('API_KEY is required when HOST is not a loopback address.');
  }

  const rawBaseUrl = read('LLM_BASE_URL');
  const normalizedPrimaryUrl = rawBaseUrl ? normalizeProviderUrl(rawBaseUrl, 'LLM_BASE_URL') : null;
  const primaryApiKey = parseSecret(read('LLM_API_KEY'), 'LLM_API_KEY');
  const primaryModel = read('LLM_MODEL');

  const primaryTokenParam = read('LLM_TOKEN_PARAM') || 'max_tokens';
  parseTokenParam(primaryTokenParam, 'LLM_TOKEN_PARAM');

  const maxOutputTokensRaw = read('LLM_MAX_OUTPUT_TOKENS') || '400';
  const temperatureRaw = read('LLM_TEMPERATURE') || '0.7';
  const attemptTimeoutRaw = read('LLM_ATTEMPT_TIMEOUT_MS') || '6000';
  const totalBudgetRaw = read('LLM_TOTAL_BUDGET_MS') || '10000';
  const requestDeadlineRaw = read('REQUEST_DEADLINE_MS') || '11000';

  const maxOutputTokens = parseInteger(maxOutputTokensRaw, 'LLM_MAX_OUTPUT_TOKENS', { min: 1, max: 100000 });
  const temperature = parseNumber(temperatureRaw, 'LLM_TEMPERATURE', { min: 0, max: 2 });
  const attemptTimeoutMs = parseInteger(attemptTimeoutRaw, 'LLM_ATTEMPT_TIMEOUT_MS', { min: 1, max: 600000 });
  const totalBudgetMs = parseInteger(totalBudgetRaw, 'LLM_TOTAL_BUDGET_MS', { min: 1, max: 600000 });
  const requestDeadlineMs = parseInteger(requestDeadlineRaw, 'REQUEST_DEADLINE_MS', { min: 1, max: 600000 });

  if (attemptTimeoutMs > totalBudgetMs) {
    throw new ConfigError('LLM_ATTEMPT_TIMEOUT_MS must not exceed LLM_TOTAL_BUDGET_MS.');
  }
  if (totalBudgetMs > requestDeadlineMs) {
    throw new ConfigError('LLM_TOTAL_BUDGET_MS must not exceed REQUEST_DEADLINE_MS.');
  }

  const fallbackBaseRaw = read('LLM_FALLBACK_BASE_URL');
  const fallbackApiKey = parseSecret(read('LLM_FALLBACK_API_KEY'), 'LLM_FALLBACK_API_KEY');
  const fallbackModel = read('LLM_FALLBACK_MODEL');
  const fallbackTokenParamRaw = read('LLM_FALLBACK_TOKEN_PARAM');
  const fallbackConfiguredInput = Boolean(
    fallbackBaseRaw || fallbackApiKey || fallbackModel,
  );

  /** @type {null | { baseUrl: string, endpointUrl: string, apiKey: string, model: string, tokenParam: string }} */
  let llmFallback = null;
  if (fallbackConfiguredInput) {
    if (!fallbackBaseRaw) {
      throw new ConfigError('LLM_FALLBACK_BASE_URL is required when fallback provider settings are present.');
    }
    const normalizedFallbackUrl = normalizeProviderUrl(fallbackBaseRaw, 'LLM_FALLBACK_BASE_URL');
    if (!fallbackApiKey) {
      throw new ConfigError('LLM_FALLBACK_API_KEY is required when fallback provider settings are present.');
    }
    if (!fallbackModel) {
      throw new ConfigError('LLM_FALLBACK_MODEL is required when fallback provider settings are present.');
    }
    const fallbackTokenParam = fallbackTokenParamRaw || 'max_tokens';
    parseTokenParam(fallbackTokenParam, 'LLM_FALLBACK_TOKEN_PARAM');
    llmFallback = {
      baseUrl: normalizedFallbackUrl.baseUrl,
      endpointUrl: normalizedFallbackUrl.endpointUrl,
      apiKey: fallbackApiKey,
      model: fallbackModel,
      tokenParam: fallbackTokenParam,
    };
  }

  const config = {
    host,
    port,
    dbPath,
    apiKey,
    adminToken,
    llmPrimary: {
      baseUrl: normalizedPrimaryUrl ? normalizedPrimaryUrl.baseUrl : null,
      endpointUrl: normalizedPrimaryUrl ? normalizedPrimaryUrl.endpointUrl : null,
      apiKey: primaryApiKey,
      model: primaryModel,
      tokenParam: primaryTokenParam,
      maxOutputTokens,
      temperature,
      attemptTimeoutMs,
      totalBudgetMs,
    },
    llmFallback,
    requestDeadlineMs,
  };

  const flags = {
    apiKeyConfigured: Boolean(config.apiKey),
    adminEnabled: Boolean(config.adminToken),
    llmPrimaryConfigured: Boolean(
      config.llmPrimary.baseUrl && config.llmPrimary.apiKey && config.llmPrimary.model,
    ),
    llmFallbackConfigured: Boolean(
      config.llmFallback
      && config.llmFallback.baseUrl
      && config.llmFallback.apiKey
      && config.llmFallback.model,
    ),
  };

  return {
    ...config,
    ...flags,
  };
}

/**
 * Collect configured secret values for log redaction.
 *
 * @param {ReturnType<typeof loadConfig>} config
 * @returns {string[]}
 */
export function collectSecrets(config) {
  return [
    config.apiKey,
    config.adminToken,
    config.llmPrimary?.apiKey,
    config.llmFallback?.apiKey,
  ].filter((value) => typeof value === 'string' && value.length > 0);
}
