import { randomUUID } from 'node:crypto';
import { collectSecrets } from '../config.js';
import { createGenerationLog, pruneGenerationLogs } from '../db/repositories/generationLogs.js';
import { getNumberSetting } from '../db/repositories/settings.js';
import { createLogger } from '../logger.js';
import { ProviderError } from '../providers/errors.js';
import { requestFromProviders } from '../providers/registry.js';
import { buildContext, ContextError } from './context.js';
import { selectValidatedFallback } from './fallback.js';
import { buildPrompt } from './prompt.js';
import { repairRequiredMentions, validateGeneratedText } from './validators.js';

export class GenerationError extends Error {
  /**
   * @param {string} code
   * @param {string} message
   * @param {number} [status]
   */
  constructor(code, message, status) {
    super(message);
    this.name = 'GenerationError';
    this.code = code;
    this.status = status ?? (code === 'validation_error' ? 400 : 503);
  }
}

/**
 * @param {string} endpoint
 * @param {Record<string, any>} input
 * @returns {number}
 */
function countInputChars(endpoint, input) {
  if (endpoint === 'chat' || endpoint === 'greetings') {
    return typeof input.message === 'string' ? input.message.length : 0;
  }
  if (endpoint === 'stream') {
    return typeof input.streamTitle === 'string' ? input.streamTitle.length : 0;
  }
  if (endpoint === 'autochat') {
    return [input.streamTitle, input.currentGame]
      .filter((value) => typeof value === 'string')
      .join(' ')
      .length;
  }
  return 0;
}

/**
 * @param {string} code
 * @returns {number}
 */
function statusForProviderError(code) {
  if (code === 'validation_error') return 400;
  return 503;
}

/**
 * Shared generation pipeline for all endpoints (not yet wired to HTTP routes).
 *
 * @param {{
 *   db: import('node:sqlite').DatabaseSync,
 *   config: ReturnType<typeof import('../config.js').loadConfig>,
 *   endpoint: string,
 *   input?: Record<string, any>,
 *   logger?: ReturnType<typeof createLogger>,
 *   fetchImpl?: typeof fetch,
 *   now?: () => number,
 *   requestId?: string,
 * }} options
 */
