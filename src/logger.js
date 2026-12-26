/**
 * @param {string} text
 * @param {string[]} secrets
 * @returns {string}
 */
export function redactString(text, secrets) {
  let output = String(text);
  const sortedSecrets = [...secrets]
    .filter((secret) => typeof secret === 'string' && secret.length > 0)
    .sort((a, b) => b.length - a.length);

  for (const secret of sortedSecrets) {
    output = output.split(secret).join('[REDACTED]');
  }

  output = output.replace(
    /(authorization\s*[:=]\s*)(bearer\s+)?[^\s,;]+/gi,
    '$1$2[REDACTED]',
  );
  output = output.replace(/(x-api-key\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]');
  output = output.replace(/(x-admin-token\s*[:=]\s*)[^\s,;]+/gi, '$1[REDACTED]');

  return output;
}

/**
 * @param {unknown} value
 * @param {string[]} secrets
 * @returns {unknown}
 */
function redactValue(value, secrets) {
  if (typeof value === 'string') return redactString(value, secrets);
  if (value instanceof Error) {
    return {
      name: value.name,
      message: redactString(value.message, secrets),
    };
  }
  if (Array.isArray(value)) return value.map((item) => redactValue(item, secrets));
  if (value && typeof value === 'object') {
    /** @type {Record<string, unknown>} */
    const result = {};
    for (const [key, item] of Object.entries(value)) {
      result[key] = redactValue(item, secrets);
    }
    return result;
  }
  return value;
}

/**
 * Create a small structured logger that redacts configured secrets.
 *
 * @param {{ sink?: (line: string) => void, secrets?: string[] }} [options]
 */
export function createLogger(options = {}) {
  const sink = options.sink ?? ((line) => process.stdout.write(`${line}\n`));
  const secrets = options.secrets ?? [];

  /**
   * @param {'info' | 'warn' | 'error'} level
   * @param {string} event
   * @param {Record<string, unknown>} [fields]
   */
  function log(level, event, fields = {}) {
    const payload = {
      time: new Date().toISOString(),
      level,
      event,
      ...redactValue(fields, secrets),
    };
    sink(redactString(JSON.stringify(payload), secrets));
  }

  return {
    info(event, fields) {
      log('info', event, fields);
    },
    warn(event, fields) {
      log('warn', event, fields);
    },
    error(event, fields) {
      log('error', event, fields);
    },
  };
}
