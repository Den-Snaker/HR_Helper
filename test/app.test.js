const assert = require('node:assert/strict');
const { once } = require('node:events');
const { mkdtempSync, rmSync, readdirSync, statSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join } = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { test, before, after } = require('node:test');
const { unzipSync, strFromU8 } = require('fflate');

const directory = mkdtempSync(join(tmpdir(), 'hr-helper-test-'));
const testEnv = {
  DATA_DIR: directory,
  HH_CLIENT_ID: 'fixture-client',
  HH_CLIENT_SECRET: 'fixture-secret',
  HH_USER_AGENT: 'HR_Helper-Test/1.0 (test@example.invalid)',
  REDIRECT_URI: 'http://localhost:5001/auth/callback',
  PORT: '0',
  HOST: '127.0.0.1'
};
const previousEnv = Object.fromEntries(Object.keys(testEnv).map(key => [key, process.env[key]]));
Object.assign(process.env, testEnv);

// Importing the application never loads dotenv or starts a listener.
const { createApp } = require('../src/app');
const ai = require('../src/services/ai-service');
const realFetch = globalThis.fetch;
const calls = [];
let server;
let base;

function exampleResume(id) {
  return {
    id,
    title: 'Инженер',
    first_name: 'Тест',
    last_name: "Кандидат & Сын",
    age: 99,
    salary: { amount: 125000, currency: 'RUR' },
    alternate_url: `https://hh.ru/resume/${id}`,
    total_experience: { months: 31 },
    education: { level: { name: 'Высшее' } },
    experience: [{ position: 'Developer', company: 'Fixture', description: 'Проектирование систем' }],
    skills: 'SQL & JavaScript',
    contact: [{ type: { name: 'Эл. почта' }, value: 'candidate@example.invalid' }]
  };
}

async function fakeUpstream(url, options) {
  const request = new URL(url);
  const authorization = options.headers.Authorization;
  calls.push({ request, authorization, body: options.body, options });
  assert.equal(options.redirect, 'error');
  assert.ok(options.signal instanceof AbortSignal);

  if (request.origin === 'https://api.hh.ru') {
    assert.equal(options.headers['HH-User-Agent'], testEnv.HH_USER_AGENT);
    if (request.pathname === '/token') {
      const form = options.body;
      assert.equal(form.get('client_secret'), testEnv.HH_CLIENT_SECRET);
      if (form.get('grant_type') === 'refresh_token') {
        await delay(30);
        const account = form.get('refresh_token').split(':')[1];
        if (account === '92') return Response.json({ error: 'invalid_grant' }, { status: 400 });
        return Response.json({ access_token: `renewed:${account}`, refresh_token: `next:${account}`, expires_in: 3600 });
      }

      assert.equal(form.get('redirect_uri'), testEnv.REDIRECT_URI);
      const account = form.get('code').split('-')[0];
      const expiry = ['91', '92'].includes(account) ? '1' : 3600;
      return Response.json({ access_token: `access:${account}`, refresh_token: `refresh:${account}`, expires_in: expiry });
    }

    if (request.pathname === '/me') {
      const account = authorization.split(':')[1];
      if (account === '0') return Response.json({ id: account, is_employer: false });
      return Response.json({ id: account, is_employer: true, employer: { id: '100' }, manager: { id: account } });
    }
    if (request.pathname === '/vacancies' || request.pathname === '/resumes') {
      if (request.searchParams.get('text') === 'denied') return new Response('PRIVATE upstream body', { status: 403 });
      return Response.json({ items: [], found: 0 });
    }
    if (request.pathname === '/dictionaries') return Response.json({ schedule: [] });
    if (request.pathname.startsWith('/resumes/')) {
      await delay(20);
      const id = request.pathname.split('/').pop();
      if (id === 'missing') return Response.json({}, { status: 404 });
      if (id === 'invalid-response') return new Response('not json', { status: 200 });
      return Response.json(exampleResume(id));
    }
  }
  if (['https://api.deepseek.com/chat/completions', 'https://api.z.ai/api/paas/v4/chat/completions',
    'https://openrouter.ai/api/v1/chat/completions', 'https://ollama.com/v1/chat/completions'].includes(request.href)) {
    const { model, messages } = JSON.parse(options.body);
    if (model === 'broken') return new Response('do not forward this upstream body', { status: 429 });
    if (model === 'empty') return Response.json({ choices: [] });
    const output = messages[1].content === 'Ответь одним словом: OK'
      ? 'OK' : JSON.stringify({ score: 87, recommendation: 'Проверить опыт', strengths: ['SQL'] });
    return Response.json({ choices: [{ message: { content: output } }] });
  }
  // No fallback to the network for unexpected URLs.
  throw new Error('Unmocked upstream request');
}

