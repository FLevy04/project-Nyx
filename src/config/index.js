'use strict';

const fs = require('node:fs');
const path = require('node:path');

const DEFAULTS_PATH = path.join(__dirname, 'default.json');

function parseEnvFile(content) {
  const result = {};
  for (const rawLine of content.split(/\r?\n/)) {
    const line = rawLine.trim();
    if (!line || line.startsWith('#')) continue;
    const eq = line.indexOf('=');
    if (eq <= 0) continue;
    const key = line.slice(0, eq).trim();
    let value = line.slice(eq + 1).trim();
    if (
      (value.startsWith('"') && value.endsWith('"')) ||
      (value.startsWith("'") && value.endsWith("'"))
    ) {
      value = value.slice(1, -1);
    }
    result[key] = value;
  }
  return result;
}

function loadEnvFile(envFilePath, target = {}) {
  if (!envFilePath || !fs.existsSync(envFilePath)) return target;
  const parsed = parseEnvFile(fs.readFileSync(envFilePath, 'utf8'));
  for (const [key, value] of Object.entries(parsed)) {
    if (!(key in target)) target[key] = value;
  }
  return target;
}

function parseInteger(value, name, min, max) {
  const num = Number(value);
  if (!Number.isInteger(num) || num < min || num > max) {
    throw new Error(`Invalid ${name}: expected integer between ${min} and ${max}`);
  }
  return num;
}

function parseBoolean(value, name) {
  const normalized = String(value).trim().toLowerCase();
  if (['1', 'true', 'yes', 'on'].includes(normalized)) return true;
  if (['0', 'false', 'no', 'off', ''].includes(normalized)) return false;
  throw new Error(`Invalid ${name}: expected boolean`);
}

