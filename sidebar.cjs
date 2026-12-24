const { WebSocketHost } = require('./vendor/eggitor/websocket_service.js');
const path = require('node:path');
const { createInterface } = require('node:readline');
const ws = require('ws');
const watchWorkspace = require('./sync.cjs');

let closing = false;
const send = (event) => {
  if (!closing) process.stdout.write(`${JSON.stringify(event)}\n`);
};
const [port, workspace, transport] = process.argv.slice(2);

class LoopbackServer extends ws.WebSocketServer {
  constructor(options) {
    super(transport ? { ...options, port: `\\\\.\\pipe\\eggitor-ws-${transport}` }
      : { ...options, host: '127.0.0.1' });
    this.once('listening', () => send({ type: 'listening', port: Number(port) }));
  }
}

const host = new WebSocketHost(15000);
const tree = (client, section, items) => {
  if (Array.isArray(items)) send({ type: 'tree', client, section, items });
};
const fail = (action, client, message) => send({ type: 'error', action, client, message: String(message) });
const log = (message, level, client) => send({
  type: 'log', client, tag: `neovim_${level}`, timestamp: Date.now(), message,
});
const focus = () => require('./rex.cjs').focus().catch((error) => log(`无法切换 Rex 标签  ${error.message}`, 'warn'));
const diffs = new Map();
let nextDiff = 0;
function report(client, sessionId, success, errorCode, message) {
  if (host.getClient(client.id) !== client) return;
  host.callMethod('on_lua_source_diff_result', { sessionId, success, errorCode, message }, client.id)
    .catch((error) => log(`Lua diff 结果反馈失败  ${error.message}`, 'warn', client.id));
}

function showDiff(client, data) {
  if (!client) return;
  const sessionId = typeof data?.sessionId === 'string' ? data.sessionId : '';
  const paths = new Set();
  const valid = data?.protocolVersion === 1 && sessionId && typeof data.mapId === 'string' && data.mapId &&
    Array.isArray(data.files) && data.files.length && data.files.every((file) => {
      if (typeof file?.path !== 'string' || !file.path.endsWith('.lua') || /[\\:\x00-\x1f]/.test(file.path) ||
          file.path.split('/').some((part) => !part || part === '.' || part === '..') || paths.has(file.path)) return false;
      paths.add(file.path);
      return typeof file.mapContent === 'string' && typeof file.localContent === 'string' &&
        typeof file.localExists === 'boolean' && (file.localExists || !file.localContent);
    });
  if (!valid || [...diffs.values()].some((item) => item.client === client && item.sessionId === sessionId)) {
    return report(client, sessionId, false, 'invalid_payload', 'Lua 差异数据无效或会话重复');
  }
  const token = ++nextDiff;
  diffs.set(token, { client, sessionId });
  send({ type: 'diff', token, files: data.files });
}

let sync;
function startSync(root) {
  if (sync || !root) return;
  try {
    sync = watchWorkspace(path.resolve(root), host, log);
    for (const client of host.getClients()) sync.connect(client);
  } catch (error) {
    fail('sync', null, `无法启动 Lua 同步  ${error.message}`);
  }
}
startSync(workspace);

host.onClientConnected((client) => {
  queueMicrotask(async () => {
    if (host.getClient(client.id) !== client) return;
    focus();
    sync?.connect(client);
    try {
      const items = await host.callMethod('on_get_msg_types', {}, client.id);
      if (host.getClient(client.id) === client && Array.isArray(items)) {
        send({ type: 'message_types', client: client.id, items });
      }
    } catch {
      // Older clients can still provide logs with their platform_level tags.
    }
  });
});
host.onClientDisconnected((client) => {
  sync?.disconnect(client);
  for (const [token, item] of diffs) if (item.client === client) diffs.delete(token);
});
host.onClientsChanged((clients) => {
  send({ type: 'clients', clients: clients.map(({ id, name }) => ({ id, name })) });
});
host.onRpc(({ method, params, clientId }) => {
  if (method === 'onShowLuaSourceDiff') showDiff(host.getClient(clientId), params);
  if (method === 'setSyncContentEnabled') sync?.content(clientId, params?.value);
  if (method === 'onSyncDataFromGame') tree(clientId, 'map', params?.map_data);
  if (method === 'onSyncEditorUtils') tree(clientId, 'tools', params?.utils);
  if (method === 'onMessageFromGame' && params?.message != null && params.message !== '') {
    send({
      type: 'log', client: clientId, tag: String(params.type ?? ''), timestamp: Date.now(),
      message: typeof params.message === 'string' ? params.message : JSON.stringify(params.message),
    });
  }
});
host.onError((message) => fail('listen', null, message));

const input = createInterface({ input: process.stdin });
input.on('line', async (line) => {
  let request;
  try {
    request = JSON.parse(line);
    const { action, client, params } = request;
    if (action === 'diff_result' || action === 'diff_closed') {
      const item = diffs.get(params.token);
      if (!item) return;
      if (action === 'diff_closed' || !params.success) diffs.delete(params.token);
      if (action === 'diff_result') {
        report(item.client, item.sessionId, params.success, params.success ? '' : 'open_failed', params.message);
        if (params.success) focus();
      }
      return;
    }
    if (action === 'workspace') {
      startSync(params?.root);
      return;
    }
    if (!host.getClient(client)) throw new Error('编辑器连接已断开');
    if (action === 'refresh') {
      const queries = [['map', 'get_game_data'], ['tools', 'get_editor_utils']];
      const results = await Promise.allSettled(queries.map(async ([section, method]) => {
        tree(client, section, await host.callMethod(method, {}, client));
      }));
      for (const result of results) {
        if (result.status === 'rejected') fail(action, client, result.reason.message);
      }
      send({ type: 'refreshed', client });
    } else if (action === 'focus') {
      await host.callMethod('on_focus_target', params, client);
    } else if (action === 'tool') {
      const result = await host.callMethod('exec_editor_util', params, client);
      send({ type: 'result', client, message: typeof result === 'string' ? result : '' });
    }
  } catch (error) {
    fail(request?.action, request?.client, error.message);
    if (request?.action === 'refresh') send({ type: 'refreshed', client: request.client });
  }
});
input.on('close', () => {
  closing = true;
  sync?.close();
  host.stop();
  process.stdout.end(() => process.exit(0));
});
host.onStatusChange((status) => {
  if (status === 'error') {
    process.stdin.pause();
    setImmediate(() => input.close());
  }
});
if (!host.start(Number(port), LoopbackServer)) input.close();
