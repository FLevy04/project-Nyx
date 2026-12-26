import { updateActiveStreamSession } from '../db/repositories/streamSessions.js';
import {
  optionalField,
  requireField,
  runGenerationRoute,
  runInTransaction,
} from './common.js';

export const chatRoute = {
  method: 'POST',
  path: '/api/chat',
  auth: 'api',
  parseJson: true,
  /**
   * @param {Record<string, any>} context
   */
  async handler(context) {
    const body = context.body ?? {};
    const username = requireField(body, 'username');
    const message = requireField(body, 'message');
    const userId = optionalField(body, 'userId');
    const currentGame = optionalField(body, 'currentGame');
    const streamTitle = optionalField(body, 'streamTitle');

    if (currentGame || streamTitle) {
      runInTransaction(context.db, () => {
        updateActiveStreamSession(context.db, {
          ...(streamTitle ? { title: streamTitle } : {}),
          ...(currentGame ? { game: currentGame } : {}),
        });
      });
    }

    return runGenerationRoute(context, 'chat', {
      username,
      userId,
      message,
      currentGame,
      streamTitle,
    });
  },
};
