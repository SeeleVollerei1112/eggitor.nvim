const { execFile } = require('node:child_process');
const { existsSync, readFileSync, readdirSync, realpathSync, writeFileSync } = require('node:fs');
const { createServer, connect } = require('node:net');
const path = require('node:path');
const { setTimeout: delay } = require('node:timers/promises');
const { promisify } = require('node:util');
const projectKey = require('./workspace-pipe.cjs');

const run = promisify(execFile);
const host = '127.0.0.1';
const { launch } = require('./rex.cjs');

function log(message, error = false) {
  (error ? console.error : console.log)(`${new Date().toLocaleString('sv-SE')} ${message}`);
}

function available(endpoint) {
  return new Promise((resolve) => {
    const peer = connect(endpoint);
    const finish = (ready) => {
      peer.destroy();
      resolve(ready);
    };
    peer.once('connect', () => finish(true));
    peer.once('error', () => finish(false));
    peer.setTimeout(400, () => finish(false));
  });
}

function route({ root, key, label }, front, nvim, back) {
  const endpoint = back ? { host, port: back } : { path: `\\\\.\\pipe\\eggitor-ws-${key}` };
  const nvimServer = `\\\\.\\pipe\\eggitor-${back ? front : key}`;
  const command = [nvim, '--listen', nvimServer, '--cmd',
    `lua vim.g.eggitor_local_listener = { root = vim.fs.normalize(vim.uv.fs_realpath(vim.fn.getcwd()) or vim.fn.getcwd()), port = ${back ?? front}, editor_port = ${front}, pipe = ${back ? 'nil' : JSON.stringify(key)} }`,
    '-c', 'Eggitor sidebar'];

  async function openEditor() {
    if (existsSync(nvimServer)) {
      const expr = `luaeval("require('eggitor.connection').resume(${front})")`;
      await run(nvim, ['--headless', '--server', nvimServer, '--remote-expr', expr], { timeout: 5000, windowsHide: true });
    } else {
      if (await available(endpoint)) throw new Error(`工程已由另一进程监听  ${root}`);
      await launch(label, root, command);
      log(`已创建 Rex 标签 ${label}  ${root}`);
    }
    const deadline = Date.now() + 12000;
    while (Date.now() < deadline) {
      if (await available(endpoint)) return;
      await delay(90);
    }
    throw new Error(`等待 Neovim 监听超时  ${root} (${front})`);
  }

  let opening;
  function accept(client) {
    client.on('error', () => client.destroy());
    client.setTimeout(20000, () => client.destroy());
    client.once('data', async (first) => {
      client.pause();
      try {
        opening ??= openEditor().finally(() => { opening = undefined; });
        await opening;
        if (client.destroyed) return;
        const peer = connect(endpoint);
        client.once('close', () => peer.destroy());
        peer.once('close', () => client.destroy());
        peer.once('error', (error) => log(`转发到 Neovim 失败  ${error.message}`, true));
        peer.once('connect', () => {
          client.setTimeout(0);
          log(`已转发 ${client.remoteAddress}:${front} → ${root}`);
          peer.write(first);
          client.pipe(peer).pipe(client);
        });
      } catch (error) {
        log(`启动 Eggitor 失败  ${error.stderr?.trim() || error.message}`, true);
        client.destroy();
      }
    });
  }
  const listeners = [host, '::1'].map((address) => {
    const server = createServer(accept);
    let failure;
    server.on('error', (error) => {
      if (failure !== error.code) log(`无法监听 ${address}:${front}  ${error.message}  ${root}`, true);
      failure = error.code;
    });
    server.on('listening', () => {
      failure = undefined;
      log(`开发助手 ${address}:${front} → ${root}`);
    });
    return { server, address };
  });
  return {
    key,
    listen() {
      for (const { server, address } of listeners) {
        if (!server.listening) server.listen({ port: front, host: address, ipv6Only: address === '::1' });
      }
    },
    close() {
      for (const { server } of listeners) if (server.listening) server.close();
    },
  };
}

const readJSON = (file) => JSON.parse(readFileSync(file, 'utf8').replace(/^\uFEFF/, ''));
const validPort = (port) => Number.isInteger(port) && port > 0 && port <= 65535;

function monitor(parent, registry, nvim) {
  const routes = new Map();
  let previousState;
  function refresh() {
    const projects = new Map();
    function add(dir, id) {
      try {
        const root = realpathSync.native(dir);
        const config = readJSON(path.join(root, 'eggy.json'));
        if (id && String(config.projectID) !== id) return;
        const port = Number(config.serverPort);
        if (!validPort(port)) return;
        const previous = projects.get(port);
        // Never guess which workspace to sync when two projects share a port.
        const key = projectKey(root, config.projectID);
        const label = String(config.projectName || path.basename(root)).replace(/^[\s-]+|[\x00-\x1f]/g, '') || 'Lua';
        projects.set(port, previous === undefined || previous?.key === key ? { root, key, label } : null);
      } catch { /* Missing projects and partially written files are checked again next time. */ }
    }
    if (registry && existsSync(registry)) {
      try {
        for (const [id, item] of Object.entries(readJSON(registry))) {
          if (/^[a-z]:[\\/]/i.test(item?.lua_root)) add(item.lua_root, id);
        }
      } catch { /* The editor rewrites its project list in place. */ }
    }
    try {
      for (const entry of readdirSync(parent, { withFileTypes: true })) {
        if (entry.isDirectory()) add(path.join(parent, entry.name));
      }
    } catch { /* The project directory can be offline. */ }
    const state = JSON.stringify({ pid: process.pid, projects: Object.fromEntries(projects) });
    if (state !== previousState) {
      for (const [port, root] of projects) if (!root) log(`多个工程使用端口 ${port}，已暂停转发`, true);
      writeFileSync(path.join(__dirname, 'launcher-state.json'), state);
      previousState = state;
    }
    for (const [port, item] of routes) {
      if (projects.get(port)?.key !== item.key) {
        item.close();
        routes.delete(port);
      }
    }
    for (const [port, project] of projects) {
      if (!project) continue;
      if (!routes.has(port)) routes.set(port, route(project, port, nvim));
      routes.get(port).listen();
    }
  }
  refresh();
  setInterval(refresh, 1500);
}

try {
  const [project, arg, nvim = 'nvim.exe', registry] = process.argv.slice(2);
  if (!project) throw new Error('需要 Lua 工程路径和 Windows Rex 图形客户端');
  if (project === '--projects') {
    monitor(path.resolve(arg), registry, nvim);
  } else {
    const root = realpathSync(project);
    const front = Number(readJSON(path.join(root, 'eggy.json')).serverPort ?? 9000);
    const back = Number(arg);
    if (!validPort(front) || !validPort(back) || front === back) throw new Error('工程端口和 Neovim 监听端口必须是不同的有效端口');
    route({ root, label: path.basename(root) }, front, nvim, back).listen();
  }
} catch (error) {
  log(error.message, true);
  process.exitCode = 1;
}
