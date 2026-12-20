const { randomBytes } = require('node:crypto');
const config = require('../config');
const { HttpError, fetchUpstream, readUpstreamJson } = require('../utils/http');

const SESSION_AGE = 30 * 24 * 60 * 60 * 1000;
const STATE_AGE = 10 * 60 * 1000;
const MAX_SESSIONS = 1000;
const prefix = config.SECURE_COOKIES ? '__Host-' : '';
const sessionCookie = prefix + 'hr_session';
const stateCookie = prefix + 'hr_oauth_state';
const cookieOptions = { httpOnly: true, secure: config.SECURE_COOKIES, path: '/' };
const sessions = new Map();

function newId() {
  return randomBytes(32).toString('hex');
}

function readCookie(req, name) {
  for (const pair of (req.get('cookie') || '').split(';')) {
    const [key, value] = pair.trim().split('=');
    if (key === name && /^[a-f0-9]{64}$/.test(value)) return value;
  }
  return null;
}

function issueState(res) {
  const state = newId();
  res.cookie(stateCookie, state, { ...cookieOptions, sameSite: 'lax', maxAge: STATE_AGE });
  return state;
}

function verifyState(req, res) {
  const state = readCookie(req, stateCookie);
  res.clearCookie(stateCookie, { ...cookieOptions, sameSite: 'lax' });
  return state !== null && req.query.state === state;
}

function createSession(req, res, userId, tokens) {
  const now = Date.now();
  for (const [id, session] of sessions) {
    if (session.until <= now) sessions.delete(id);
  }

  sessions.delete(readCookie(req, sessionCookie));
  if (sessions.size >= MAX_SESSIONS) throw new HttpError(503, 'Session capacity reached');
  const id = newId();
  sessions.set(id, { userId, tokens, until: now + SESSION_AGE, refresh: null });
  res.cookie(sessionCookie, id, { ...cookieOptions, sameSite: 'strict', maxAge: SESSION_AGE });
}

function getSession(req) {
  const id = readCookie(req, sessionCookie);
  const session = sessions.get(id);
  if (!session) return null;
  if (session.until <= Date.now() || !session.tokens) {
    sessions.delete(id);
    return null;
  }
  return session;
}

function endSession(req, res) {
  sessions.delete(readCookie(req, sessionCookie));
  res.clearCookie(sessionCookie, { ...cookieOptions, sameSite: 'strict' });
}

async function exchangeTokens(grantType, fields) {
  const response = await fetchUpstream(config.HH_OAUTH_TOKEN, {
    method: 'POST',
    headers: {
      'Content-Type': 'application/x-www-form-urlencoded',
      'HH-User-Agent': config.HH_USER_AGENT
    },
    body: new URLSearchParams({
      grant_type: grantType,
      client_id: config.HH_CLIENT_ID,
      client_secret: config.HH_CLIENT_SECRET,
      ...fields
    })
  }, 'HH OAuth');

  if (!response.ok) {
    const data = await response.json().catch(() => null);
    if (grantType === 'refresh_token' && (
      response.status === 401 || data?.error === 'invalid_grant' ||
      data?.errors?.some?.(error => error?.type === 'oauth' && error.value === 'bad_authorization')
    )) {
      throw new HttpError(401, 'HH session expired', { auth_url: '/auth/login' });
    }
    throw new HttpError(502, `HH OAuth rejected the request (HTTP ${response.status})`);
  }

  const data = await readUpstreamJson(response, 'HH OAuth');
  const expiresIn = Number(data?.expires_in);
  const expiresAt = Date.now() + expiresIn * 1000;
  if (typeof data?.access_token !== 'string' || !data.access_token ||
      typeof data?.refresh_token !== 'string' || !data.refresh_token ||
      !Number.isFinite(expiresIn) || expiresIn <= 0 || expiresAt > 8.64e15) {
    throw new HttpError(502, 'HH OAuth returned invalid tokens');
  }

  return { accessToken: data.access_token, refreshToken: data.refresh_token, expiresAt };
}

async function getAccessToken(session) {
  if (!session?.tokens) throw new HttpError(401, 'Authorization required', { auth_url: '/auth/login' });
  if (session.tokens.expiresAt > Date.now()) return session.tokens.accessToken;

  if (!session.refresh) {
    session.refresh = exchangeTokens('refresh_token', { refresh_token: session.tokens.refreshToken })
      .then(tokens => {
        session.tokens = tokens;
        return tokens.accessToken;
      })
      .catch(error => {
        if (error.status === 401) session.tokens = null;
        throw error;
      })
      .finally(() => { session.refresh = null; });
  }
  return session.refresh;
}

module.exports = { issueState, verifyState, createSession, getSession, endSession, exchangeTokens, getAccessToken };
