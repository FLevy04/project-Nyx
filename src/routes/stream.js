import { startStreamSession } from '../db/repositories/streamSessions.js';
import { optionalField, requireField, runGenerationRoute } from './common.js';

export const streamRoute = {
  method: 'POST',
  path: '/api/stream',
  auth: 'api',
  parseJson: true,
  /**
   * @param {Record<string, any>} context
   */
  async handler(context) {
    const body = context.body ?? {};
    const streamTitle = requireField(body, 'streamTitle');
    const currentGame = optionalField(body, 'currentGame');
    const broadcastId = optionalField(body, 'broadcastId');
    const now = typeof context.now === 'function' ? context.now : Date.now;

    // Start the new session before generation so old stream state can never
    // leak into the prompt, even if the provider later fails.
    startStreamSession(context.db, {
      title: streamTitle,
      game: currentGame,
      broadcastId,
      startedAt: new Date(now()).toISOString(),
    });

    return runGenerationRoute(context, 'stream', {
      streamTitle,
      currentGame,
      broadcastId,
    });
  },
};
