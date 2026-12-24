const fs = require('node:fs');
const path = require('node:path');
const { execFileSync } = require('node:child_process');
const { state, pack, verify, bundledVersion } = require('./runtime.cjs');

function readVsix(file) {
  if (!file || !path.isAbsolute(file) || !fs.existsSync(file)) {
    throw new Error('找不到本地 eggitor.vsix，请设置 vim.g.eggitor_vsix 的绝对路径');
  }
  const stat = fs.statSync(file, { bigint: true });
  if (!stat.isFile() || stat.size > 64 * 1024 * 1024) throw new Error('VSIX 文件无效或超过 64 MiB');
  // tar needs a seekable ZIP. Only read fixed entries to stdout.
  const tar = path.join(process.env.SystemRoot, 'System32', 'tar.exe');
  const read = (...args) => execFileSync(tar, args, {
    windowsHide: true, maxBuffer: 2 * 1024 * 1024, timeout: 5000, stdio: 'pipe',
  }).toString('utf8');
  const entries = read('-tf', file).split(/\r?\n/);
  function entry(name) {
    if (entries.filter(e => e === name).length !== 1) throw new Error(`VSIX 缺失或重复文件  ${name}`);
    return read('-xOf', file, name);
  }
  const manifest = JSON.parse(entry('extension/package.json').replace(/^\uFEFF/, ''));
  if (manifest.publisher !== 'eggy' || manifest.name !== 'eggitor') throw new Error('仅支持 eggy.eggitor 安装包');
  const runtime = pack(manifest.version, entry('extension/out/websocket_service.js'), entry('extension/out/lua_debug_session.js'));
  const after = fs.statSync(file, { bigint: true });
  if (stat.ino !== after.ino || stat.mtimeNs !== after.mtimeNs || stat.size !== after.size) {
    throw new Error('读取期间 VSIX 已改变，请稍后重试');
  }
  return runtime;
}

function test(runtime) {
  const result = execFileSync(process.execPath, [path.join(__dirname, 'probe.cjs')], {
    input: JSON.stringify(verify(runtime)), encoding: 'utf8', windowsHide: true, timeout: 8000, stdio: 'pipe',
  });
  if (result !== 'ok') throw new Error('兼容检查未完成');
}

function switchTo(dir, before, next) {
  test(next.current);
  fs.mkdirSync(dir, { recursive: true });
  const file = path.join(dir, 'runtime.json');
  const tmp = file + '.tmp';
  const fd = fs.openSync(tmp, 'wx', 0o600);
  try {
    try {
      if (JSON.stringify(state(dir)) !== JSON.stringify(before)) throw new Error('其他会话已切换版本，请重新检查');
      fs.writeFileSync(fd, JSON.stringify(next));
      fs.fsyncSync(fd);
    } finally {
      fs.closeSync(fd);
    }
    fs.renameSync(tmp, file);
  } catch (error) {
    fs.unlinkSync(tmp);
    throw error;
  }
}

function run(action, dir, file) {
  const before = state(dir);
  if (action === 'rollback') {
    if (!before.previous) throw new Error('没有可回滚的版本');
    switchTo(dir, before, { current: before.previous, skipped: before.current?.hash });
    return `已回滚至 ${before.previous.version}，重启 Neovim 后生效`;
  }
  const current = verify(before.current);
  const label = runtime => `${runtime.version} (${runtime.hash.slice(0, 8)})`;
  if (action === 'version') {
    let local = '未找到';
    if (file && fs.existsSync(file)) {
      try { local = label(readVsix(file)); } catch { local = '读取失败，请运行 :Eggitor check'; }
    }
    return `已选 ${label(current)} · 内置 ${bundledVersion} · 上一版 ${before.previous ? label(before.previous) : '无'}\n本地 VSIX ${local}`;
  }
  const candidate = readVsix(file);
  const order = candidate.version.localeCompare(current.version, 'en', { numeric: true });
  const equal = current.hash === candidate.hash;
  const auto = action === 'auto' || action === 'auto-update';
  if (auto && (equal || order < 0 || candidate.hash === before.skipped)) return '';
  if (equal) return `本地 VSIX 与已选版本一致  ${label(current)}`;
  if (order < 0) return `本地 VSIX ${candidate.version} 早于已选版本 ${current.version}，未降级`;
  if (action === 'check' || action === 'auto' || (auto && order === 0)) {
    return `${label(current)} → ${label(candidate)}，确认来源后运行 :Eggitor update`;
  }
  if (action !== 'update' && action !== 'auto-update') throw new Error('未知操作');
  switchTo(dir, before, { current: candidate, previous: current });
  return `已更新至 ${label(candidate)}，重启 Neovim 后生效。可用 :Eggitor rollback 回滚`;
}

if (require.main === module) {
  try {
    const message = run(...process.argv.slice(2));
    if (message) console.log(message);
  } catch (error) {
    const detail = error.stderr?.toString().trim() || error.message;
    console.error(detail.slice(0, 500));
    process.exitCode = 1;
  }
}

module.exports = { run, readVsix };
