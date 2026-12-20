const ai = require('./ai-service');
const { HttpError } = require('../utils/http');

function textField(value, fallback, max) {
  if (value === undefined) return fallback ?? null;
  if (value === null || value === '') return null;
  if (typeof value !== 'string' || value.length > max) throw new HttpError(400, 'Invalid AI settings');
  return value.trim() || null;
}

function mergeAISettings(previous, input) {
  if (!input || typeof input !== 'object' || Array.isArray(input) ||
      (input.enabled !== undefined && typeof input.enabled !== 'boolean') ||
      (input.clearApiKey !== undefined && typeof input.clearApiKey !== 'boolean')) {
    throw new HttpError(400, 'Invalid AI settings');
  }
  const provider = textField(input.provider, previous.provider, 32);
  if (provider && !ai.isProvider(provider)) throw new HttpError(400, 'Unknown AI provider');

  const providerUnchanged = provider === previous.provider;
  const key = textField(input.apiKey, null, 4096);
  if (key && (!provider || /\s/.test(key))) throw new HttpError(400, 'Invalid AI API key');

  const maxResumes = input.maxResumes ?? normalizeMaxResumes(previous.maxResumes);
  if (!Number.isInteger(maxResumes) || maxResumes < 1 || maxResumes > 50) {
    throw new HttpError(400, 'Maximum number of resumes must be between 1 and 50');
  }
  return {
    enabled: input.enabled ?? previous.enabled === true,
    provider,
    apiKey: input.clearApiKey ? null : key || (providerUnchanged ? previous.apiKey : null) || null,
    model: textField(input.model, providerUnchanged ? previous.model : null, 256),
    prompt: textField(input.prompt, previous.prompt, 20_000),
    maxResumes,
    requirements: textField(input.requirements, previous.requirements, 30_000)
  };
}

function normalizeMaxResumes(max) {
  return Number.isInteger(max) && max > 0 ? Math.min(max, 50) : 20;
}

function publicAISettings(settings) {
  const { enabled, provider, apiKey, model, prompt, requirements } = settings;
  return { enabled, provider, hasApiKey: Boolean(apiKey), model, prompt, requirements,
    maxResumes: normalizeMaxResumes(settings.maxResumes) };
}

function requireAI(settings) {
  if (!settings.enabled || !ai.isProvider(settings.provider) || !settings.model || !settings.apiKey) {
    throw new HttpError(400, 'AI analysis not configured');
  }
}

module.exports = { mergeAISettings, normalizeMaxResumes, publicAISettings, requireAI };
