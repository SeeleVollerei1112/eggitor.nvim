// Inject dependencies only into these two trusted CommonJS modules. This is not a sandbox.
const { compileFunction } = require('node:vm');
const ws = require('ws');

class EventEmitter {
  listeners = new Set();
  event = (fn) => {
    this.listeners.add(fn);
    return { dispose: () => this.listeners.delete(fn) };
  };
  fire(value) { for (const fn of this.listeners) fn(value); }
  dispose() { this.listeners.clear(); }
}

function load(code, filename, modules) {
  const mod = { exports: {} };
  function resolve(name) {
    if (!Object.hasOwn(modules, name)) throw new Error(`不支持的 Eggitor 模块依赖  ${name}`);
    return modules[name];
  }
  // stdout carries JSON or DAP frames.
  const run = compileFunction(code, ['module', 'exports', 'require', 'console'], { filename });
  run(mod, mod.exports, resolve, { log() {}, error() {}, warn() {}, info() {}, debug() {} });
  return mod.exports;
}

function createHost(runtime, transport, listening) {
  class LocalServer extends ws.WebSocketServer {
    constructor(options) {
      super(transport ? { ...options, port: `\\\\.\\pipe\\eggitor-ws-${transport}` }
        : { ...options, host: '127.0.0.1' });
      this.once('listening', () => listening(this.address()));
    }
  }
  const { WebSocketHost } = load(runtime.socket, 'websocket_service.js', {
    vscode: { EventEmitter }, crypto: require('node:crypto'),
    ws: { ...ws, WebSocketServer: LocalServer, Server: LocalServer },
  });
  return new WebSocketHost(15000);
}

function debugSession(runtime) {
  return load(runtime.debug, 'lua_debug_session.js', {
    '@vscode/debugadapter': require('@vscode/debugadapter'),
    fs: require('node:fs'), path: require('node:path'), net: require('node:net'),
    // Keep the first matching path when the VS Code picker is unavailable.
    vscode: { window: { showQuickPick: async () => undefined } },
  }).LuaDebugSession;
}

module.exports = { createHost, debugSession };
