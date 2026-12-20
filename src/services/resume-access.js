const hhApi = require('./hh-api');
const settings = require('./settings-manager');
const { getAccessToken } = require('./token-manager');
const { HttpError } = require('../utils/http');

const queues = new Map();

function validateResumeId(id) {
  if (typeof id !== 'string' || !/^[a-zA-Z0-9_-]{1,128}$/.test(id)) {
    throw new HttpError(400, 'Invalid resume ID');
  }
  return id;
}

function selectResumeIds(ids, max) {
  if (!Array.isArray(ids) || ids.length === 0) {
    throw new HttpError(400, 'No resume IDs provided');
  }
  return [...new Set(ids.slice(0, max).map(validateResumeId))];
}

async function loadResumes(session, resumeIds, confirmed) {
  const { userId } = session;
  const previous = queues.get(userId) || Promise.resolve();

  // Serialize cache misses and quota updates per account, not per browser.
  const pending = previous.then(() => loadInOrder(session, resumeIds, confirmed));
  const tail = pending.catch(() => {});
  queues.set(userId, tail);
  try {
    return await pending;
  } finally {
    if (queues.get(userId) === tail) queues.delete(userId);
  }
}

async function loadInOrder(session, resumeIds, confirmed) {
  const { userId } = session;
  const usage = settings.getUsageStats(userId);
  if (usage.accessMode === 'search-only') {
    throw new HttpError(403, 'Открытие полных резюме отключено в настройках', {
      reason: 'search-only',
      redirectUrl: `https://hh.ru/resume/${resumeIds[0]}`
    });
  }

  const cached = resumeIds.map(resumeId => settings.getCachedResume(userId, resumeId));
  const misses = cached.filter(entry => !entry.cached).length;
  if (usage.accessMode === 'limit' && misses > usage.remainingContacts) {
    throw new HttpError(403, 'Не хватает дневного лимита для открытия резюме', {
      reason: 'limit-exceeded',
      limit: usage.contactLimit,
      used: usage.contactsOpenedToday,
      stats: usage
    });
  }
  if (usage.accessMode === 'warning' && misses && confirmed !== true) {
    throw new HttpError(403, 'Требуется подтверждение открытия полных резюме', {
      reason: 'confirmation-required'
    });
  }

  const accessToken = misses ? await getAccessToken(session) : null;
  const results = [];
  for (let i = 0; i < resumeIds.length; i++) {
    const resumeId = resumeIds[i];
    if (cached[i].cached) {
      results.push({ resumeId, data: cached[i].data, cached: true });
      continue;
    }

    let data;
    try {
      data = await hhApi.getResume(resumeId, accessToken);
    } catch (error) {
      if (!(error instanceof HttpError)) throw error;
      results.push({ resumeId, error });
      continue;
    }
    settings.incrementContactUsage(userId);
    settings.cacheResume(userId, resumeId, data);
    results.push({ resumeId, data, cached: false });
  }
  return results;
}

module.exports = { validateResumeId, selectResumeIds, loadResumes };
