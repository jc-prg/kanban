const crypto  = require('crypto');
const express = require('express');
const router  = express.Router();
const { safeEqual, parseCookies, loginState, issueSessionToken, verifySessionToken,
        RATE_MAX, RATE_WINDOW_MS, LOCKOUT_AFTER, LOCKOUT_MS, twoFaRateLimit, revokeAllSessions } = require('../auth');
const { APP_PASSWORD, SESSION_MAX_AGE_MS, SESSION_COOKIE, TWOFA_COOKIE } = require('../config');
const { secEvent, secEventOnce } = require('../seclog');
const { classifyPassword } = require('../pw-class');
const {
  isTwoFactorEnabled, isIntranet, isDeviceTokenValid,
  generateChallenge, discardChallenge, verifyChallenge, isAutoSend, generateDeviceToken, sendCodeEmail,
} = require('../twoFactor');

router.post('/auth', (req, res) => {
  const ip = req.ip;
  const s  = loginState(ip);

  if (Date.now() < s.lockedUntil) {
    secEventOnce(`login-locked:${ip}`, s.lockedUntil - Date.now(), 'auth.locked',
      { req, res, severity: 'medium', status: 429, msg: 'login attempt while locked out' });
    return res.status(429).json({ ok: false, error: 'Too many failed attempts. Try again later.' });
  }
  if (s.count >= RATE_MAX) {
    secEventOnce(`login-rate:${ip}`, s.windowStart + RATE_WINDOW_MS - Date.now(), 'auth.locked',
      { req, res, severity: 'medium', status: 429, msg: 'login rate limit reached' });
    return res.status(429).json({ ok: false, error: 'Too many requests. Try again later.' });
  }

  s.count++;
  const { password } = req.body;
  if (safeEqual(password, APP_PASSWORD)) {
    s.consecutive = 0;
    const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
    res.cookie(SESSION_COOKIE, issueSessionToken(), {
      httpOnly: true, sameSite: 'strict', secure, path: '/',
      maxAge: SESSION_MAX_AGE_MS,
    });
    secEvent('auth.success', { req, user: 'app', msg: 'password login' });
    res.json({ ok: true });
  } else {
    s.consecutive++;
    secEvent('auth.failed', { req, res, severity: 'low', user: 'app', status: 401, msg: 'invalid password',
      data: { consecutive: s.consecutive, ...classifyPassword(password, APP_PASSWORD) } });
    if (s.consecutive >= LOCKOUT_AFTER) {
      s.lockedUntil = Date.now() + LOCKOUT_MS;
      console.warn(`Login locked for IP ${ip} after ${s.consecutive} consecutive failures`);
      secEvent('auth.locked', { req, severity: 'medium', user: 'app', msg: `login locked after ${s.consecutive} consecutive failures`,
        data: { lockout_min: Math.round(LOCKOUT_MS / 60000) } });
    } else {
      console.warn(`Failed login from IP ${ip} (${s.consecutive} consecutive)`);
    }
    res.status(401).json({ ok: false });
  }
});

router.get('/auth/verify', (req, res) => {
  const cookies = parseCookies(req);
  res.json({ ok: verifySessionToken(cookies[SESSION_COOKIE]) });
});

router.post('/auth/logout', (req, res) => {
  secEvent('auth.logout', { req });
  res.clearCookie(SESSION_COOKIE, { path: '/', sameSite: 'strict' });
  res.clearCookie(TWOFA_COOKIE, { path: '/', sameSite: 'strict' });
  res.json({ ok: true });
});

// Invalidate all currently active session tokens immediately.
// Useful after a suspected compromise — forces re-login on all devices.
router.post('/auth/revoke-all', (req, res) => {
  revokeAllSessions();
  secEvent('account.change', { req, severity: 'medium', msg: 'all sessions revoked', tags: ['sessions'] });
  res.clearCookie(SESSION_COOKIE, { path: '/', sameSite: 'strict' });
  res.clearCookie(TWOFA_COOKIE, { path: '/', sameSite: 'strict' });
  res.json({ ok: true });
});

// Returns whether 2FA is still required for this request.
// Requires a valid session (not bypassed by authenticate); bypassed by 2FA middleware.
// Permissions of the caller (MCP server: which tools to offer). Open to scoped access keys.
router.get('/auth/key-info', (req, res) => {
  const { SCOPES } = require('../api-keys');
  if (req.apiKey) {
    const { id, label, boards, access, scopes } = req.apiKey;
    return res.json({ type: 'scoped', id, label, boards, access, scopes });
  }
  res.json({ type: req.authedByApiKey ? 'env' : 'session', boards: '*', access: 'readwrite', scopes: SCOPES });
});

router.get('/auth/check', (req, res) => {
  if (!isTwoFactorEnabled()) return res.json({ ok: true, twoFactorRequired: false });
  const cookies = parseCookies(req);
  const twoFactorRequired = !isIntranet(req.ip) && !isDeviceTokenValid(cookies[TWOFA_COOKIE]);
  res.json({ ok: true, twoFactorRequired, autoSend: isAutoSend() });
});

// Send a 6-digit code to the configured TWO_FA_EMAIL address.
// Only one code per session: while a challenge is pending, further calls return the
// same challengeId without sending another email. Body `{ resend: true }` forces a new code.
router.post('/auth/2fa/send', async (req, res) => {
  if (!isTwoFactorEnabled())
    return res.status(400).json({ error: '2FA is not configured' });
  const session    = parseCookies(req)[SESSION_COOKIE] || '';
  const sessionKey = crypto.createHash('sha256').update(session).digest('hex');
  const force      = req.body?.resend === true;
  const { challengeId, code, isNew } = generateChallenge(sessionKey, { force });
  if (!isNew) return res.json({ challengeId, alreadySent: true });
  try {
    await sendCodeEmail(code);
    res.json({ challengeId });
  } catch (err) {
    discardChallenge(challengeId);
    console.error('2FA send error:', err.message);
    res.status(500).json({ error: `Failed to send code: ${err.message}` });
  }
});

// Verify the submitted code and set an HttpOnly device-token cookie on success.
router.post('/auth/2fa/verify', twoFaRateLimit, (req, res) => {
  if (!isTwoFactorEnabled())
    return res.status(400).json({ error: '2FA is not configured' });
  const { challengeId, code } = req.body || {};
  if (!challengeId || !code)
    return res.status(400).json({ error: 'Missing challengeId or code' });
  if (!verifyChallenge(challengeId, String(code))) {
    secEvent('auth.2fa_failed', { req, res, severity: 'low', user: 'app', status: 401, msg: 'invalid or expired 2fa code' });
    return res.status(401).json({ error: 'Invalid or expired code' });
  }
  let token, days;
  try {
    ({ token, days } = generateDeviceToken());
  } catch (err) {
    console.error('2FA device token error:', err.message);
    return res.status(500).json({ error: `Failed to store device token: ${err.message}` });
  }
  const secure = req.secure || req.headers['x-forwarded-proto'] === 'https';
  res.cookie(TWOFA_COOKIE, token, {
    httpOnly: true,
    sameSite: 'strict',
    secure,
    path: '/',
    maxAge: days * 86400 * 1000,
  });
  secEvent('auth.success', { req, user: 'app', msg: '2fa verified, device token issued', tags: ['2fa'] });
  res.json({ ok: true });
});

module.exports = router;
