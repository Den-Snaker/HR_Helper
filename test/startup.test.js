const assert = require('node:assert/strict');
const { spawn } = require('node:child_process');
const { mkdtempSync, rmSync, existsSync } = require('node:fs');
const { tmpdir } = require('node:os');
const { join, resolve } = require('node:path');
const { test } = require('node:test');

test('npm start entry boots without local credentials or a tracked environment file', { timeout: 5000 }, async t => {
  const temp = mkdtempSync(join(tmpdir(), 'hr-helper-startup-'));
  const child = spawn(process.execPath, [resolve('src/server.js')], {
    cwd: temp,
    env: {
      HOST: '127.0.0.1',
      PORT: '0',
      DATA_DIR: join(temp, 'data'),
      NODE_DISABLE_COMPILE_CACHE: '1'
    }
  });
  const exited = new Promise(resolve => child.once('close', resolve));
  t.after(async () => {
    child.kill();
    await exited;
    rmSync(temp, { recursive: true, force: true });
  });

  const base = await new Promise((resolve, reject) => {
    let output = '';
    child.stdout.on('data', chunk => {
      output += chunk;
      const match = /listening on 127\.0\.0\.1:(\d+)/.exec(output);
      if (match) resolve(`http://127.0.0.1:${match[1]}`);
    });
    child.once('error', reject);
    child.once('exit', code => reject(new Error(`Startup exited with code ${code}`)));
  });

  const home = await fetch(base);
  assert.equal(home.status, 200);
  assert.match(await home.text(), /HR Helper/);
  const login = await fetch(base + '/auth/login', { redirect: 'manual' });
  assert.equal(login.headers.get('location'), '/?error=hh_not_configured');
  await login.text();
  assert.equal(existsSync(join(temp, '.env')), false);
  assert.equal(existsSync(join(temp, '.tokens.json')), false);
});
