const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');

const bundledVersion = '0.3.13';
const validVersion = (s) => typeof s === 'string' && /^(0|[1-9]\d{0,7})(\.(0|[1-9]\d{0,7})){2}$/.test(s);

function pack(version, socket, debug) {
  if (!validVersion(version) || ![socket, debug].every(s => typeof s === 'string' && s.length > 0)) {
    throw new Error('Eggitor 版本或模块无效');
  }
  const hash = createHash('sha256').update(JSON.stringify([version, socket, debug])).digest('hex');
  return { version, socket, debug, hash };
}

function bundled() {
  const read = name => fs.readFileSync(path.join(__dirname, 'vendor', 'eggitor', name), 'utf8');
  return pack(bundledVersion, read('websocket_service.js'), read('lua_debug_session.js'));
}

function verify(runtime) {
  if (!runtime || pack(runtime.version, runtime.socket, runtime.debug).hash !== runtime.hash) {
    throw new Error('Eggitor 模块校验失败');
  }
  return runtime;
}

function state(dir) {
  const file = dir && path.join(dir, 'runtime.json');
  if (!file || !fs.existsSync(file)) return { current: bundled() };
  return JSON.parse(fs.readFileSync(file, 'utf8'));
}

function active(dir) {
  try {
    return verify(state(dir).current);
  } catch (error) {
    process.stderr.write(`Eggitor 使用内置版本  ${error.message}\n`);
    return bundled();
  }
}

module.exports = { pack, state, active, verify, bundledVersion };
