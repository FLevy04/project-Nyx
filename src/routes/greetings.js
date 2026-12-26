import { optionalField, requireField, runGenerationRoute } from './common.js';

export const greetingsRoute = {
  method: 'POST',
  path: '/api/greetings',
  auth: 'api',
  parseJson: true,
  /**
   * @param {Record<string, any>} context
   */
  async handler(context) {
    const body = context.body ?? {};
    const username = requireField(body, 'username');
    const userId = optionalField(body, 'userId');
    const message = optionalField(body, 'message');

    return runGenerationRoute(context, 'greetings', {
      username,
      userId,
      message,
    });
  },
};
