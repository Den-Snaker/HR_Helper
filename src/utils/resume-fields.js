function getResumeSkills(resume) {
  function normalize(value) {
    if (typeof value === 'string') return value.trim() ? [value.trim()] : [];
    if (!Array.isArray(value)) return [];
    return value
      .map(skill => typeof skill === 'string' ? skill : skill?.name)
      .filter(skill => typeof skill === 'string' && skill.trim())
      .map(skill => skill.trim());
  }
  const keywords = normalize(resume.skill_set);
  return keywords.length ? keywords : normalize(resume.skills);
}

function formatSalary(salary) {
  if (!salary) return 'Не указана';
  const amount = salary.amount ?? salary.from ?? salary.to;
  if (amount == null) return 'Не указана';
  const range = salary.amount == null && salary.from != null && salary.to != null
    ? `${amount}–${salary.to}`
    : amount;
  return `${range} ${salary.currency || 'RUR'}`;
}

module.exports = { getResumeSkills, formatSalary };
