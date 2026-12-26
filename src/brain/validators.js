import { cleanText, countGraphemes, hasVisibleText, shapeText } from '../providers/shaping.js';

const COMMAND_REGEX = /(?<![\p{L}\p{N}_-])![\p{L}\p{N}_-]+/gu;
const URL_REGEX = /https?:\/\/[^\s<>"']+/giu;

/**
 * @param {string} text
 * @returns {string}
 */
function stripUrlPunctuation(url) {
  return url.replace(/[.,;:!?)\]}]+$/u, '');
}

/**
 * @param {unknown} text
 * @returns {string[]}
 */
export function extractCommands(text) {
  if (typeof text !== 'string') return [];
  return Array.from(text.matchAll(COMMAND_REGEX), (match) => match[0]);
}

/**
 * @param {unknown} text
 * @returns {string[]}
 */
export function extractUrls(text) {
  if (typeof text !== 'string') return [];
  return Array.from(text.matchAll(URL_REGEX), (match) => stripUrlPunctuation(match[0]));
}

/**
 * @param {unknown} mentions
 * @returns {string[]}
 */
function normalizeMentionNeedles(mentions) {
  if (!Array.isArray(mentions)) return [];
  const result = [];
  for (const item of mentions) {
    const raw = typeof item === 'string'
      ? item
      : (item && typeof item === 'object' && typeof item.needle === 'string' ? item.needle : '');
    const cleaned = cleanText(raw);
    if (cleaned) result.push(cleaned);
  }
  return result;
}

/**
 * Validate a generated or fallback reply for an endpoint.
 *
 * @param {{
 *   endpoint: string,
 *   text: string,
 *   maxChars?: number | null,
 *   requiredMentions?: Array<string | { needle: string, label?: string }>,
 *   topic?: {
 *     title?: string,
 *     facts?: string,
 *     mustInclude?: string[],
 *   } | null,
 *   globalLinks?: Array<{ label?: string, url?: string }>,
 * }} input
 * @returns {{
 *   ok: boolean,
 *   code?: string,
 *   message?: string,
 *   missingRequiredMentions?: string[],
 *   missingTopicMustInclude?: string[],
 *   unknownCommands?: string[],
 *   unknownUrls?: string[],
 * }}
 */
export function validateGeneratedText(input) {
  const { endpoint, text, maxChars, requiredMentions = [], topic = null, globalLinks = [] } = input;

  if (typeof text !== 'string' || !hasVisibleText(text)) {
    return {
      ok: false,
      code: 'provider_empty_response',
      message: 'Reply text must contain visible characters.',
    };
  }

  const cleaned = cleanText(text);
  if (maxChars !== undefined && maxChars !== null) {
    if (!Number.isFinite(maxChars) || maxChars < 1) {
      return { ok: false, code: 'validation_error', message: 'maxChars must be a positive number.' };
    }
    if (countGraphemes(cleaned) > Math.floor(maxChars)) {
      return { ok: false, code: 'text_too_long', message: 'Reply text exceeds maxChars.' };
    }
  }

  const needles = normalizeMentionNeedles(requiredMentions);
  if (needles.length > 0) {
    const missing = needles.filter((needle) => !cleaned.includes(needle));
    if (missing.length > 0) {
      return {
        ok: false,
        code: 'required_mention_missing',
        message: 'Reply text is missing one or more required mentions.',
        missingRequiredMentions: missing,
      };
    }
  }

  if (endpoint === 'autochat') {
    if (!topic || typeof topic !== 'object') {
      return {
        ok: false,
        code: 'no_autochat_topics',
        message: 'Autochat generation requires a selected topic.',
      };
    }

    const mustInclude = Array.isArray(topic.mustInclude)
      ? topic.mustInclude.map((item) => (typeof item === 'string' ? cleanText(item) : '')).filter(Boolean)
      : [];
    const missingMustInclude = mustInclude.filter((item) => !cleaned.includes(item));
    if (missingMustInclude.length > 0) {
      return {
        ok: false,
        code: 'required_mention_missing',
        message: 'Autochat reply is missing topic must_include items.',
        missingTopicMustInclude: missingMustInclude,
      };
    }

    const allowedText = [
      typeof topic.facts === 'string' ? topic.facts : '',
      mustInclude.join('\n'),
      ...globalLinks.map((link) => `${link?.label ?? ''} ${link?.url ?? ''}`),
    ].join('\n');
    const allowedCommands = new Set(extractCommands(allowedText));
    const allowedUrls = new Set(extractUrls(allowedText));
    for (const link of globalLinks) {
      if (typeof link?.url === 'string' && link.url.trim()) {
        allowedUrls.add(stripUrlPunctuation(link.url.trim()));
      }
    }

    const unknownCommands = extractCommands(cleaned).filter((command) => !allowedCommands.has(command));
    if (unknownCommands.length > 0) {
      return {
        ok: false,
        code: 'unfabricated_reference',
        message: 'Autochat reply contains a command outside the selected topic or link registry.',
        unknownCommands,
      };
    }

    const unknownUrls = extractUrls(cleaned).filter((url) => !allowedUrls.has(url));
    if (unknownUrls.length > 0) {
      return {
        ok: false,
        code: 'unfabricated_reference',
        message: 'Autochat reply contains a URL outside the selected topic or link registry.',
        unknownUrls,
      };
    }
  }

  return { ok: true };
}

/**
 * Validate a fallback template before it is stored or selected.
 *
 * @param {{
 *   endpoint: string,
 *   content: string,
 *   maxChars: number,
 *   requiredMentions?: Array<string | { needle: string, label?: string }>,
 *   sampleUsername?: string,
 * }} input
 */
