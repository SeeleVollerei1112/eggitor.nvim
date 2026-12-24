const fs = require('node:fs');
const path = require('node:path');

module.exports = function watchWorkspace(root, host, log) {
  const config = JSON.parse(fs.readFileSync(path.join(root, 'eggy.json'), 'utf8').replace(/^\uFEFF/, ''));
  const fileTypes = Array.isArray(config.fileTypes) ? config.fileTypes.filter((ext) => typeof ext === 'string' && ext) : ['.lua'];
  const filters = Array.isArray(config.excludePatterns) ? config.excludePatterns.filter((rule) => typeof rule === 'string' && rule) : [];
  const patterns = filters.map((rule) => rule.replaceAll('\\', '/').replace(/\/$/, ''));
  const excluded = (file) => patterns.some((rule) => /[*?\[\]{}]/.test(rule)
    ? path.matchesGlob(file, rule)
    : file === rule || file.startsWith(`${rule}/`) || file.includes(`/${rule}/`));
  const matches = (file) => fileTypes.some((ext) => file.endsWith(ext));

  function snapshot() {
    const files = new Map();
    function visit(dir) {
      let entries;
      try {
        entries = fs.readdirSync(path.join(root, dir), { withFileTypes: true });
      } catch (error) {
        if (dir && error.code === 'ENOENT') return;
        throw error;
      }
      for (const entry of entries) {
        const file = dir ? `${dir}/${entry.name}` : entry.name;
        if (excluded(file)) continue;
        if (entry.isDirectory()) {
          visit(file);
        } else if (entry.isFile() && matches(file)) {
          const stat = fs.statSync(path.join(root, file), { bigint: true, throwIfNoEntry: false });
          if (stat?.isFile()) files.set(file, `${stat.mtimeNs}:${stat.ctimeNs}:${stat.size}`);
        }
      }
    }
    visit('');
    return files;
  }

  const clients = new Map();
  const present = (state) => clients.get(state.client.id) === state && host.getClient(state.client.id) === state.client;
  async function call(state, method, params) {
    if (await host.callMethod(method, params, state.client.id) === false) throw new Error(`编辑器拒绝 ${method}`);
  }

  const labels = { create: '新增', modify: '修改', delete: '删除' };
  function sendChanges(state, changes) {
    state.queue = state.queue.then(async (ready) => {
      if (!ready || !present(state)) return false;
      for (const [file, action] of changes) {
        if (!present(state)) return false;
        const params = { path: file, action };
        try {
          const withContent = state.sendContent && action !== 'delete';
          const content = withContent ? fs.readFileSync(path.join(root, file), 'utf8') : undefined;
          await call(state, 'on_sync_file', params);
          if (!present(state)) return false;
          if (withContent) await call(state, 'on_sync_file_content', { ...params, content });
          if (present(state)) log(`文件${labels[action]}已同步  ${file}`, 'info', state.client.id);
        } catch (error) {
          if (present(state)) log(`Lua 同步失败  ${file} · ${error.message}`, 'error', state.client.id);
        }
      }
      return true;
    });
  }

  let files = snapshot();
  let pending;
  const watcher = fs.watch(root, { recursive: true }, (event, filename) => {
    const file = filename?.replaceAll('\\', '/');
    if (file && (excluded(file) || (event === 'change' && !matches(file)))) return;
    clearTimeout(pending);
    pending = setTimeout(() => {
      try {
        const next = snapshot();
        const changes = [];
        for (const file of files.keys()) if (!next.has(file)) changes.push([file, 'delete']);
        for (const [file, stamp] of next) {
          if (stamp !== files.get(file)) changes.push([file, files.has(file) ? 'modify' : 'create']);
        }
        files = next;
        if (changes.length) for (const state of clients.values()) sendChanges(state, changes);
      } catch (error) {
        log(`无法读取 Lua 工程变更  ${error.message}`, 'error');
      }
    }, 120);
  });
  watcher.on('error', (error) => log(`Lua 文件监听失败  ${error.message}`, 'error'));

  return {
    connect(client) {
      if (clients.get(client.id)?.client === client) return;
      const state = { client, sendContent: false };
      clients.set(client.id, state);
      log(`正在同步 Lua 工作区  ${root}`, 'info', client.id);
      state.queue = call(state, 'on_workspace_connected', {
        path: root, lua_root: root, vscode_dir: '', version: '0.3.13',
        exclude_patterns: filters,
      }).then(() => {
        if (!present(state)) return false;
        log('Lua 工作区握手已确认', 'info', client.id);
        return true;
      }).catch((error) => {
        if (present(state)) log(`Lua 工作区握手失败  ${error.message}`, 'error', client.id);
        return false;
      });
    },
    disconnect(client) {
      if (clients.get(client.id)?.client === client) clients.delete(client.id);
    },
    content(client, enabled) {
      const state = clients.get(client);
      if (state) state.sendContent = enabled === true;
    },
    close() {
      clients.clear();
      clearTimeout(pending);
      watcher.close();
    },
  };
};