before(async () => {
  globalThis.fetch = fakeUpstream;
  server = createApp().listen(0, '127.0.0.1');
  await once(server, 'listening');
  base = `http://127.0.0.1:${server.address().port}`;
});

after(async () => {
  globalThis.fetch = realFetch;
  if (server) await new Promise(resolve => server.close(resolve));
  rmSync(directory, { recursive: true, force: true });
  for (const [key, value] of Object.entries(previousEnv)) {
    if (value === undefined) delete process.env[key];
    else process.env[key] = value;
  }
});

function request(path, { session, method = 'GET', body, origin } = {}) {
  const headers = {};
  if (session) headers.Cookie = session;
  if (origin) headers.Origin = origin;
  if (body !== undefined) headers['Content-Type'] = 'application/json';
  return realFetch(base + path, { method, headers, body: body === undefined ? undefined : JSON.stringify(body), redirect: 'manual' });
}

function post(path, session, body, origin = 'http://localhost:5001') {
  return request(path, { method: 'POST', session, body, origin });
}

function findCookie(response, name) {
  return response.headers.getSetCookie().find(c => c.startsWith(name + '='));
}

async function startLogin() {
  const start = await request('/auth/login');
  assert.equal(start.status, 302);
  await start.text();
  const location = new URL(start.headers.get('location'));
  assert.equal(location.origin, 'https://hh.ru');
  assert.equal(location.searchParams.get('redirect_uri'), testEnv.REDIRECT_URI);
  const cookie = findCookie(start, 'hr_oauth_state');
  assert.match(cookie, /HttpOnly; SameSite=Lax/);
  const state = location.searchParams.get('state');
  assert.equal(cookie.split(';')[0], 'hr_oauth_state=' + state);
  return { state, cookie: cookie.split(';')[0] };
}

async function login(account) {
  const { state, cookie } = await startLogin();
  const callback = await request(`/auth/callback?code=${account}-fixture&state=${state}`, { session: cookie });
  assert.equal(callback.headers.get('location'), '/?auth=success');
  await callback.text();
  const session = findCookie(callback, 'hr_session');
  assert.match(session, /HttpOnly; SameSite=Strict/);
  return session.split(';')[0];
}

async function settingsMode(session, accessMode, dailyContactLimit) {
  const response = await post('/api/settings', session, { accessMode, dailyContactLimit });
  assert.equal(response.status, 200);
  return response.json();
}

async function configureAI(session, extra = {}) {
  const response = await post('/api/ai/settings', session, {
    enabled: true, provider: 'deepseek', model: 'deepseek-flash', apiKey: 'fixture-ai-key', ...extra
  });
  assert.equal(response.status, 200);
  return response.json();
}

function recent(start, pathname) {
  return calls.slice(start).filter(call => call.request.pathname === pathname);
}

function workbookFiles(buffer) {
  const chunks = unzipSync(new Uint8Array(buffer));
  return Object.fromEntries(Object.entries(chunks).map(([name, value]) => [name, strFromU8(value)]));
}

test('public search keeps repeated filters and carries no employer token', async () => {
  const session = await login('1');
  const start = calls.length;
  const response = await request('/api/vacancies?area=1&area=2&label=not_from_recruitment_agency&per_page=500&salary_from=120000', { session });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('cache-control'), 'no-store');
  assert.deepEqual((await response.json()).items, []);
  const [call] = recent(start, '/vacancies');
  assert.equal(call.authorization, undefined);
  assert.deepEqual(call.request.searchParams.getAll('area'), ['1', '2']);
  assert.equal(call.request.searchParams.get('per_page'), '100');
  assert.equal(call.request.searchParams.get('label'), 'not_from_agency');
  assert.equal(call.request.searchParams.get('salary'), '120000');
  assert.equal(call.request.searchParams.has('salary_from'), false);
  const resumes = await request('/api/resumes?only_with_salary=false&salary_from=120000', { session });
  assert.equal((await resumes.json())._usage.viewsToday, 1);
  assert.equal(recent(start, '/resumes')[0].request.searchParams.get('only_with_salary'), 'false');
  assert.equal(recent(start, '/resumes')[0].request.searchParams.get('salary_from'), '120000');
});