function validate(config) {
  parseInteger(config.phase, 'phase', 0, 10);
  if (!config.server.host || typeof config.server.host !== 'string') {
    throw new Error('Invalid server.host');
  }
  parseInteger(config.server.port, 'server.port', 1, 65535);
  parseInteger(config.server.maxBodyBytes, 'server.maxBodyBytes', 1024, 10485760);
  parseInteger(config.server.shutdownTimeoutMs, 'server.shutdownTimeoutMs', 0, 60000);
  parseInteger(config.db.schemaVersion, 'db.schemaVersion', 1, 1000000);
  if (!config.db.path || typeof config.db.path !== 'string') {
    throw new Error('Invalid db.path');
  }
  parseInteger(config.chat.maxChars, 'chat.maxChars', 1, 10000);
  parseInteger(config.reactive.cooldownMs, 'reactive.cooldownMs', 0, 3600000);
  parseInteger(config.reactive.maxKnowledgeChunks, 'reactive.maxKnowledgeChunks', 0, 20);
  parseInteger(config.reactive.maxTokens, 'reactive.maxTokens', 1, 2000);
  parseInteger(config.reactive.timeoutMs, 'reactive.timeoutMs', 100, 60000);
  if (typeof config.reactive.temperature !== 'number' ||
      config.reactive.temperature < 0 || config.reactive.temperature > 2) {
    throw new Error('Invalid reactive.temperature: expected number between 0 and 2');
  }
  parseInteger(config.snapshot.windowMs, 'snapshot.windowMs', 1000, 3600000);
  parseInteger(config.snapshot.maxChatMessages, 'snapshot.maxChatMessages', 0, 100);
  parseInteger(config.snapshot.maxEvents, 'snapshot.maxEvents', 0, 100);
  parseInteger(config.snapshot.maxMessageChars, 'snapshot.maxMessageChars', 20, 1000);
  parseInteger(config.snapshot.maxPayloadChars, 'snapshot.maxPayloadChars', 20, 2000);
  parseInteger(config.snapshot.pinnedUserMessages, 'snapshot.pinnedUserMessages', 0, 20);
  parseInteger(config.snapshot.pinnedUserEvents, 'snapshot.pinnedUserEvents', 0, 10);
  if (typeof config.snapshot.selfLabel !== 'string' ||
      !config.snapshot.selfLabel.trim() || config.snapshot.selfLabel.trim().length > 32) {
    throw new Error('Invalid snapshot.selfLabel: expected non-empty string of at most 32 chars');
  }
  parseInteger(config.greeting.cooldownMs, 'greeting.cooldownMs', 0, 3600000);
  if (!Array.isArray(config.greeting.loyalStatuses) || !config.greeting.loyalStatuses.length ||
      config.greeting.loyalStatuses.some((s) => typeof s !== 'string' || !s.trim())) {
    throw new Error('Invalid greeting.loyalStatuses: expected non-empty array of strings');
  }
  if (!Array.isArray(config.greeting.newViewerTemplates) || !config.greeting.newViewerTemplates.length ||
      config.greeting.newViewerTemplates.some((t) => typeof t !== 'string' || !t.trim())) {
    throw new Error('Invalid greeting.newViewerTemplates: expected non-empty array of strings');
  }
  if (typeof config.greeting.loyalPrompt !== 'string' || !config.greeting.loyalPrompt.trim()) {
    throw new Error('Invalid greeting.loyalPrompt: expected non-empty string');
  }
  parseInteger(config.proactive.cooldownMs, 'proactive.cooldownMs', 0, 3600000);
  parseInteger(config.proactive.maxCooldownMs, 'proactive.maxCooldownMs', 0, 3600000);
  if (config.proactive.maxCooldownMs < config.proactive.cooldownMs) {
    throw new Error('Invalid proactive.maxCooldownMs: must be >= proactive.cooldownMs');
  }
  parseInteger(config.proactive.minActivityEvents, 'proactive.minActivityEvents', 1, 100);
  parseInteger(config.proactive.minChatMessages, 'proactive.minChatMessages', 1, 200);
  parseInteger(config.proactive.idleThresholdMs, 'proactive.idleThresholdMs', 1000, 3600000);
  parseInteger(config.proactive.maxTokens, 'proactive.maxTokens', 1, 500);
  parseInteger(config.proactive.timeoutMs, 'proactive.timeoutMs', 100, 60000);
  parseInteger(config.overlay.durationMs, 'overlay.durationMs', 0, 60000);
  parseInteger(config.overlay.maxExpressions, 'overlay.maxExpressions', 0, 10);
  if (typeof config.overlay.target !== 'string' ||
      !config.overlay.target.trim() || config.overlay.target.trim().length > 64) {
    throw new Error('Invalid overlay.target: expected non-empty string of at most 64 chars');
  }
  parseInteger(config.admin.port, 'admin.port', 1, 65535);
  if (config.admin.enabled && config.admin.port === config.server.port) {
    throw new Error('Invalid ADMIN_PORT: must differ from PORT');
  }
  if (!Array.isArray(config.modes) || config.modes.length === 0) {
    throw new Error('Invalid modes: expected non-empty array');
  }
  if (!Array.isArray(config.eventTypes) || config.eventTypes.length === 0) {
    throw new Error('Invalid eventTypes: expected non-empty array');
  }
  if (!['debug', 'info', 'warn', 'error'].includes(config.logLevel)) {
    throw new Error(`Invalid logLevel: ${config.logLevel}`);
  }
}

