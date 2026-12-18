'use strict';
// Shared by the mail and calendar routers (features/mail, features/calendar) and the accounts config route.

/**
 * Reject after `ms` so one hanging account doesn't hold up an aggregate response
 * (the others are answered; that account shows the error).
 */
const ACCOUNT_TIMEOUT_MS = 20_000;
function withTimeout(promise, ms = ACCOUNT_TIMEOUT_MS) {
  let timer;
  const timeout = new Promise((_, reject) => {
    timer = setTimeout(() => reject(new Error(`No answer within ${Math.round(ms / 1000)} s`)), ms);
  });
  return Promise.race([promise, timeout]).finally(() => clearTimeout(timer));
}

/** Validate an IANA timezone string using Intl (Node 18+). Returns error message or null. */
function validateTz(tz) {
  if (!tz) return null;
  try {
    const valid = Intl.supportedValuesOf('timeZone');
    return valid.includes(tz) ? null : `Unknown timezone: ${tz}`;
  } catch {
    return null; // Node version without Intl.supportedValuesOf — skip validation
  }
}

module.exports = { ACCOUNT_TIMEOUT_MS, withTimeout, validateTz };
