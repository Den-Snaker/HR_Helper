const path = require('node:path');

const PORT = Number(process.env.PORT ?? 5001);
if (!Number.isInteger(PORT) || PORT < 0 || PORT > 65535) {
  throw new Error('PORT must be an integer between 0 and 65535');
}

let redirect;
try {
  redirect = new URL(process.env.REDIRECT_URI || `http://localhost:${PORT || 5001}/auth/callback`);
} catch {
  throw new Error('REDIRECT_URI must be an absolute URL');
}
const localHosts = ['localhost', '127.0.0.1', '[::1]'];
if ((redirect.protocol !== 'https:' && !(redirect.protocol === 'http:' && localHosts.includes(redirect.hostname))) ||
    redirect.pathname !== '/auth/callback' || redirect.username || redirect.password || redirect.search || redirect.hash) {
  throw new Error('REDIRECT_URI must point to /auth/callback on HTTPS or loopback HTTP');
}

const HH_CLIENT_ID = process.env.HH_CLIENT_ID?.trim();
const HH_CLIENT_SECRET = process.env.HH_CLIENT_SECRET?.trim();

module.exports = {
  HH_CLIENT_ID,
  HH_CLIENT_SECRET,
  HH_OAUTH_ENABLED: Boolean(HH_CLIENT_ID && HH_CLIENT_SECRET),
  REDIRECT_URI: redirect.href,
  APP_ORIGIN: redirect.origin,
  SECURE_COOKIES: redirect.protocol === 'https:',
  HOST: process.env.HOST || '127.0.0.1',
  PORT,
  DATA_DIR: path.resolve(process.env.DATA_DIR || path.join(__dirname, 'data')),
  HH_API_BASE: 'https://api.hh.ru',
  HH_OAUTH_AUTHORIZE: 'https://hh.ru/oauth/authorize',
  HH_OAUTH_TOKEN: 'https://api.hh.ru/token',
  HH_USER_AGENT: process.env.HH_USER_AGENT || 'HR_Helper/1.0 (https://github.com/Den-Snaker/HR_Helper)'
};
