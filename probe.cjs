// Run a local protocol round trip before switching either runtime module.
const assert = require('node:assert/strict');
const { once } = require('node:events');
const { readFileSync } = require('node:fs');
const WebSocket = require('ws');
const { createHost, debugSession } = require('./compat.cjs');

async function probe(runtime) {
  const Session = debugSession(runtime);
  const session = new Session();
  let initialized = false;
  session.onDidSendMessage(msg => {
    if (msg.type === 'response' && msg.command === 'initialize' && msg.success) initialized = true;
  });
  session.handleMessage({ type: 'request', command: 'initialize', seq: 1, arguments: { adapterID: 'eggy-lua', pathFormat: 'path' } });
  assert(initialized, 'DAP 初始化失败');
  for (const name of ['attachRequest', 'setBreakPointsRequest', 'disconnectRequest']) {
    assert(Object.hasOwn(Session.prototype, name) && typeof session[name] === 'function', name);
  }

  const ready = Promise.withResolvers();
  const host = createHost(runtime, '', ready.resolve);
  for (const name of ['onClientConnected', 'onClientDisconnected', 'onClientsChanged', 'onRpc',
    'onStatusChange', 'onError', 'getClient', 'getClients', 'callMethod', 'stop']) {
    assert.equal(typeof host[name], 'function', name);
  }
  host.onError(message => ready.reject(new Error(message)));
  assert(host.start(0), 'WebSocket 启动失败');
  let client;
  try {
    const address = await ready.promise;
    assert.equal(address.address, '127.0.0.1');
    client = new WebSocket(`ws://127.0.0.1:${address.port}/?userId=probe`, 'eggitor-check');
    const [welcome] = await once(client, 'message');
    const { method, params } = JSON.parse(welcome);
    assert.equal(method, 'welcome');
    assert(host.getClient(params.clientId));
    const reply = host.callMethod('on_get_msg_types', {}, params.clientId);
    const [message] = await once(client, 'message');
    const request = JSON.parse(message);
    assert.equal(request.method, 'on_get_msg_types');
    client.send(JSON.stringify({ jsonrpc: '2.0', id: request.id, result: [] }));
    assert.deepEqual(await reply, []);
  } finally {
    client?.terminate();
    host.stop();
  }
}

probe(JSON.parse(readFileSync(0, 'utf8'))).then(() => process.stdout.write('ok'));