export function validateFallbackTemplate(input) {
  const { endpoint, content, maxChars, requiredMentions = [], sampleUsername = 'Viewer' } = input;
  if (typeof content !== 'string' || !hasVisibleText(content)) {
    return { ok: false, code: 'validation_error', message: 'Fallback template must contain visible text.' };
  }

  if (content.includes('{username}') && endpoint !== 'greetings') {
    return {
      ok: false,
      code: 'validation_error',
      message: 'Only greetings templates may use the {username} placeholder.',
    };
  }

  const rendered = endpoint === 'greetings'
    ? content.replaceAll('{username}', sampleUsername)
    : content;
  if (!hasVisibleText(rendered)) {
    return { ok: false, code: 'validation_error', message: 'Fallback template renders to empty text.' };
  }

  const cleaned = cleanText(rendered);
  if (!Number.isFinite(maxChars) || maxChars < 1) {
    return { ok: false, code: 'validation_error', message: 'maxChars must be a positive number.' };
  }
  if (countGraphemes(cleaned) > Math.floor(maxChars)) {
    return {
      ok: false,
      code: 'validation_error',
      message: 'Fallback template exceeds the endpoint max_chars limit.',
    };
  }

  const needles = normalizeMentionNeedles(requiredMentions);
  const missing = needles.filter((needle) => !cleaned.includes(needle));
  if (missing.length > 0) {
    return {
      ok: false,
      code: 'validation_error',
      message: 'Fallback template is missing a required mention.',
      missingRequiredMentions: missing,
    };
  }

  return { ok: true };
}



/**
 * @param {string} template
 * @param {{ username?: string }} [values]
 * @returns {string}
 */
export function renderFallbackTemplate(template, values = {}) {
  if (typeof template !== 'string') return '';
  const username = typeof values.username === 'string' ? values.username : '';
  // Use a replacer function so placeholder-like sequences in the username
  // (for example "$&") are inserted literally instead of being interpreted.
  return template.replaceAll('{username}', () => username);
}

/**
 * Validate a required mention configuration against max_chars.
 *
 * @param {{ needle: string, maxChars: number }} input
 */
export function validateRequiredMentionConfig(input) {
  const needle = cleanText(input.needle);
  if (!needle) {
    return { ok: false, code: 'validation_error', message: 'Required mention needle must not be empty.' };
  }
  if (!Number.isFinite(input.maxChars) || input.maxChars < 1) {
    return { ok: false, code: 'validation_error', message: 'maxChars must be a positive number.' };
  }
  if (countGraphemes(needle) > Math.floor(input.maxChars)) {
    return {
      ok: false,
      code: 'validation_error',
      message: 'Required mention does not fit within max_chars.',
    };
  }
  return { ok: true };
}

/**
 * Validate a full autochat topic, including its fallback text.
 *
 * @param {{
 *   topic: {
 *     title?: string,
 *     facts?: string,
 *     mustInclude?: string[],
 *     fallbackText?: string,
 *   },
 *   globalLinks?: Array<{ label?: string, url?: string }>,
 *   maxChars?: number,
 * }} input
 */
export function validateAutochatTopic(input) {
  const { topic, globalLinks = [] } = input;
  if (!topic || typeof topic !== 'object') {
    return { ok: false, code: 'validation_error', message: 'Autochat topic is required.' };
  }
  if (typeof topic.title !== 'string' || !hasVisibleText(topic.title)) {
    return { ok: false, code: 'validation_error', message: 'Autochat topic title must not be empty.' };
  }
  if (typeof topic.facts !== 'string' || !hasVisibleText(topic.facts)) {
    return { ok: false, code: 'validation_error', message: 'Autochat topic facts must not be empty.' };
  }
  if (typeof topic.fallbackText !== 'string' || !hasVisibleText(topic.fallbackText)) {
    return { ok: false, code: 'validation_error', message: 'Autochat topic fallback_text must contain visible text.' };
  }
  if (!Array.isArray(topic.mustInclude) || topic.mustInclude.some((item) => typeof item !== 'string' || !hasVisibleText(item))) {
    return { ok: false, code: 'validation_error', message: 'Autochat topic must_include must be a list of visible strings.' };
  }
  return validateGeneratedText({
    endpoint: 'autochat',
    text: topic.fallbackText,
    maxChars: input.maxChars,
    topic,
    globalLinks,
  });
}

/**
 * Deterministically append missing required mentions if they still fit.
 *
 * @param {string} text
 * @param {string[]} needles
 * @param {number} maxChars
 */
export function repairRequiredMentions(text, needles, maxChars) {
  const base = cleanText(text);
  const normalizedNeedles = Array.from(new Set(
    (needles ?? []).map((needle) => cleanText(needle)).filter(Boolean),
  ));
  const missing = normalizedNeedles.filter((needle) => !base.includes(needle));
  if (missing.length === 0) return { ok: true, text: base };
  if (!Number.isFinite(maxChars) || maxChars < 1) return { ok: false, text: base };

  const candidate = `${base}${base ? ' ' : ''}${missing.join(' ')}`.trim();
  if (!candidate) return { ok: false, text: base };
  const shaped = shapeText(candidate, { maxChars });
  if (!shaped) return { ok: false, text: base };
  if (countGraphemes(shaped) > Math.floor(maxChars)) return { ok: false, text: base };
  if (missing.some((needle) => !shaped.includes(needle))) return { ok: false, text: base };
  return { ok: true, text: shaped };
}
