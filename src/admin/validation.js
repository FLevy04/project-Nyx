import {
  validateAutochatTopic,
  validateFallbackTemplate,
  validateRequiredMentionConfig,
} from '../brain/validators.js';
import { DEFAULT_MAX_CONTEXT_CHARS, DEFAULT_MAX_LORE } from '../brain/retrieval.js';
import { listAutochatTopics } from '../db/repositories/autochatTopics.js';
import { getEndpointConfig } from '../db/repositories/endpointConfigs.js';
import { listGlobalLinks } from '../db/repositories/globalLinks.js';
import { listRequiredMentions } from '../db/repositories/requiredMentions.js';
import { listTemplates } from '../db/repositories/templates.js';
import { HttpError } from '../http-error.js';

export const SETTINGS_SPEC = Object.freeze({
  maxLore: Object.freeze({
    min: 1,
    max: 100,
    defaultValue: DEFAULT_MAX_LORE,
  }),
  maxContextChars: Object.freeze({
    min: 1,
    max: 1000000,
    defaultValue: DEFAULT_MAX_CONTEXT_CHARS,
  }),
  generationLogRetentionDays: Object.freeze({
    min: 1,
    max: 3650,
    defaultValue: 30,
  }),
});

/**
 * @param {string} key
 */
export function assertWhitelistedSettingKey(key) {
  if (typeof key !== 'string' || !Object.prototype.hasOwnProperty.call(SETTINGS_SPEC, key)) {
    throw new HttpError(400, 'validation_error', `Setting "${key}" is not in the admin whitelist.`);
  }
}

/**
 * @param {string} key
 * @param {unknown} value
 * @returns {number}
 */
export function assertValidSettingValue(key, value) {
  assertWhitelistedSettingKey(key);
  const spec = SETTINGS_SPEC[key];
  if (!Number.isSafeInteger(value) || value < spec.min || value > spec.max) {
    throw new HttpError(
      400,
      'validation_error',
      `Setting "${key}" must be an integer between ${spec.min} and ${spec.max}.`,
    );
  }
  return value;
}

/**
 * Ensure changing an endpoint's max_chars does not invalidate existing required
 * mentions, fallback templates, or autochat topics for that endpoint.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} endpoint
 * @param {number} maxChars
 */
export function assertEndpointConfigCompatible(db, endpoint, maxChars) {
  const mentions = listRequiredMentions(db, { endpoint });
  for (const mention of mentions) {
    const validation = validateRequiredMentionConfig({ needle: mention.needle, maxChars });
    if (!validation.ok) {
      throw new HttpError(
        400,
        'validation_error',
        `max_chars ${maxChars} is too small for required mention #${mention.id}: ${validation.message}`,
      );
    }
  }

  const activeMentionNeedles = mentions.filter((mention) => mention.enabled).map((mention) => mention.needle);
  const templates = listTemplates(db, { endpoint, purpose: 'fallback' });
  for (const template of templates) {
    const validation = validateFallbackTemplate({
      endpoint,
      content: template.content,
      maxChars,
      requiredMentions: activeMentionNeedles,
      sampleUsername: 'Viewer',
    });
    if (!validation.ok) {
      throw new HttpError(
        400,
        'validation_error',
        `max_chars ${maxChars} makes fallback template #${template.id} invalid: ${validation.message}`,
      );
    }
  }

  if (endpoint === 'autochat') {
    const globalLinks = listGlobalLinks(db, { enabledOnly: true });
    const topics = listAutochatTopics(db);
    for (const topic of topics) {
      const validation = validateAutochatTopic({
        topic,
        globalLinks,
        maxChars,
      });
      if (!validation.ok) {
        throw new HttpError(
          400,
          'validation_error',
          `max_chars ${maxChars} makes autochat topic #${topic.id} invalid: ${validation.message}`,
        );
      }
    }
  }
}

/**
 * A newly enabled required mention must appear in every enabled fallback
 * template for the same endpoint.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {string} endpoint
 * @param {string} needle
 */
export function assertMentionInEnabledFallbackTemplates(db, endpoint, needle) {
  const templates = listTemplates(db, { endpoint, purpose: 'fallback', enabledOnly: true });
  if (templates.length === 0) return;

  const config = getEndpointConfig(db, endpoint);
  if (!config) {
    throw new HttpError(
      400,
      'validation_error',
      `Endpoint "${endpoint}" must have a valid max_chars configuration before adding required mentions.`,
    );
  }

  for (const template of templates) {
    const validation = validateFallbackTemplate({
      endpoint,
      content: template.content,
      maxChars: config.maxChars,
      requiredMentions: [needle],
      sampleUsername: 'Viewer',
    });
    if (!validation.ok) {
      throw new HttpError(
        400,
        'validation_error',
        `Enabled fallback template #${template.id} must include the required mention: ${validation.message}`,
      );
    }
  }
}

/**
 * Ensure the enabled autochat topics remain valid against the current
 * endpoint max_chars and global links.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 */
export function assertAutochatTopicsRemainValid(db) {
  const config = getEndpointConfig(db, 'autochat');
  const globalLinks = listGlobalLinks(db, { enabledOnly: true });
  const topics = listAutochatTopics(db, { enabledOnly: true });
  for (const topic of topics) {
    const validation = validateAutochatTopic({
      topic,
      globalLinks,
      maxChars: config?.maxChars,
    });
    if (!validation.ok) {
      throw new HttpError(
        400,
        'validation_error',
        `This change would make autochat topic #${topic.id} invalid: ${validation.message}`,
      );
    }
  }
}