test('missing OAuth state never exchanges the authorization code', async () => {
  const start = calls.length;
  const { state } = await startLogin();
  const missingCookie = await request(`/auth/callback?code=2-fixture&state=${state}`);
  assert.equal(missingCookie.headers.get('location'), '/?error=invalid_oauth_state');
  await missingCookie.text();
  assert.equal(recent(start, '/token').length, 0);
});

test('OAuth credentials and private settings remain scoped to browser and employer account', async () => {
  const a = await login('10');
  const b = await login('11');
  assert.notEqual(a, b);
  assert.deepEqual(await (await request('/auth/status')).json(), { authenticated: false, expires_at: null });
  assert.equal((await request('/api/settings')).status, 401);

  const start = calls.length;
  await settingsMode(a, 'search-only');
  assert.equal((await (await request('/api/settings', { session: b })).json()).settings.accessMode, 'limit');
  const aMe = await (await request('/api/me', { session: a })).json();
  const bMe = await (await request('/api/me', { session: b })).json();
  assert.equal(aMe.id, '10');
  assert.equal(bMe.id, '11');
  assert.deepEqual(recent(start, '/me').map(call => call.authorization), ['Bearer access:10', 'Bearer access:11']);

  const rejected = await post('/api/settings', a, { accessMode: 'unlimited' }, 'https://other.example.invalid');
  assert.equal(rejected.status, 403);
  assert.equal((await (await request('/api/settings', { session: a })).json()).settings.accessMode, 'search-only');

  assert.equal((await post('/auth/logout', a)).status, 204);
  assert.equal((await request('/api/settings', { session: a })).status, 401);
  assert.equal((await request('/api/settings', { session: b })).status, 200);
  assert.deepEqual(readdirSync(directory).sort(), ['cache', 'settings']);
  if (process.platform !== 'win32') {
    assert.equal(statSync(join(directory, 'settings', 'e100-m10.json')).mode & 0o777, 0o600);
  }
});

test('applicants cannot establish an employer session', async () => {
  const { state, cookie } = await startLogin();
  const response = await request(`/auth/callback?code=0-fixture&state=${state}`, { session: cookie });
  assert.equal(response.headers.get('location'), '/?error=hh_employer_required');
  assert.equal(findCookie(response, 'hr_session'), undefined);
});

test('expired tokens refresh directly once for concurrent requests; invalid refresh ends the session', async () => {
  const a = await login('91');
  const b = await login('92');
  await delay(1100);
  const start = calls.length;
  const responses = await Promise.all([request('/api/resumes', { session: a }), request('/api/me', { session: a })]);
  assert.deepEqual(responses.map(res => res.status), [200, 200]);
  await Promise.all(responses.map(res => res.json()));
  const [call] = recent(start, '/token');
  assert.equal(recent(start, '/token').length, 1);
  assert.equal(call.body.get('grant_type'), 'refresh_token');
  assert.equal(recent(start, '/resumes')[0].authorization, 'Bearer renewed:91');

  const denied = await request('/api/resumes', { session: b });
  assert.equal(denied.status, 401);
  assert.equal((await denied.json()).auth_url, '/auth/login');
  assert.equal((await (await request('/auth/status', { session: b })).json()).authenticated, false);
});

test('HH permission errors do not clear a valid login or echo the upstream response', async () => {
  const session = await login('12');
  const response = await request('/api/resumes?text=denied', { session });
  assert.equal(response.status, 403);
  assert.deepEqual(await response.json(), { error: 'HH API error (HTTP 403)' });
  assert.equal((await (await request('/auth/status', { session })).json()).authenticated, true);
});

