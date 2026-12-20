const config = require('../config');
const { HttpError, fetchUpstream, readUpstreamJson } = require('../utils/http');

const vacancyFilters = [
  'text', 'area', 'schedule', 'experience', 'currency',
  'employment', 'label'
];
const resumeFilters = [
  ...vacancyFilters, 'salary_from', 'salary_to', 'age_from', 'age_to', 'gender', 'education', 'professional_role',
  'employer_industry', 'only_with_salary', 'order_by'
];

function integerParam(value, fallback, min, max = Number.MAX_SAFE_INTEGER) {
  const number = typeof value === 'string' && /^\d+$/.test(value) ? Number(value) : value;
  return Number.isSafeInteger(number) ? Math.min(max, Math.max(min, number)) : fallback;
}

function vacancySearch(params) {
  const labels = Array.isArray(params.label) ? params.label : [params.label];
  return request(searchEndpoint('vacancies', {
    ...params,
    salary: params.salary || params.salary_from || params.salary_to,
    label: labels.map(label => label === 'not_from_recruitment_agency' ? 'not_from_agency' : label)
  }, [...vacancyFilters, 'salary']));
}

function searchEndpoint(type, params, filters) {
  const query = new URLSearchParams();
  for (const key of filters) {
    const values = Array.isArray(params[key]) ? params[key] : [params[key]];
    for (const value of values) {
      if (typeof value === 'string' && value) query.append(key, value);
    }
  }
  query.set('page', integerParam(params.page, 0, 0));
  query.set('per_page', integerParam(params.per_page, 20, 1, 100));
  return `/${type}?${query}`;
}

async function request(endpoint, accessToken) {
  const headers = { Accept: 'application/json', 'HH-User-Agent': config.HH_USER_AGENT };
  if (accessToken) headers.Authorization = `Bearer ${accessToken}`;

  const response = await fetchUpstream(config.HH_API_BASE + endpoint, { headers }, 'HH');
  if (!response.ok) {
    const status = response.status >= 400 && response.status < 500 ? response.status : 502;
    throw new HttpError(status, `HH API error (HTTP ${response.status})`,
      status === 401 ? { auth_url: '/auth/login' } : undefined);
  }
  return readUpstreamJson(response, 'HH');
}

module.exports = {
  searchVacancies: vacancySearch,
  searchResumes: (params, accessToken) => request(searchEndpoint('resumes', params, resumeFilters), accessToken),
  async getResume(id, accessToken) {
    const resume = await request(`/resumes/${encodeURIComponent(id)}`, accessToken);
    if (!resume || typeof resume !== 'object' || Array.isArray(resume) || typeof resume.id !== 'string') {
      throw new HttpError(502, 'HH returned an invalid resume');
    }
    return resume;
  },
  getDictionaries: () => request('/dictionaries'),
  getAreas: () => request('/areas'),
  getProfessionalRoles: () => request('/professional_roles'),
  getIndustries: () => request('/industries'),
  getMe: accessToken => request('/me', accessToken),
  integerParam
};
