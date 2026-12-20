const assert = require('node:assert/strict');
const { readFileSync } = require('node:fs');
const { runInNewContext } = require('node:vm');
const { test } = require('node:test');

const source = readFileSync('public/js/app.js', 'utf8');

function clientContext() {
  const values = {
    URL,
    URLSearchParams,
    document: {
      addEventListener() {},
      getElementById() { return null; }
    }
  };
  return runInNewContext(source + '\n({ renderVacancyCard, renderResumeCard, safeHhUrl })', values);
}

test('browser cards retain ordinary punctuation as text and generate safe HH links', () => {
  const { renderVacancyCard, renderResumeCard, safeHhUrl } = clientContext();
  const vacancy = renderVacancyCard({
    name: 'R&D "Manager" <Team>',
    alternate_url: 'https://hh.ru/vacancy/10',
    salary_range: { from: 100, to: 200, currency: 'RUR' }
  });
  assert.match(vacancy, /R&amp;D &quot;Manager&quot; &lt;Team&gt;/);
  assert.match(vacancy, /100–200 RUR/);
  assert.match(vacancy, /href="https:\/\/hh\.ru\/vacancy\/10"/);
  const resume = renderResumeCard({
    title: "Test O'Neil & team", id: 'alpha', alternate_url: 'https://hh.ru/resume/alpha',
    salary: { amount: 125000, currency: 'RUR' }
  });
  assert.match(resume, /Test O&#39;Neil &amp; team/);
  assert.match(resume, /125000 RUR/);
  assert.match(resume, /data-resume-id="alpha"/);
  assert.doesNotMatch(resume, /onclick/);
  assert.equal(safeHhUrl('https://example.invalid/item'), '');
});

test('AI settings page has separate status elements for connection and analysis', () => {
  const html = readFileSync('public/ai-settings.html', 'utf8');
  const ids = [...html.matchAll(/\bid="([^"]+)"/g)].map(match => match[1]);
  assert.equal(ids.length, new Set(ids).size);
  assert.ok(ids.includes('connectionResult') && ids.includes('analysisResult'));
});
