import { listTemplates } from '../db/repositories/templates.js';
import { countGraphemes, shapeText } from '../providers/shaping.js';
import {
  renderFallbackTemplate,
  validateFallbackTemplate,
  validateGeneratedText,
} from './validators.js';

/**
 * Select and validate a fallback for the endpoint.
 * Autochat tries the selected topic fallback first, then endpoint templates.
 *
 * @param {{
 *   db: import('node:sqlite').DatabaseSync,
 *   endpoint: string,
 *   maxChars: number,
 *   requiredMentions?: Array<{ needle: string, label?: string }>,
 *   username?: string,
 *   topic?: {
 *     id: number,
 *     title: string,
 *     facts: string,
 *     mustInclude: string[],
 *     fallbackText: string,
 *   } | null,
 *   globalLinks?: Array<{ id: number, label: string, url: string }>,
 * }} input
 */
export function selectValidatedFallback(input) {
  const {
    db,
    endpoint,
    maxChars,
    requiredMentions = [],
    username = '',
    topic = null,
    globalLinks = [],
  } = input;

  if (endpoint === 'autochat' && topic) {
    // Reject invalid rows from direct DB edits before shaping can hide the
    // problem (for example, truncating an overlong fallback into a valid one).
    const rawValidation = validateGeneratedText({
      endpoint,
      text: topic.fallbackText,
      maxChars,
      requiredMentions,
      topic,
      globalLinks,
    });
    if (rawValidation.ok) {
      const shapedTopicFallback = shapeText(topic.fallbackText, { maxChars });
      if (shapedTopicFallback && countGraphemes(shapedTopicFallback) <= maxChars) {
        const shapedValidation = validateGeneratedText({
          endpoint,
          text: shapedTopicFallback,
          maxChars,
          requiredMentions,
          topic,
          globalLinks,
        });
        if (shapedValidation.ok) {
          return { text: shapedTopicFallback, source: 'topic' };
        }
      }
    }
  }

  const templates = listTemplates(db, {
    endpoint,
    purpose: 'fallback',
    enabledOnly: true,
  });

  for (const template of templates) {
    const templateValidation = validateFallbackTemplate({
      endpoint,
      content: template.content,
      maxChars,
      requiredMentions,
      sampleUsername: username || 'Viewer',
    });
    if (!templateValidation.ok) continue;

    const rendered = renderFallbackTemplate(template.content, { username });
    const shaped = shapeText(rendered, { maxChars });
    if (!shaped || countGraphemes(shaped) > maxChars) continue;

    const validation = validateGeneratedText({
      endpoint,
      text: shaped,
      maxChars,
      requiredMentions,
      topic,
      globalLinks,
    });
    if (!validation.ok) continue;

    return { text: shaped, source: 'template', templateId: template.id };
  }

  return null;
}
