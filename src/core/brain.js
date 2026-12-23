'use strict';

const { createGroqProvider } = require('../providers/groq');
const { createConversation, hasTrigger } = require('./conversation');
const { createGreeting } = require('./greeting');
const { parseTriggerNames } = require('../context/user');

/**
 * Top-level decision router.
 *
 * Phase 3: reactive (name trigger, highest priority) and greeting (new viewer
 * procedural, loyal user via quality provider). Proactive (Phase 4) and overlay
 * (Phase 5) are not implemented yet.
 */
function createBrain({ config, db, log, provider } = {}) {
  const modes = config.modes.slice();
  const qualityProvider = provider || createGroqProvider(config, log);
  const getTriggerNames = () => parseTriggerNames(db, config);
  const conversation = createConversation({ config, db, log, provider: qualityProvider, getTriggerNames });
  const greeting = createGreeting({ config, db, log, provider: qualityProvider });

  return {
    modes,
    async handle(event) {
      if (log) log.debug('brain received event', { type: event.type, eventId: event.eventId });
      if (event.type === 'chat' &&
          !(event.duplicate && event.replyState === 'replied') &&
          hasTrigger(event.message, getTriggerNames())) {
        return conversation.handle(event);
      }
      return greeting.handle(event);
    }
  };
}

module.exports = { createBrain };