test('search-only mode blocks all full-resume paths before reaching HH or AI', async () => {
  const session = await login('20');
  await configureAI(session);
  await settingsMode(session, 'search-only');
  const start = calls.length;
  for (const [path, body] of [
    ['/api/resumes/alpha', { confirmed: true }],
    ['/api/export-top5', { resumeIds: ['alpha'] }],
    ['/api/ai/analyze-resume/alpha', {}],
    ['/api/ai/analyze-resumes', { resumeIds: ['alpha'] }]
  ]) {
    const response = await post(path, session, body);
    assert.equal(response.status, 403);
    assert.equal((await response.json()).reason, 'search-only');
  }
  assert.equal(calls.length, start);
});

test('warning requires explicit confirmation, quota is shared and the cache does not reset it', async () => {
  const session = await login('21');
  await settingsMode(session, 'warning');
  let start = calls.length;
  const warning = await post('/api/resumes/alpha', session, {});
  assert.equal((await warning.json()).reason, 'confirmation-required');
  assert.equal(calls.length, start);
  const approved = await (await post('/api/resumes/alpha', session, { confirmed: true })).json();
  assert.equal(approved._usage.contactsOpenedToday, 1);
  assert.equal(approved._limitWarning, null);

  await settingsMode(session, 'limit', 2);
  const batch = await post('/api/export-top5', session, { resumeIds: ['bravo', 'charlie'] });
  assert.equal(batch.status, 403);
  assert.equal((await batch.json()).reason, 'limit-exceeded');
  assert.equal(recent(start, '/resumes/bravo').length, 0);

  const sameManager = await login('21');
  const responses = await Promise.all([
    post('/api/resumes/bravo', session, {}), post('/api/resumes/charlie', sameManager, {})
  ]);
  assert.deepEqual(responses.map(r => r.status).sort(), [200, 403]);
  await Promise.all(responses.map(r => r.json()));
  start = calls.length;
  const cached = await (await post('/api/resumes/alpha', session, {})).json();
  assert.equal(cached._cached, true);
  assert.equal(cached._usage.remainingContacts, 0);
  assert.equal(calls.length, start);
  assert.equal((await (await post('/api/cache/clear', session)).json()).cleared, 2);
  assert.equal((await (await request('/api/usage', { session })).json()).contactsOpenedToday, 2);
});

test('duplicate IDs use one cache record; malformed/failed reads do not increment the local count', async () => {
  const session = await login('22');
  await configureAI(session);
  const start = calls.length;
  const result = await (await post('/api/ai/analyze-resumes', session, {
    resumeIds: ['alpha', 'alpha', 'missing', 'invalid-response']
  })).json();
  assert.equal(result.total, 3);
  assert.equal(result.analyzed, 1);
  assert.equal(result.failed, 2);
  assert.equal(recent(start, '/resumes/alpha').length, 1);
  assert.equal((await (await request('/api/usage', { session })).json()).contactsOpenedToday, 1);
  const invalid = await post('/api/export-top5', session, { resumeIds: [null] });
  assert.equal(invalid.status, 400);
});

test('AI connection checks are non-mutating and stored keys are not returned or reused for other providers', async () => {
  const session = await login('30');
  const saved = await configureAI(session);
  assert.equal(saved.aiSettings.hasApiKey, true);
  assert.equal(Object.hasOwn(saved.aiSettings, 'apiKey'), false);
  const stored = await (await request('/api/ai/settings', { session })).json();
  assert.deepEqual(stored, saved.aiSettings);

  const start = calls.length;
  const denied = await post('/api/ai/test-connection', session, { provider: 'zai', model: 'glm-5' });
  assert.equal(denied.status, 400);
  assert.equal(calls.length, start);
  const checked = await post('/api/ai/test-connection', session, { provider: 'zai', apiKey: 'draft-fixture', model: 'glm-5' });
  assert.deepEqual(await checked.json(), { success: true, response: 'OK' });
  assert.equal(recent(start, '/api/paas/v4/chat/completions')[0].authorization, 'Bearer draft-fixture');
  assert.deepEqual(await (await request('/api/ai/settings', { session })).json(), stored);

  await post('/api/ai/settings', session, { model: 'broken', apiKey: '' });
  const failure = await post('/api/ai/test-connection', session);
  assert.deepEqual(await failure.json(), { error: 'DeepSeek API error (HTTP 429)' });
  assert.equal(recent(start, '/chat/completions').at(-1).authorization, 'Bearer fixture-ai-key');

  const change = await post('/api/ai/settings', session, { provider: 'ollama', model: 'gemma4:31b' });
  assert.equal((await change.json()).aiSettings.hasApiKey, false);
  const invalid = await post('/api/ai/settings', session, { maxResumes: 51 });
  assert.equal(invalid.status, 400);

  for (const [provider, model, url] of [
    ['openrouter', 'openrouter/auto', 'https://openrouter.ai/api/v1/chat/completions'],
    ['ollama', 'gemma4:31b', 'https://ollama.com/v1/chat/completions']
  ]) {
    const reply = await post('/api/ai/test-connection', session, { provider, model, apiKey: 'fixture-draft' });
    assert.equal(reply.status, 200);
    assert.equal(calls.at(-1).request.href, url);
  }
});

