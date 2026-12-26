import { createAdminRoutes } from './admin.js';
import { autochatRoute } from './autochat.js';
import { chatRoute } from './chat.js';
import { greetingsRoute } from './greetings.js';
import { streamRoute } from './stream.js';

/**
 * @returns {Array<Record<string, any>>}
 */
export function createDefaultRoutes() {
  return [
    chatRoute,
    streamRoute,
    greetingsRoute,
    autochatRoute,
    ...createAdminRoutes(),
  ];
}