export async function generateReply(options) {
  const { db, config, endpoint } = options;
  const input = options.input ?? {};
  const requestId = options.requestId ?? randomUUID();
  const logger = options.logger ?? createLogger({ secrets: collectSecrets(config) });
  const clock = options.now ?? Date.now;
  const startedAt = clock();
  const deadlineAt = startedAt + (Number.isFinite(config.requestDeadlineMs) ? config.requestDeadlineMs : 0);
  const inputChars = countInputChars(endpoint, input);
  const viewer = typeof input.username === 'string' && input.username.trim()
    ? input.username.trim()
    : null;

  /**
   * @param {{ replyText: string | null, replyKind: string | null, provider: string | null, model: string | null, errorCode: string | null, topicId: number | null }} record
   */
  function recordGeneration(record) {
    const latencyMs = Math.max(0, Math.round(clock() - startedAt));
    try {
      createGenerationLog(db, {
        requestId,
        endpoint: typeof endpoint === 'string' ? endpoint : 'unknown',
        viewer,
        inputChars,
        replyText: record.replyText,
        replyKind: record.replyKind,
        provider: record.provider,
        model: record.model,
        errorCode: record.errorCode,
        latencyMs,
        topicId: record.topicId,
        createdAt: new Date(clock()).toISOString(),
      });
      const retentionDays = getNumberSetting(db, 'generationLogRetentionDays', {
        fallback: 30,
        min: 1,
        max: 3650,
      });
      const cutoff = new Date(clock() - retentionDays * 86400000).toISOString();
      pruneGenerationLogs(db, cutoff);
    } catch (error) {
      logger.error('generation_log_failed', { requestId, endpoint, error });
    }
  }

  let context;
  try {
    context = buildContext({ db, endpoint, input });
  } catch (error) {
    if (error instanceof ContextError) {
      recordGeneration({
        replyText: null,
        replyKind: null,
        provider: null,
        model: null,
        errorCode: error.code,
        topicId: null,
      });
      throw new GenerationError(error.code, error.message, statusForProviderError(error.code));
    }
    throw error;
  }

  const { messages } = buildPrompt(context);
  let providerSuccess = null;
  let lastError = null;
  const validationRounds = endpoint === 'autochat' ? 2 : 1;

  for (let round = 0; round < validationRounds; round += 1) {
    if (round > 0 && clock() >= deadlineAt) break;

    let result;
    try {
      result = await requestFromProviders({
        config,
        messages,
        deadlineAt,
        maxChars: context.maxChars,
        logger,
        requestId,
        endpoint,
        fetchImpl: options.fetchImpl,
        now: options.now,
      });
    } catch (error) {
      lastError = error instanceof ProviderError
        ? error
        : new ProviderError('provider_unavailable', 'Provider request failed.', { retryable: false });
      break;
    }

    let text = result.text;
    let validation = validateGeneratedText({
      endpoint,
      text,
      maxChars: context.maxChars,
      requiredMentions: context.requiredMentions,
      topic: context.topic,
      globalLinks: context.globalLinks,
    });

    if (!validation.ok && endpoint === 'stream' && validation.code === 'required_mention_missing') {
      const repaired = repairRequiredMentions(
        text,
        context.requiredMentions.map((mention) => mention.needle),
        context.maxChars,
      );
      if (repaired.ok) {
        text = repaired.text;
        validation = validateGeneratedText({
          endpoint,
          text,
          maxChars: context.maxChars,
          requiredMentions: context.requiredMentions,
          topic: context.topic,
          globalLinks: context.globalLinks,
        });
      }
    }

    if (validation.ok) {
      providerSuccess = { ...result, text };
      lastError = null;
      break;
    }

    const validationCode = validation.code === 'provider_empty_response'
      ? 'provider_empty_response'
      : 'provider_bad_response';
    lastError = new ProviderError(validationCode, validation.message ?? 'Reply validation failed.', {
      retryable: false,
    });
    logger.warn('generation_validation_failed', {
      requestId,
      endpoint,
      round: round + 1,
      validationCode: validation.code ?? 'invalid_output',
      provider: result.profile,
      model: result.model,
    });

    if (endpoint === 'autochat' && round === 0 && clock() < deadlineAt) {
      continue;
    }
    break;
  }

  let finalResult = null;
  if (providerSuccess) {
    finalResult = {
      text: providerSuccess.text,
      replyKind: 'generated',
      provider: providerSuccess.profile,
      model: providerSuccess.model,
      fallbackSource: null,
      errorCode: null,
    };
  } else {
    const fallback = selectValidatedFallback({
      db,
      endpoint,
      maxChars: context.maxChars,
      requiredMentions: context.requiredMentions,
      username: input.username,
      topic: context.topic,
      globalLinks: context.globalLinks,
    });
    if (fallback) {
      finalResult = {
        text: fallback.text,
        replyKind: 'fallback',
        provider: fallback.source === 'topic' ? 'topic_fallback' : 'template_fallback',
        model: null,
        fallbackSource: fallback.source,
        errorCode: lastError?.code ?? null,
      };
    }
  }

  if (!finalResult) {
    const code = lastError?.code ?? 'provider_unavailable';
    recordGeneration({
      replyText: null,
      replyKind: null,
      provider: null,
      model: null,
      errorCode: code,
      topicId: context.topic?.id ?? null,
    });
    throw new GenerationError(
      code,
      lastError?.message ?? 'Unable to generate a valid reply.',
      statusForProviderError(code),
    );
  }

  recordGeneration({
    replyText: finalResult.text,
    replyKind: finalResult.replyKind,
    provider: finalResult.provider,
    model: finalResult.model,
    errorCode: finalResult.errorCode,
    topicId: context.topic?.id ?? null,
  });

  logger.info('generation_completed', {
    requestId,
    endpoint,
    replyKind: finalResult.replyKind,
    provider: finalResult.provider,
    model: finalResult.model,
    errorCode: finalResult.errorCode,
    latencyMs: Math.max(0, Math.round(clock() - startedAt)),
  });

  return {
    text: finalResult.text,
    replyKind: finalResult.replyKind,
    requestId,
    provider: finalResult.provider,
    model: finalResult.model,
    fallbackSource: finalResult.fallbackSource,
    errorCode: finalResult.errorCode,
  };
}
