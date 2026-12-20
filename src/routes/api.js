const express = require('express');
const hhApi = require('../services/hh-api');
const tokens = require('../services/token-manager');
const settings = require('../services/settings-manager');
const ai = require('../services/ai-service');
const { mergeAISettings, normalizeMaxResumes, publicAISettings, requireAI } = require('../services/ai-settings');
const { selectResumeIds, validateResumeId, loadResumes } = require('../services/resume-access');
const { exportToExcel, exportTop5Resumes } = require('../utils/excel-export');
const { HttpError, route } = require('../utils/http');

const router = express.Router();
const accessModes = new Set(['search-only', 'warning', 'limit', 'unlimited']);

function checkAuth(req, res, next) {
  req.hhSession = tokens.getSession(req);
  if (!req.hhSession) return next(new HttpError(401, 'Authorization required', { auth_url: '/auth/login' }));
  next();
}

function sendWorkbook(res, buffer, filename) {
  res.type('application/vnd.openxmlformats-officedocument.spreadsheetml.sheet')
    .attachment(`${filename}_${Date.now()}.xlsx`)
    .send(Buffer.from(buffer));
}

function presentAIResume(resume) {
  return {
    title: resume.title,
    name: `${resume.first_name || ''} ${resume.last_name || ''}`.trim(),
    age: resume.age,
    area: resume.area?.name,
    salary: resume.salary
  };
}

router.get('/vacancies', route(async (req, res) => res.json(await hhApi.searchVacancies(req.query))));
router.get('/dictionaries', route(async (req, res) => res.json(await hhApi.getDictionaries())));
router.get('/dictionaries/areas', route(async (req, res) => res.json(await hhApi.getAreas())));
router.get('/dictionaries/professional_roles', route(async (req, res) => res.json(await hhApi.getProfessionalRoles())));
router.get('/dictionaries/industries', route(async (req, res) => res.json(await hhApi.getIndustries())));

router.use(checkAuth);

router.get('/resumes', route(async (req, res) => {
  const { userId } = req.hhSession;
  const accessToken = await tokens.getAccessToken(req.hhSession);
  const data = await hhApi.searchResumes(req.query, accessToken);
  settings.incrementViewCount(userId);
  res.json({ ...data, _usage: settings.getUsageStats(userId) });
}));

router.post('/resumes/:id', route(async (req, res) => {
  const resumeId = validateResumeId(req.params.id);
  const [result] = await loadResumes(req.hhSession, [resumeId], req.body?.confirmed);
  if (result.error) throw result.error;

  const usage = settings.getUsageStats(req.hhSession.userId);
  res.json({
    ...result.data,
    _cached: result.cached,
    _usage: usage,
    _limitWarning: !result.cached && usage.accessMode === 'limit' && usage.remainingContacts <= 3
      ? usage.remainingContacts : null
  });
}));

router.get('/settings', (req, res) => {
  const { userId } = req.hhSession;
  const { accessMode, dailyContactLimit } = settings.getUserSettings(userId);
  res.json({ settings: { accessMode, dailyContactLimit }, usage: settings.getUsageStats(userId) });
});

router.post('/settings', (req, res) => {
  const { accessMode, dailyContactLimit } = req.body || {};
  if (!accessModes.has(accessMode)) throw new HttpError(400, 'Invalid access mode');

  const limit = typeof dailyContactLimit === 'string' && /^\d+$/.test(dailyContactLimit)
    ? Number(dailyContactLimit) : dailyContactLimit;
  if (accessMode === 'limit' && (!Number.isInteger(limit) || limit < 1 || limit > 100)) {
    throw new HttpError(400, 'Limit must be between 1 and 100');
  }

  const saved = settings.updateAccessMode(req.hhSession.userId, accessMode, limit ?? null);
  res.json({ success: true, settings: { accessMode: saved.accessMode, dailyContactLimit: saved.dailyContactLimit } });
});

router.get('/usage', (req, res) => res.json(settings.getUsageStats(req.hhSession.userId)));
router.get('/history', (req, res) => {
  const page = hhApi.integerParam(req.query.page, 0, 0);
  const perPage = hhApi.integerParam(req.query.per_page, 20, 1, 100);
  res.json(settings.getViewHistory(req.hhSession.userId, page, perPage));
});
router.post('/cache/clear', (req, res) => res.json(settings.clearCache(req.hhSession.userId)));

router.get('/me', route(async (req, res) => {
  const accessToken = await tokens.getAccessToken(req.hhSession);
  res.json(await hhApi.getMe(accessToken));
}));

