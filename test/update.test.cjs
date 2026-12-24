const { test } = require('node:test');
const assert = require('node:assert/strict');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { active, state } = require('../runtime.cjs');
const { run, readVsix } = require('../update.cjs');

test('VSIX checks, atomic activation, failed upgrades and offline rollback', t => {
  const root = fs.mkdtempSync(path.join(os.tmpdir(), 'eggitor 更新 '));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const dir = path.join(root, 'data');
  const file = path.join(root, 'eggitor.vsix');
  const out = path.join(root, 'extension', 'out');
  fs.mkdirSync(out, { recursive: true });
  const original = active(dir);
  function build(version, socket = original.socket, debug = original.debug, publisher = 'eggy') {
    fs.writeFileSync(path.join(root, 'extension', 'package.json'), JSON.stringify({ name: 'eggitor', publisher, version }));
    fs.writeFileSync(path.join(out, 'websocket_service.js'), socket);
    fs.writeFileSync(path.join(out, 'lua_debug_session.js'), debug);
    execFileSync(path.join(process.env.SystemRoot, 'System32', 'tar.exe'), ['-acf', 'fixture.zip', 'extension'],
      { cwd: root, windowsHide: true });
    fs.renameSync(path.join(root, 'fixture.zip'), file);
  }
  build(original.version);
  assert.deepEqual(readVsix(file), original);
  assert.equal(run('auto', dir, file), '');
  assert.match(run('update', dir, file), /一致/);
  assert(!fs.existsSync(dir));
  build('9.0.0', original.socket + '\n// patch\n');
  assert.match(run('auto', dir, file), /9\.0\.0/);
  assert.match(run('check', dir, file), /9\.0\.0/);
  assert(!fs.existsSync(dir));
  execFileSync('nvim', ['--headless', '-u', 'NONE', '-i', 'NONE', '-n', '-c', 'luafile test/commands.lua', '-c', 'qa!'], {
    cwd: path.join(__dirname, '..'), windowsHide: true, timeout: 30000, encoding: 'utf8',
    env: { ...process.env, NVIM_LOG_FILE: path.join(root, 'nvim.log'), TEST_EGGITOR_DATA: path.join(root, 'nvim'), TEST_EGGITOR_VSIX: file,
      TEST_EGGITOR_VERSION: original.version },
  });
  assert.match(run('auto-update', dir, file), /已更新/);
  assert.deepEqual(active(dir), readVsix(file));
  assert.deepEqual(state(dir).previous, original);
  build('9.0.0', original.socket + '\n// same version, different content\n');
  assert.match(run('auto', dir, file), /:Eggitor update/);
  assert.match(run('auto-update', dir, file), /:Eggitor update/);
  assert.notDeepEqual(active(dir), readVsix(file));
  const saved = fs.readFileSync(path.join(dir, 'runtime.json'));
  build('9.0.1', 'throw new Error("must not run during check")');
  assert.match(run('check', dir, file), /9\.0\.1/);
  assert.throws(() => run('update', dir, file), /must not run/);
  build('9.0.1', original.socket, 'exports.LuaDebugSession = null');
  assert.throws(() => run('update', dir, file));
  build('9.0.1', original.socket, original.debug + '\ndelete exports.LuaDebugSession.prototype.attachRequest');
  assert.throws(() => run('auto-update', dir, file), /attachRequest/);
  build('9.0.1', original.socket, original.debug, 'other');
  assert.throws(() => run('update', dir, file), /eggy.eggitor/);
  build('1.0.0');
  assert.match(run('update', dir, file), /未降级/);
  fs.writeFileSync(file, 'invalid zip');
  assert.throws(() => run('update', dir, file));
  assert.deepEqual(fs.readFileSync(path.join(dir, 'runtime.json')), saved);
  fs.unlinkSync(file);
  assert.match(run('rollback', dir), /已回滚/);
  assert.deepEqual(active(dir), original);
  assert.throws(() => run('rollback', dir), /没有可回滚/);
  build('9.0.0', original.socket + '\n// patch\n');
  assert.equal(run('auto-update', dir, file), '');
  assert.deepEqual(active(dir), original);
  assert.match(run('update', dir, file), /已更新/);
});
