const express = require('express');
const config = require('../config');
const tokens = require('../services/token-manager');
const hhApi = require('../services/hh-api');
const { HttpError, route } = require('../utils/http');

const router = express.Router();

router.get('/login', (req, res) => {
  if (!config.HH_OAUTH_ENABLED) return res.redirect('/?error=hh_not_configured');
  const authUrl = new URL(config.HH_OAUTH_AUTHORIZE);
  authUrl.search = new URLSearchParams({
    response_type: 'code',
    client_id: config.HH_CLIENT_ID,
    redirect_uri: config.REDIRECT_URI,
    state: tokens.issueState(res)
  });
  res.redirect(authUrl.href);
});

router.get('/callback', route(async (req, res) => {
  if (!config.HH_OAUTH_ENABLED) return res.redirect('/?error=hh_not_configured');
  if (!tokens.verifyState(req, res)) return res.redirect('/?error=invalid_oauth_state');
  const { code, error } = req.query;
  if (error || typeof code !== 'string' || !code) return res.redirect('/?error=hh_login_denied');

  try {
    const auth = await tokens.exchangeTokens('authorization_code', { code, redirect_uri: config.REDIRECT_URI });
    const profile = await hhApi.getMe(auth.accessToken);
    const employer = String(profile?.employer?.id ?? '');
    const manager = String(profile?.manager?.id ?? profile?.id ?? '');
    if (profile?.is_employer !== true || !/^\d+$/.test(employer) || !/^\d+$/.test(manager)) {
      return res.redirect('/?error=hh_employer_required');
    }
    tokens.createSession(req, res, `e${employer}-m${manager}`, auth);
    res.redirect('/?auth=success');
  } catch {
    res.redirect('/?error=hh_login_failed');
  }
}));

router.get('/status', (req, res) => {
  const session = tokens.getSession(req);
  res.json({
    authenticated: Boolean(session),
    expires_at: session ? new Date(session.tokens.expiresAt).toISOString() : null
  });
});

router.post('/refresh', route(async (req, res) => {
  const session = tokens.getSession(req);
  if (!session) throw new HttpError(401, 'Authorization required', { auth_url: '/auth/login' });
  await tokens.getAccessToken(session);
  res.json({ success: true, expires_at: new Date(session.tokens.expiresAt).toISOString() });
}));

router.post('/logout', (req, res) => {
  tokens.endSession(req, res);
  res.sendStatus(204);
});

module.exports = router;
