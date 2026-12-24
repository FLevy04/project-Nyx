'use strict';

const { createGroqProvider } = require('../providers/groq');
const { createDomesticProvider } = require('../providers/domestic');
const { createConversation, hasTrigger } = require('./conversation');
const { createGreeting } = require('./greeting');
const { createProactive } = require('./proactive');
const { parseTriggerNames } = require('../context/user');

/**
 * Top-level decision router.
 *
 * Phase 4: reactive (name trigger, quality provider) > greeting (new viewer
 * procedural / loyal user quality) > proactive (activity snapshot, cheap
 * provider). Proactive has no timer and is opt-in via config.
 * Overlay (Phase 5) and admin tooling (Phase 6) are not implemented yet.
 */
function createBrain({ config, db, log, provider, cheapProvider } = {}) {
  const modes = config.modes.slice();
  const qualityProvider = provider || createGroqProvider(config, log);
  const lowCostProvider = cheapProvider || createDomesticProvider(config, log);
  const getTriggerNames = () => parseTriggerNames(db, config);
  const conversation = createConversation({ config, db, log, provider: qualityProvider, getTriggerNames });
  const greeting = createGreeting({ config, db, log, provider: qualityProvider });
  const proactive = createProactive({ config, db, log, provider: lowCostProvider });

  return {
    modes,
    async handle(event, now = Date.now()) {
      if (log) log.debug('brain received event', { type: event.type, eventId: event.eventId });
      if (event.type === 'chat' &&
          !(event.duplicate && event.replyState === 'replied') &&
          hasTrigger(event.message, getTriggerNames())) {
        return conversation.handle(event);
      }
      const greeted = await greeting.handle(event);
      if (greeted.mode !== 'none') return greeted;
      // A greeting skip must not block proactive evaluation; merge skip reasons.
      const active = await proactive.handle(event, now);
      if (active.mode !== 'none') return active;
      const meta = Object.assign({}, greeted.meta, active.meta);
      if (greeted.meta && greeted.meta.skipped && active.meta && active.meta.skipped) {
        meta.skippedReasons = [greeted.meta.skipped, active.meta.skipped];
      }
      return { mode: 'none', reply: null, overlay: [], meta };
    }
  };
}

module.exports = { createBrain };
