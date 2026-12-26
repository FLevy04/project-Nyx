import { createHash, timingSafeEqual } from 'node:crypto';

/**
 * Constant-time token comparison that does not leak length differences.
 *
 * @param {string} expected
 * @param {string} actual
 * @returns {boolean}
 */
export function secureCompare(expected, actual) {
  if (typeof expected !== 'string' || typeof actual !== 'string' || !expected || !actual) {
    return false;
  }
  const expectedHash = createHash('sha256').update(expected, 'utf8').digest();
  const actualHash = createHash('sha256').update(actual, 'utf8').digest();
  return timingSafeEqual(expectedHash, actualHash);
}

/**
 * The admin area is only enabled when ADMIN_TOKEN is configured.
 *
 * @param {{ adminToken?: string }} config
 * @returns {boolean}
 */
export function isAdminEnabled(config) {
  return typeof config?.adminToken === 'string' && config.adminToken.length > 0;
}

/**
 * Verify the X-Admin-Token header against ADMIN_TOKEN using constant-time
 * comparison. Always returns false when the admin area is disabled.
 *
 * @param {{ adminToken?: string }} config
 * @param {string} providedToken
 * @returns {boolean}
 */
export function verifyAdminToken(config, providedToken) {
  if (!isAdminEnabled(config)) return false;
  return secureCompare(config.adminToken, providedToken);
}
