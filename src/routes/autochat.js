import { selectAutochatTopic } from '../brain/topics.js';
import { HttpError } from '../http-error.js';
import { optionalField, runGenerationRoute } from './common.js';

export const autochatRoute = {
  method: 'POST',
  path: '/api/autochat',
  auth: 'api',
  parseJson: true,
  /**
   * @param {Record<string, any>} context
   */
  async handler(context) {
    const body = context.body ?? {};
    const currentGame = optionalField(body, 'currentGame');
    const streamTitle = optionalField(body, 'streamTitle');

    const selected = selectAutochatTopic(context.db, {
      now: context.now,
      random: context.random,
    });
    if (!selected) {
      throw new HttpError(503, 'no_autochat_topics', 'No enabled autochat topic is available.');
    }

    return runGenerationRoute(context, 'autochat', {
      topicId: selected.id,
      currentGame,
      streamTitle,
    });
  },
};