test('AI sends work information with literal placeholders and parses only valid numeric analysis', async () => {
  const session = await login('31');
  await configureAI(session, { prompt: 'Требования: {requirements}; {resume}; ещё раз: {requirements}', requirements: 'A $$ {resume}' });
  const response = await post('/api/ai/analyze-resume/alpha', session, {});
  assert.equal(response.status, 200);
  assert.equal((await response.json()).analysis.score, 87);
  const aiRequest = JSON.parse(calls.at(-1).body);
  const text = aiRequest.messages[1].content;
  assert.equal((text.match(/A \$\$ \{resume\}/g) || []).length, 2);
  assert.match(text, /SQL & JavaScript/);
  assert.doesNotMatch(text, /candidate@example\.invalid|Кандидат & Сын|125000|99 лет/);
  assert.equal(ai.parseAnalysisResult(' `'+'`'+'`json\n{"score":"105", "strengths":"not an array"}\n`'+'`'+'` ').score, 100);
  assert.throws(() => ai.parseAnalysisResult('{"score":"unknown"}'), { status: 502 });
  assert.throws(() => ai.parseAnalysisResult('not JSON'), { status: 502 });
});

test('XLSX files are real multi-sheet workbooks containing plain text and resume salary amounts', async () => {
  const session = await login('40');
  const response = await post('/api/export-top5', session, { resumeIds: ['alpha', 'missing'] });
  assert.equal(response.status, 200);
  assert.equal(response.headers.get('x-hr-exported-count'), '1');
  assert.match(response.headers.get('content-disposition'), /top5_resumes_\d+\.xlsx/);
  const files = workbookFiles(await response.arrayBuffer());
  assert.match(files['xl/workbook.xml'], /Сравнение кандидатов/);
  assert.match(files['xl/workbook.xml'], /1\. Тест Кандидат &amp; Сын/);
  assert.ok(files['xl/worksheets/sheet2.xml']);
  const content = Object.values(files).join('\n');
  assert.match(content, /125000 RUR/);
  assert.match(content, /SQL &amp; JavaScript/);

  const regular = await post('/api/export', session, {
    items: [{ name: 'A & B', salary: { from: 100, to: 200, currency: 'RUR' }, alternate_url: { label: 'ignore object values' } }],
    type: 'vacancies'
  });
  assert.equal(regular.status, 200);
  const workbook = workbookFiles(await regular.arrayBuffer());
  const xml = Object.values(workbook).join('\n');
  assert.match(xml, /Вакансии/);
  assert.match(xml, /A &amp; B/);
  assert.doesNotMatch(xml, /ignore object values|<f[> ]/);
});

test('saved search names round-trip punctuation and stay private', async () => {
  const session = await login('41');
  const other = await login('42');
  const name = `Ночной поиск "QA" & O'Neil`;
  const created = await (await post('/api/templates', session, { name, params: { area: ['1', '2'] } })).json();
  assert.equal(created.template.name, name);
  assert.deepEqual(await (await request('/api/templates', { session: other })).json(), []);
  const renamed = await request('/api/templates/' + created.template.id, {
    method: 'PUT', session, body: { name: 'Новый поиск' }, origin: 'http://localhost:5001'
  });
  assert.equal((await renamed.json()).template.name, 'Новый поиск');
  const removed = await request('/api/templates/' + created.template.id, { method: 'DELETE', session });
  assert.equal(removed.status, 200);
  assert.deepEqual(await (await request('/api/templates', { session })).json(), []);
});
