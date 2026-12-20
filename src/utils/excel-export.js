const writeExcelFile = require('write-excel-file/node');
const { getResumeSkills, formatSalary } = require('./resume-fields');

function text(value) {
  return typeof value === 'string' || typeof value === 'number' ? String(value).slice(0, 32_767) : '';
}

function fullName(resume) {
  return `${text(resume.first_name)} ${text(resume.last_name)}`.trim();
}

function age(resume) {
  return resume.age == null ? '' : `${text(resume.age)} лет`;
}

function lastJob(resume) {
  const job = resume.experience?.[0];
  return [text(job?.position), text(job?.company)].filter(Boolean).join(' в ');
}

function totalExperience(resume) {
  const months = resume.total_experience?.months;
  return Number.isFinite(months) ? `${Math.floor(months / 12)} лет ${months % 12} мес.` : '';
}

function cells(values) {
  return values.map(value => Number.isFinite(value)
    ? { type: Number, value } : { type: String, value: text(value) });
}

function sheet(name, headers, widths, rows, backgroundColor = '#FF9800') {
  return {
    sheet: name,
    columns: widths.map(width => ({ width })),
    data: [
      headers.map(value => ({ value, type: String, fontWeight: 'bold', backgroundColor })),
      ...rows.map(cells)
    ]
  };
}

async function exportToExcel(items, type) {
  const rows = type === 'resumes'
    ? sheet('Резюме',
      ['ФИО', 'Должность', 'Зарплата', 'Опыт работы', 'Возраст', 'Регион', 'График', 'Образование', 'Последнее место работы', 'Ссылка'],
      [30, 40, 20, 20, 10, 25, 15, 20, 40, 50],
      items.map(item => [
        fullName(item), item.title, formatSalary(item.salary), totalExperience(item) || 'Не указан',
        age(item), item.area?.name, item.schedule?.name, item.education?.level?.name,
        lastJob(item), item.alternate_url
      ]))
    : sheet('Вакансии',
      ['Название', 'Работодатель', 'Зарплата', 'Регион', 'График', 'Опыт', 'Тип занятости', 'Ссылка'],
      [40, 30, 25, 25, 15, 15, 15, 50],
      items.map(item => [
        item.name, item.employer?.name, formatSalary(item.salary_range ?? item.salary), item.area?.name,
        item.schedule?.name, item.experience?.name || 'Не имеет значения',
        item.employment?.name, item.alternate_url
      ]));
  return writeExcelFile(rows.data, { sheet: rows.sheet, columns: rows.columns }).toBuffer();
}

function resumeSheet(resume, index) {
  const name = fullName(resume).replace(/[\\/?*\[\]:\x00-\x1f]/g, '').trim();
  const sheetName = `${index + 1}. ${name || `Кандидат ${index + 1}`}`.slice(0, 31).replace(/'+$/, '');
  const rows = [
    ['ФИО', fullName(resume)],
    ['Должность', resume.title],
    ['Возраст', age(resume)],
    ['Город', resume.area?.name],
    ['Готовность к переезду', resume.relocation?.name],
    ['Готовность к командировкам', resume.business_trip_readiness?.name],
    [],
    ['Зарплата', formatSalary(resume.salary)],
    ['Общий опыт', totalExperience(resume) || 'Без опыта']
  ];

  if (resume.education) {
    rows.push([], ['=== ОБРАЗОВАНИЕ ==='], ['Уровень', resume.education.level?.name]);
    for (const education of Array.isArray(resume.education.primary) ? resume.education.primary : []) {
      if (!education) continue;
      rows.push(['Учебное заведение', education.name]);
      if (education.year) rows.push(['Год окончания', education.year]);
    }
  }

  if (Array.isArray(resume.experience) && resume.experience.length) {
    rows.push([], ['=== ОПЫТ РАБОТЫ ===']);
    resume.experience.forEach((job, i) => {
      if (!job) return;
      rows.push([], [`Место работы #${i + 1}`], ['Компания', job.company], ['Должность', job.position]);
      if (Array.isArray(job.industries)) {
        rows.push(['Отрасль', job.industries.map(item => text(item?.name)).filter(Boolean).join(', ')]);
      }
      if (job.start) rows.push(['Период', `${text(job.start)} — ${text(job.end) || 'по наст. время'}`]);
      if (job.description) rows.push(['Описание', text(job.description).slice(0, 500)]);
    });
  }

  const skills = getResumeSkills(resume);
  if (skills.length) rows.push([], ['Ключевые навыки', skills.join(', ')]);
  const sites = Array.isArray(resume.site) ? resume.site.map(item => text(item?.url)) : [text(resume.site)];
  if (sites.some(Boolean)) rows.push(['Сайты', sites.filter(Boolean).join(', ')]);
  const licenses = Array.isArray(resume.driver_license_types)
    ? resume.driver_license_types : resume.driver_license?.type;
  if (Array.isArray(licenses)) {
    rows.push(['Водительские права', licenses.map(item => text(item?.id ?? item)).filter(Boolean).join(', ')]);
  }
  rows.push([], ['Ссылка на резюме', resume.alternate_url]);

  return { sheet: sheetName, columns: [{ width: 30 }, { width: 70 }], data: rows.map(cells) };
}

async function exportTop5Resumes(resumes) {
  const summary = sheet('Сравнение кандидатов',
    ['#', 'ФИО', 'Должность', 'Возраст', 'Опыт', 'Зарплата', 'Регион', 'Образование', 'Последнее место', 'Ключевые навыки'],
    [5, 30, 35, 10, 15, 20, 20, 20, 35, 40],
    resumes.map((resume, i) => [
      i + 1, fullName(resume), resume.title, age(resume), totalExperience(resume), formatSalary(resume.salary),
      resume.area?.name, resume.education?.level?.name, lastJob(resume), getResumeSkills(resume).slice(0, 5).join(', ').slice(0, 100)
    ]), '#4CAF50');
  return writeExcelFile([summary, ...resumes.map(resumeSheet)]).toBuffer();
}

module.exports = { exportToExcel, exportTop5Resumes };
