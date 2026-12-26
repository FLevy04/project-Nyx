import { getAutochatTopic } from '../db/repositories/autochatTopics.js';
import { getCharacter } from '../db/repositories/character.js';
import { getEndpointConfig } from '../db/repositories/endpointConfigs.js';
import { listEndpointRules } from '../db/repositories/endpointRules.js';
import { listGlobalLinks } from '../db/repositories/globalLinks.js';
import { listRequiredMentions } from '../db/repositories/requiredMentions.js';
import { getNumberSetting } from '../db/repositories/settings.js';
import { getActiveStreamSession } from '../db/repositories/streamSessions.js';
import { findMatchingViewerOverride } from '../db/repositories/viewerOverrides.js';
import {
  DEFAULT_MAX_CONTEXT_CHARS,
  DEFAULT_MAX_LORE,
  retrieveLore,
} from './retrieval.js';

export class ContextError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   */
  constructor(code, message) {
    super(message);
    this.name = 'ContextError';
    this.code = code;
  }
}

/**
 * @param {unknown} value
 * @returns {string}
 */
function trimmed(value) {
  return typeof value === 'string' ? value.trim() : '';
}

/**
 * Build layered generation context within configured budgets.
 * Core prompt is always included and is not replaced by overlays.
 *
 * @param {{
 *   db: import('node:sqlite').DatabaseSync,
 *   endpoint: string,
 *   input?: Record<string, any>,
 * }} options
 */
export function buildContext(options) {
  const { db, input = {} } = options;
  const endpoint = typeof options.endpoint === 'string' ? options.endpoint.trim() : '';
  if (!endpoint) throw new ContextError('validation_error', 'Endpoint is required.');

  const character = getCharacter(db);
  if (!character) {
    throw new ContextError('character_not_configured', 'Character is not configured.');
  }

  const endpointConfig = getEndpointConfig(db, endpoint);
  if (!endpointConfig || !endpointConfig.enabled) {
    throw new ContextError('validation_error', `Endpoint "${endpoint}" is not configured or enabled.`);
  }

  const globalRules = listEndpointRules(db, { endpoint: 'global', enabledOnly: true });
  const endpointRules = listEndpointRules(db, { endpoint, enabledOnly: true });

  let overlay = null;
  if (endpoint === 'chat' || endpoint === 'greetings') {
    overlay = findMatchingViewerOverride(db, {
      userId: typeof input.userId === 'string' ? input.userId : '',
      username: typeof input.username === 'string' ? input.username : '',
    });
  }

  const activeSession = getActiveStreamSession(db);
  let streamState = null;
  if (endpoint === 'stream') {
    const inputTitle = trimmed(input.streamTitle);
    const inputGame = trimmed(input.currentGame);
    if (inputTitle || inputGame) {
      streamState = { title: inputTitle, game: inputGame };
    } else if (activeSession) {
      streamState = { title: activeSession.title, game: activeSession.game };
    }
  } else if (activeSession) {
    const title = trimmed(input.streamTitle) || activeSession.title;
    const game = trimmed(input.currentGame) || activeSession.game;
    if (title || game) streamState = { title, game };
  }

  let topic = null;
  if (endpoint === 'autochat') {
    if (input.topic && typeof input.topic === 'object') {
      if (input.topic.enabled === false) {
        throw new ContextError('no_autochat_topics', 'No enabled autochat topic is available.');
      }
      topic = {
        id: Number.isSafeInteger(input.topic.id) ? input.topic.id : null,
        title: typeof input.topic.title === 'string' ? input.topic.title : '',
        facts: typeof input.topic.facts === 'string' ? input.topic.facts : '',
        mustInclude: Array.isArray(input.topic.mustInclude) ? input.topic.mustInclude : [],
        fallbackText: typeof input.topic.fallbackText === 'string' ? input.topic.fallbackText : '',
        enabled: input.topic.enabled !== false,
      };
    } else if (Number.isSafeInteger(input.topicId)) {
      const stored = getAutochatTopic(db, input.topicId);
      if (stored && stored.enabled) topic = stored;
    }
    if (!topic) {
      throw new ContextError('no_autochat_topics', 'No enabled autochat topic is available.');
    }
  }

  const requiredMentions = listRequiredMentions(db, { endpoint, enabledOnly: true });
  const globalLinks = listGlobalLinks(db, { enabledOnly: true });

  const maxLore = getNumberSetting(db, 'maxLore', {
    fallback: DEFAULT_MAX_LORE,
    min: 1,
    max: 100,
  });
  const maxContextChars = getNumberSetting(db, 'maxContextChars', {
    fallback: DEFAULT_MAX_CONTEXT_CHARS,
    min: 1,
    max: 1000000,
  });

  const queryParts = [];
  if (endpoint === 'chat') {
    if (typeof input.message === 'string') queryParts.push(input.message);
  }
  if (streamState) {
    queryParts.push(streamState.title, streamState.game);
  }
  if (topic) {
    queryParts.push(topic.title, topic.facts, ...topic.mustInclude);
  }
  // Greetings stay short and focused on persona/overlay/username.
  const lore = endpoint === 'greetings'
    ? []
    : retrieveLore(db, {
      queryText: queryParts.filter(Boolean).join(' '),
      maxLore,
      maxContextChars,
    });

  return {
    endpoint,
    character,
    globalRules,
    endpointRules,
    overlay,
    streamState,
    lore,
    requiredMentions,
    topic,
    globalLinks,
    input: {
      username: typeof input.username === 'string' ? input.username : '',
      userId: typeof input.userId === 'string' ? input.userId : '',
      message: typeof input.message === 'string' ? input.message : '',
      currentGame: typeof input.currentGame === 'string' ? input.currentGame : '',
      streamTitle: typeof input.streamTitle === 'string' ? input.streamTitle : '',
      broadcastId: typeof input.broadcastId === 'string' ? input.broadcastId : '',
    },
    maxChars: endpointConfig.maxChars,
    maxLore,
    maxContextChars,
  };
}
