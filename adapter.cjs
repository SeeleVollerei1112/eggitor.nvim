const { DebugSession } = require('@vscode/debugadapter');
const { LuaDebugSession } = require('./vendor/eggitor/lua_debug_session.js');

DebugSession.run(LuaDebugSession);