router.post('/export', route(async (req, res) => {
  const { items, type = 'vacancies' } = req.body || {};
  if (!['vacancies', 'resumes'].includes(type)) throw new HttpError(400, 'Invalid export type');
  if (!Array.isArray(items) || items.length === 0 || items.length > 100 ||
      items.some(item => !item || typeof item !== 'object' || Array.isArray(item))) {
    throw new HttpError(400, 'Expected 1–100 items to export');
  }
  sendWorkbook(res, await exportToExcel(items, type), type);
}));

router.post('/export-top5', route(async (req, res) => {
  const ids = selectResumeIds(req.body?.resumeIds, 5);
  const results = await loadResumes(req.hhSession, ids, req.body?.confirmed);
  const resumes = results.filter(result => !result.error).map(result => result.data);
  if (!resumes.length) throw results[0].error;

  res.set('X-HR-Exported-Count', String(resumes.length));
  sendWorkbook(res, await exportTop5Resumes(resumes), 'top5_resumes');
}));

router.get('/ai/settings', (req, res) => res.json(publicAISettings(settings.getAISettings(req.hhSession.userId))));
router.post('/ai/settings', (req, res) => {
  const { userId } = req.hhSession;
  const current = settings.getAISettings(userId);
  const updated = settings.updateAISettings(userId, mergeAISettings(current, req.body));
  res.json({ success: true, aiSettings: publicAISettings(updated) });
});
router.get('/ai/providers', (req, res) => res.json(ai.getProviders()));
router.get('/ai/default-prompt', (req, res) => res.json({ prompt: ai.getDefaultPrompt() }));

router.post('/ai/test-connection', route(async (req, res) => {
  const stored = settings.getAISettings(req.hhSession.userId);
  const aiSettings = mergeAISettings(stored, req.body || {});
  requireAI(aiSettings);
  res.json(await ai.testConnection(aiSettings));
}));

router.post('/ai/analyze-resume/:resumeId', route(async (req, res) => {
  const resumeId = validateResumeId(req.params.resumeId);
  const aiSettings = settings.getAISettings(req.hhSession.userId);
  requireAI(aiSettings);
  const [result] = await loadResumes(req.hhSession, [resumeId], req.body?.confirmed);
  if (result.error) throw result.error;
  const resume = result.data;
  const analysis = await ai.analyzeResume(aiSettings, ai.formatResumeForAnalysis(resume));
  res.json({ resumeId, analysis, resume: presentAIResume(resume) });
}));

router.post('/ai/analyze-resumes', route(async (req, res) => {
  const aiSettings = settings.getAISettings(req.hhSession.userId);
  requireAI(aiSettings);
  const ids = selectResumeIds(req.body?.resumeIds, normalizeMaxResumes(aiSettings.maxResumes));
  const candidates = await loadResumes(req.hhSession, ids, req.body?.confirmed);
  const results = [];
  const failures = [];
  for (const { resumeId, data: resume, error } of candidates) {
    if (error) {
      failures.push({ resumeId, error: error.message });
      continue;
    }
    try {
      const analysis = await ai.analyzeResume(aiSettings, ai.formatResumeForAnalysis(resume));
      results.push({ resumeId, analysis, resume: presentAIResume(resume) });
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      failures.push({ resumeId, error: error.message });
    }
  }

  results.sort((a, b) => b.analysis.score - a.analysis.score);
  res.json({ total: ids.length, analyzed: results.length, failed: failures.length, failures, results });
}));

function templateFields(body, nameRequired) {
  const { name, params } = body || {};
  if ((nameRequired || name !== undefined) &&
      (typeof name !== 'string' || !name.trim() || name.trim().length > 120)) {
    throw new HttpError(400, 'Template name must be 1–120 characters');
  }
  if ((nameRequired || params !== undefined) && (!params || typeof params !== 'object' || Array.isArray(params))) {
    throw new HttpError(400, 'Invalid search parameters');
  }
  return { name: name?.trim(), params };
}

router.get('/templates', (req, res) => res.json(settings.getTemplates(req.hhSession.userId)));
router.post('/templates', (req, res) => {
  const { name, params } = templateFields(req.body, true);
  res.json({ success: true, template: settings.saveTemplate(req.hhSession.userId, name, params) });
});
router.put('/templates/:id', (req, res) => {
  const { name, params } = templateFields(req.body, false);
  const template = settings.updateTemplate(req.hhSession.userId, req.params.id, name, params);
  if (!template) throw new HttpError(404, 'Template not found');
  res.json({ success: true, template });
});
router.delete('/templates/:id', (req, res) => {
  if (!settings.deleteTemplate(req.hhSession.userId, req.params.id)) throw new HttpError(404, 'Template not found');
  res.json({ success: true });
});
router.get('/templates/:id', (req, res) => {
  const template = settings.getTemplate(req.hhSession.userId, req.params.id);
  if (!template) throw new HttpError(404, 'Template not found');
  res.json(template);
});

module.exports = router;
