const { DebugSession } = require('@vscode/debugadapter');
const { debugSession } = require('./compat.cjs');

DebugSession.run(debugSession(require('./runtime.cjs').active(process.argv[2])));
