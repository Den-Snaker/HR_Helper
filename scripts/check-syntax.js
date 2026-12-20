const fs = require('node:fs');
const { join } = require('node:path');
const { Script } = require('node:vm');
const { execFileSync } = require('node:child_process');

let scripts = 0;
for (const directory of ['src', 'public', 'scripts', 'test']) {
  for (const entry of fs.readdirSync(directory, { recursive: true, withFileTypes: true })) {
    if (!entry.isFile()) continue;
    const filename = join(entry.parentPath, entry.name);
    if (filename.endsWith('.js')) {
      execFileSync(process.execPath, ['--check', filename], { stdio: 'inherit' });
      scripts++;
    } else if (filename.endsWith('.html')) {
      const html = fs.readFileSync(filename, 'utf8');
      for (const [index, match] of Array.from(html.matchAll(/<script\b[^>]*>([\s\S]*?)<\/script>/gi)).entries()) {
        if (!match[1].trim()) continue;
        new Script(match[1], { filename: `${filename}:inline:${index + 1}` });
        scripts++;
      }
    }
  }
}
console.log(`Syntax checked: ${scripts} JavaScript files and inline scripts`);
