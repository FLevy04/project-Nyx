import { listAutochatTopics, markAutochatTopicUsed } from '../db/repositories/autochatTopics.js';
import { getEndpointConfig } from '../db/repositories/endpointConfigs.js';
import { listGlobalLinks } from '../db/repositories/globalLinks.js';
import { validateAutochatTopic } from './validators.js';

/**
 * @param {unknown} value
 * @returns {number | null}
 */
function parseTimestamp(value) {
  if (typeof value !== 'string' || !value.trim()) return null;
  const ms = Date.parse(value);
  return Number.isFinite(ms) ? ms : null;
}

/**
 * Pick a topic using weighted random selection while respecting cooldown and
 * avoiding the most recently used topic when another eligible topic exists.
 * Pure helper so deterministic tests can inject random/now.
 *
 * @param {Array<{
 *   id: number,
 *   weight: number,
 *   cooldownMinutes: number,
 *   lastUsedAt: string | null,
 * }>} topics
 * @param {{ nowMs: number, random?: () => number }} options
 * @returns {any | null}
 */
export function chooseWeightedTopic(topics, options) {
  const { nowMs, random = Math.random } = options;
  const active = topics.filter((topic) => topic && topic.weight > 0);
  if (active.length === 0) return null;

  const eligible = active.filter((topic) => {
    const cooldownMs = topic.cooldownMinutes * 60000;
    if (cooldownMs <= 0) return true;
    const lastUsedMs = parseTimestamp(topic.lastUsedAt);
    if (lastUsedMs === null) return true;
    return nowMs - lastUsedMs >= cooldownMs;
  });
  if (eligible.length === 0) return null;

  let candidates = eligible;
  if (eligible.length > 1) {
    let latest = null;
    for (const topic of active) {
      const lastUsedMs = parseTimestamp(topic.lastUsedAt);
      if (lastUsedMs === null) continue;
      if (
        !latest
        || lastUsedMs > latest.lastUsedMs
        || (lastUsedMs === latest.lastUsedMs && topic.id > latest.topic.id)
      ) {
        latest = { topic, lastUsedMs };
      }
    }
    if (latest) {
      const remaining = eligible.filter((topic) => topic.id !== latest.topic.id);
      if (remaining.length > 0) candidates = remaining;
    }
  }

  const totalWeight = candidates.reduce((sum, topic) => sum + topic.weight, 0);
  if (!(totalWeight > 0)) return null;

  const rawRandom = typeof random === 'function' ? Number(random()) : 0;
  const unit = Number.isFinite(rawRandom)
    ? Math.min(Math.max(rawRandom, 0), 1 - Number.EPSILON)
    : 0;
  const target = unit * totalWeight;
  let cumulative = 0;
  for (const topic of candidates) {
    cumulative += topic.weight;
    if (target < cumulative) return topic;
  }
  return candidates[candidates.length - 1];
}

/**
 * Select an eligible enabled autochat topic and record its last_used_at in a
 * short synchronous transaction. Returns null when no topic is eligible.
 *
 * @param {import('node:sqlite').DatabaseSync} db
 * @param {{ now?: () => number, random?: () => number }} [options]
 */
export function selectAutochatTopic(db, options = {}) {
  const now = typeof options.now === 'function' ? options.now : Date.now;
  const random = typeof options.random === 'function' ? options.random : Math.random;
  const nowMs = now();

  db.exec('BEGIN IMMEDIATE;');
  try {
    const endpointConfig = getEndpointConfig(db, 'autochat');
    const globalLinks = listGlobalLinks(db, { enabledOnly: true });
    const topics = listAutochatTopics(db, { enabledOnly: true }).filter((topic) => (
      validateAutochatTopic({
        topic,
        globalLinks,
        maxChars: endpointConfig?.maxChars,
      }).ok
    ));

    const selected = chooseWeightedTopic(topics, { nowMs, random });
    if (!selected) {
      db.exec('COMMIT;');
      return null;
    }

    const usedAt = new Date(nowMs).toISOString();
    markAutochatTopicUsed(db, selected.id, usedAt);
    db.exec('COMMIT;');
    return { ...selected, lastUsedAt: usedAt };
  } catch (error) {
    try {
      db.exec('ROLLBACK;');
    } catch {
      // Preserve original error.
    }
    throw error;
  }
}