function loadConfig(options = {}) {
  const cwd = options.cwd || process.cwd();
  const env = Object.assign({}, loadEnvFile(options.envFile || path.join(cwd, '.env')), options.env || process.env);
  const defaults = JSON.parse(fs.readFileSync(DEFAULTS_PATH, 'utf8'));

  const config = {
    phase: defaults.phase,
    server: Object.assign({}, defaults.server),
    db: Object.assign({}, defaults.db),
    chat: Object.assign({}, defaults.chat),
    reactive: Object.assign({}, defaults.reactive),
    snapshot: Object.assign({}, defaults.snapshot),
    greeting: Object.assign({}, defaults.greeting),
    proactive: Object.assign({}, defaults.proactive),
    overlay: Object.assign({}, defaults.overlay),
    modes: defaults.modes.slice(),
    eventTypes: defaults.eventTypes.slice(),
    providers: Object.assign({}, defaults.providers),
    admin: Object.assign({}, defaults.admin),
    logLevel: defaults.logLevel,
    auth: { token: env.BACKEND_TOKEN || '' },
    providerSettings: {
      quality: {
        apiKey: env.GROQ_API_KEY || '',
        model: env.GROQ_MODEL || '',
        baseUrl: env.GROQ_BASE_URL || defaults.providers.groqBaseUrl
      },
      cheap: {
        apiKey: env.DOMESTIC_API_KEY || '',
        baseUrl: (env.DOMESTIC_BASE_URL || '').trim(),
        model: env.DOMESTIC_MODEL || ''
      }
    }
  };

  if (env.HOST !== undefined) config.server.host = env.HOST;
  if (env.PORT !== undefined) config.server.port = parseInteger(env.PORT, 'server.port', 1, 65535);
  if (env.MAX_BODY_BYTES !== undefined) {
    config.server.maxBodyBytes = parseInteger(env.MAX_BODY_BYTES, 'server.maxBodyBytes', 1024, 10485760);
  }
  if (env.DB_PATH !== undefined) config.db.path = env.DB_PATH;
  if (env.LOG_LEVEL !== undefined) config.logLevel = env.LOG_LEVEL;
  if (env.TRIGGER_NAMES !== undefined) {
    config.reactive.triggerNames = String(env.TRIGGER_NAMES)
      .split(',')
      .map((n) => n.trim())
      .filter(Boolean);
  }
  if (env.REACTIVE_COOLDOWN_MS !== undefined) {
    config.reactive.cooldownMs = parseInteger(env.REACTIVE_COOLDOWN_MS, 'reactive.cooldownMs', 0, 3600000);
  }
  if (env.REACTIVE_MAX_TOKENS !== undefined) {
    config.reactive.maxTokens = parseInteger(env.REACTIVE_MAX_TOKENS, 'reactive.maxTokens', 1, 2000);
  }
  if (env.REACTIVE_TIMEOUT_MS !== undefined) {
    config.reactive.timeoutMs = parseInteger(env.REACTIVE_TIMEOUT_MS, 'reactive.timeoutMs', 100, 60000);
  }
  // An empty .env value must not erase the built-in Groq endpoint.
  const groqBaseUrl = env.GROQ_BASE_URL === undefined ? '' : String(env.GROQ_BASE_URL).trim();
  if (groqBaseUrl) config.providerSettings.quality.baseUrl = groqBaseUrl;
  if (env.GREETING_ENABLED !== undefined) {
    config.greeting.enabled = parseBoolean(env.GREETING_ENABLED, 'GREETING_ENABLED');
  }
  if (env.PROACTIVE_ENABLED !== undefined) {
    config.proactive.enabled = parseBoolean(env.PROACTIVE_ENABLED, 'PROACTIVE_ENABLED');
  }
  if (env.OVERLAY_ENABLED !== undefined) {
    config.overlay.enabled = parseBoolean(env.OVERLAY_ENABLED, 'OVERLAY_ENABLED');
  }
  if (env.ADMIN_ENABLED !== undefined) config.admin.enabled = parseBoolean(env.ADMIN_ENABLED, 'ADMIN_ENABLED');
  if (env.ADMIN_HOST !== undefined) config.admin.host = env.ADMIN_HOST;
  if (env.ADMIN_PORT !== undefined) config.admin.port = parseInteger(env.ADMIN_PORT, 'admin.port', 1, 65535);
  config.admin.token = env.ADMIN_TOKEN || '';
  if (config.admin.enabled && !config.admin.token) {
    throw new Error('Invalid admin: ADMIN_ENABLED=true requires ADMIN_TOKEN');
  }

  validate(config);
  config.snapshot.selfLabel = config.snapshot.selfLabel.trim();
  config.db.path = path.resolve(cwd, config.db.path);
  return config;
}

module.exports = { loadConfig, parseEnvFile, validate };
