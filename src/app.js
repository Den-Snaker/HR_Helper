const express = require('express');
const path = require('node:path');
const config = require('./config');
const authRoutes = require('./routes/auth');
const apiRoutes = require('./routes/api');
const { HttpError } = require('./utils/http');

function createApp() {
  const app = express();
  app.disable('x-powered-by');
  app.set('query parser', 'simple');

  app.use((req, res, next) => {
    res.set({ 'Referrer-Policy': 'no-referrer', 'X-Content-Type-Options': 'nosniff' });
    next();
  });

  app.use(['/api', '/auth'], (req, res, next) => {
    res.set('Cache-Control', 'no-store');
    const origin = req.get('origin');
    if (!['GET', 'HEAD', 'OPTIONS'].includes(req.method) && origin && origin !== config.APP_ORIGIN) {
      return next(new HttpError(403, 'Cross-origin request rejected'));
    }
    next();
  });

  app.use(express.json({ limit: '100kb' }));
  app.use(express.static(path.join(__dirname, '..', 'public')));
  app.use('/auth', authRoutes);
  app.use('/api', apiRoutes);

  app.use((err, req, res, next) => {
    if (res.headersSent) return next(err);
    if (err instanceof HttpError) {
      return res.status(err.status).json({ error: err.message, ...err.details });
    }
    if (err.status === 400 || err.status === 413) {
      return res.status(err.status).json({ error: 'Invalid request body' });
    }

    // Do not log request data, upstream responses, OAuth credentials or resumes.
    console.error(`Unexpected request error [${err.code || err.name || 'unknown'}]`);
    res.status(500).json({ error: 'Internal server error' });
  });

  return app;
}

module.exports = { createApp };
