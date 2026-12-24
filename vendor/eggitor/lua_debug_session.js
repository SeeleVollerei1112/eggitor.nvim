"use strict";
var __createBinding = (this && this.__createBinding) || (Object.create ? (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    var desc = Object.getOwnPropertyDescriptor(m, k);
    if (!desc || ("get" in desc ? !m.__esModule : desc.writable || desc.configurable)) {
      desc = { enumerable: true, get: function() { return m[k]; } };
    }
    Object.defineProperty(o, k2, desc);
}) : (function(o, m, k, k2) {
    if (k2 === undefined) k2 = k;
    o[k2] = m[k];
}));
var __setModuleDefault = (this && this.__setModuleDefault) || (Object.create ? (function(o, v) {
    Object.defineProperty(o, "default", { enumerable: true, value: v });
}) : function(o, v) {
    o["default"] = v;
});
var __importStar = (this && this.__importStar) || (function () {
    var ownKeys = function(o) {
        ownKeys = Object.getOwnPropertyNames || function (o) {
            var ar = [];
            for (var k in o) if (Object.prototype.hasOwnProperty.call(o, k)) ar[ar.length] = k;
            return ar;
        };
        return ownKeys(o);
    };
    return function (mod) {
        if (mod && mod.__esModule) return mod;
        var result = {};
        if (mod != null) for (var k = ownKeys(mod), i = 0; i < k.length; i++) if (k[i] !== "default") __createBinding(result, mod, k[i]);
        __setModuleDefault(result, mod);
        return result;
    };
})();
Object.defineProperty(exports, "__esModule", { value: true });
exports.LuaDebugSession = void 0;
const debugadapter_1 = require("@vscode/debugadapter");
const net = __importStar(require("net"));
const path = __importStar(require("path"));
const fs = __importStar(require("fs"));
/** Scope-reference encoding offsets – must stay in sync with EggyDebugger.lua */
const LOCAL_SCOPE_BASE = 10001;
const GLOBAL_SCOPE_BASE = 20001;
const UPVALUE_SCOPE_BASE = 30001;
const TCP_DELIMITER = '|*|';
const THREAD_ID = 1;
class LuaDebugSession extends debugadapter_1.LoggingDebugSession {
    // ── TCP state ──────────────────────────────────────────────────────
    socket = null;
    tcpServer = null;
    receiveBuffer = '';
    callbackMap = new Map();
    callbackIdCounter = 0;
    // ── Debug state ────────────────────────────────────────────────────
    currentStacks = [];
    launchArgs = null;
    configDone = false;
    pendingBreakpoints = new Map();
    stopOnEntry = true;
    /** Maps normalised path suffixes (lower-case) to the full VS Code source path
     *  so we can resolve relative Lua paths back to absolute paths.
     *  Multiple suffix levels are registered per file to disambiguate
     *  same-name files (e.g. client/math_tests/init.lua vs client/type_annotations_tests/init.lua). */
    sourcePathMap = new Map();
    /** Whether the Lua side supports load() with source strings (for Watch/REPL). */
    supportsEval = true;
    // ── Path search ──────────────────────────────────────────────────────
    /** Extra directories to search for .lua files when cwd lookup fails. */
    searchPaths = [];
    /**
     * Cache of all files discovered under searchPaths.
     * Key: normalized lowercase file path with '/' separators.
     * Value: the original absolute path on disk.
     */
    searchFileIndex = new Map();
    /** Cache of resolved Lua-source → absolute-path mappings. */
    resolvedPathCache = new Map();
    // ────────────────────────────────────────────────────────────────────
    // 1. Constructor
    // ────────────────────────────────────────────────────────────────────
    constructor() {
        super('lua-debug.txt');
        this.setDebuggerLinesStartAt1(true);
        this.setDebuggerColumnsStartAt1(true);
    }
    // ────────────────────────────────────────────────────────────────────
    // 2. initializeRequest
    // ────────────────────────────────────────────────────────────────────
    initializeRequest(response, _args) {
        response.body = response.body || {};
        response.body.supportsConfigurationDoneRequest = true;
        response.body.supportsSetVariable = true;
        response.body.supportsEvaluateForHovers = true;
        response.body.supportsConditionalBreakpoints = true;
        response.body.supportsLogPoints = true;
        response.body.supportTerminateDebuggee = true;
        response.body.supportsTerminateRequest = true;
        this.sendResponse(response);
        this.sendEvent(new debugadapter_1.InitializedEvent());
        this.log('initializeRequest: EggyLua Debug Adapter v0.3.9');
    }
    // ────────────────────────────────────────────────────────────────────
    // 3. launchRequest / attachRequest
    // ────────────────────────────────────────────────────────────────────
    async launchRequest(response, args) {
        this.launchArgs = args;
        this.stopOnEntry = args.stopOnEntry ?? true;
        const host = args.host || '127.0.0.1';
        const port = args.port || 1635;
        this.log(`launchRequest: connecting to ${host}:${port} ...`);
        try {
            await this.connectToDebugger(host, port);
            this.log(`launchRequest: TCP connected to ${host}:${port}`);
            await this.sendInitAndRespond(response, args);
        }
        catch (err) {
            this.log(`launchRequest: connect failed: ${err.message}`);
            this.sendErrorResponse(response, 1001, `Failed to connect: ${err.message ?? err}`);
        }
    }
    async attachRequest(response, args) {
        this.launchArgs = args;
        this.stopOnEntry = args.stopOnEntry ?? false;
        const host = args.host || '127.0.0.1';
        const port = args.port || 1635;
        this.log(`attachRequest: connecting to Lua debugger at ${host}:${port} ...`);
        this.sendEvent(new debugadapter_1.OutputEvent(`Connecting to Lua debugger at ${host}:${port}...\n`, 'console'));
        try {
            await this.connectToDebugger(host, port);
            this.log(`attachRequest: connected to ${host}:${port}`);
            await this.sendInitAndRespond(response, args);
        }
        catch (err) {
            this.log(`attachRequest: connect failed: ${err.message}`);
            this.sendErrorResponse(response, 1002, `Failed to connect to Lua debugger at ${host}:${port}. ` +
                `Make sure EggyDebugger.start() is called first. (${err.message ?? err})`);
        }
    }
    /** Send initSuccess to the Lua debugger and complete the DAP response. */
    async sendInitAndRespond(response, args) {
        // Initialize search paths and build file index
        this.searchPaths = (args.searchPaths ?? []).map(p => p.replace(/\\/g, '/'));
        // Also include cwd as a search path so all workspace files are indexed
        const cwd = (args.cwd ?? '').replace(/\\/g, '/');
        if (cwd && !this.searchPaths.includes(cwd)) {
            this.searchPaths.push(cwd);
        }
        if (this.searchPaths.length > 0) {
            this.log(`sendInitAndRespond: building file index for ${this.searchPaths.length} search path(s) ...`);
            this.buildSearchFileIndex();
            this.log(`sendInitAndRespond: indexed ${this.searchFileIndex.size} files`);
        }
        this.log('sendInitAndRespond: sending initSuccess to Lua side ...');
        const initResp = await this.sendLuaRequest('initSuccess', {
            stopOnEntry: this.stopOnEntry,
            logLevel: args.logLevel ?? 1,
            cwd: args.cwd ?? '',
            luaFileExtension: args.luaFileExtension ?? '.lua',
            autoPathMode: args.autoPathMode ?? true,
        }, 5000);
        this.log('sendInitAndRespond: Lua debugger responded:', JSON.stringify(initResp));
        const luaInfo = initResp.info ?? {};
        this.supportsEval = luaInfo.supportsEval !== false;
        this.log(`sendInitAndRespond: supportsEval=${this.supportsEval}`);
        this.sendResponse(response);
    }
    // ────────────────────────────────────────────────────────────────────
    // 4. configurationDoneRequest
    // ────────────────────────────────────────────────────────────────────
    async configurationDoneRequest(response, _args) {
        this.configDone = true;
        // Flush any breakpoints that arrived before configuration was done.
        for (const [, bpArgs] of this.pendingBreakpoints) {
            await this.sendBreakpointsToLua(bpArgs);
        }
        this.pendingBreakpoints.clear();
        // Tell Lua that configuration is done.
        if (!this.stopOnEntry) {
            this.sendMessage({ cmd: 'continue', info: {} });
        }
        else {
            this.sendMessage({ cmd: 'stopOnEntryReady', info: {} });
        }
        this.sendResponse(response);
    }
    // ────────────────────────────────────────────────────────────────────
    // 5. setBreakPointsRequest
    // ────────────────────────────────────────────────────────────────────
    async setBreakPointsRequest(response, args) {
        const sourcePath = args.source.path ?? '';
        const clientBreakpoints = args.breakpoints ?? [];
        if (!this.configDone) {
            // Queue until configurationDone.
            this.pendingBreakpoints.set(sourcePath, args);
            response.body = {
                breakpoints: clientBreakpoints.map((bp) => {
                    const bk = new debugadapter_1.Breakpoint(true, bp.line);
                    return bk;
                }),
            };
            this.sendResponse(response);
            return;
        }
        await this.sendBreakpointsToLua(args);
        response.body = {
            breakpoints: clientBreakpoints.map((bp) => new debugadapter_1.Breakpoint(true, bp.line)),
        };
        this.sendResponse(response);
    }
    /** Convert VSCode breakpoints to Eggy format and send. */
    async sendBreakpointsToLua(args) {
        const sourcePath = args.source.path ?? '';
        const clientBreakpoints = args.breakpoints ?? [];
        const normalizedPath = sourcePath.replace(/\\/g, '/');
        // Record full path so stackTraceRequest can map Lua's relative paths
        // back to the absolute path VS Code knows about.
        // Register multiple suffix levels to disambiguate same-name files
        // (e.g. client/math_tests/init.lua vs client/type_annotations_tests/init.lua).
        if (normalizedPath) {
            const segments = normalizedPath.toLowerCase().split('/');
            // Register suffixes from longest to shortest.
            // Breakpoint paths always overwrite existing entries because the
            // user's open file path is more authoritative than searchFileIndex.
            for (let i = segments.length - 1; i >= 0; i--) {
                const suffix = segments.slice(i).join('/');
                this.sourcePathMap.set(suffix, normalizedPath);
            }
        }
        const bks = clientBreakpoints.map((bp) => {
            let bpType = '2'; // line
            if (bp.logMessage) {
                bpType = '1'; // log point
            }
            else if (bp.condition) {
                bpType = '0'; // conditional
            }
            return {
                line: bp.line,
                type: bpType,
                condition: bp.condition ?? '',
                logMessage: bp.logMessage ?? '',
            };
        });
        this.log(`sendBreakpointsToLua: path=${normalizedPath}, bks=${JSON.stringify(bks)}`);
        await this.sendLuaRequest('setBreakPoint', { path: normalizedPath, bks });
    }
    // ────────────────────────────────────────────────────────────────────
    // 6. threadsRequest
    // ────────────────────────────────────────────────────────────────────
    threadsRequest(response) {
        response.body = { threads: [new debugadapter_1.Thread(THREAD_ID, 'Lua Main')] };
        this.sendResponse(response);
    }
    // ────────────────────────────────────────────────────────────────────
    // 7. stackTraceRequest
    // ────────────────────────────────────────────────────────────────────
    stackTraceRequest(response, args) {
        const startFrame = args.startFrame ?? 0;
        const maxLevels = args.levels ?? this.currentStacks.length;
        const stacks = this.currentStacks.slice(startFrame, startFrame + maxLevels);
        this.log(`stackTraceRequest: ${stacks.length} frames, sourcePathMap size=${this.sourcePathMap.size}`);
        const frames = stacks.map((frame, idx) => {
            const filePath = frame.file ?? '';
            const name = frame.name ?? '<unknown>';
            const line = frame.line ?? 0;
            const stackId = frame.stackId ?? idx + 1;
            // Skip source resolution for C functions and special frames
            const isCFrame = !filePath || filePath === 'C' || filePath === '[C]' || filePath.startsWith('=');
            const resolvedPath = isCFrame ? '' : this.resolveSourcePath(filePath);
            const source = resolvedPath
                ? new debugadapter_1.Source(path.basename(resolvedPath), resolvedPath)
                : undefined;
            return new debugadapter_1.StackFrame(stackId, name, source, line, 0);
        });
        response.body = {
            stackFrames: frames,
            totalFrames: this.currentStacks.length,
        };
        this.sendResponse(response);
    }
    // ────────────────────────────────────────────────────────────────────
    // 8. scopesRequest
    // ────────────────────────────────────────────────────────────────────
    scopesRequest(response, args) {
        const frameId = args.frameId;
        const scopes = [
            new debugadapter_1.Scope('Local', LOCAL_SCOPE_BASE + frameId, false),
            new debugadapter_1.Scope('Upvalue', UPVALUE_SCOPE_BASE + frameId, false),
            new debugadapter_1.Scope('Global', GLOBAL_SCOPE_BASE, true),
        ];
        response.body = { scopes };
        this.sendResponse(response);
    }
    // ────────────────────────────────────────────────────────────────────
    // 9. variablesRequest
    // ────────────────────────────────────────────────────────────────────
    async variablesRequest(response, args) {
        const varRef = args.variablesReference;
        // Derive stackId from the variable reference encoding.
        let stackId = 1;
        if (varRef >= UPVALUE_SCOPE_BASE) {
            stackId = varRef - UPVALUE_SCOPE_BASE;
        }
        else if (varRef >= GLOBAL_SCOPE_BASE && varRef < UPVALUE_SCOPE_BASE) {
            stackId = 1; // globals are not stack-specific
        }
        else if (varRef >= LOCAL_SCOPE_BASE && varRef < GLOBAL_SCOPE_BASE) {
            stackId = varRef - LOCAL_SCOPE_BASE;
        }
        try {
            const resp = await this.sendLuaRequest('getVariable', { varRef, stackId });
            this.log(`variablesRequest: varRef=${varRef} stackId=${stackId} resp.info type=${typeof resp.info} isArray=${Array.isArray(resp.info)} keys=${resp.info ? Object.keys(resp.info).slice(0, 5).join(',') : 'null'}`);
            const vars = this.parseVariables(resp.info);
            response.body = { variables: vars };
        }
        catch (e) {
            this.log(`variablesRequest ERROR: varRef=${varRef} stackId=${stackId} err=${e?.message ?? e}`);
            response.body = { variables: [] };
        }
        this.sendResponse(response);
    }
    /** Map the Lua-side variable array to DAP Variable objects. */
    parseVariables(info) {
        if (!info) {
            return [];
        }
        const list = Array.isArray(info) ? info : [];
        return list.map((v) => {
            return new debugadapter_1.Variable(v.name ?? '?', String(v.value ?? 'nil'), v.variablesReference ?? 0);
        });
    }
    // ────────────────────────────────────────────────────────────────────
    // 10. setVariableRequest
    // ────────────────────────────────────────────────────────────────────
    async setVariableRequest(response, args) {
        const varRef = args.variablesReference;
        let stackId = 1;
        if (varRef >= UPVALUE_SCOPE_BASE) {
            stackId = varRef - UPVALUE_SCOPE_BASE;
        }
        else if (varRef >= LOCAL_SCOPE_BASE && varRef < GLOBAL_SCOPE_BASE) {
            stackId = varRef - LOCAL_SCOPE_BASE;
        }
        try {
            const resp = await this.sendLuaRequest('setVariable', {
                varName: args.name,
                newValue: args.value,
                varRef,
                stackId,
            });
            const info = resp.info ?? {};
            response.body = {
                value: info.value ?? args.value,
                type: info.type,
            };
        }
        catch {
            response.body = { value: args.value };
        }
        this.sendResponse(response);
    }
    // ────────────────────────────────────────────────────────────────────
    // 11. evaluateRequest
    // ────────────────────────────────────────────────────────────────────
    async evaluateRequest(response, args) {
        const frameId = args.frameId ?? 1;
        const expression = args.expression ?? '';
        if (!this.supportsEval) {
            response.body = {
                result: 'Not available',
                variablesReference: 0,
            };
            this.sendResponse(response);
            return;
        }
        try {
            if (args.context === 'repl') {
                const resp = await this.sendLuaRequest('runREPLExpression', {
                    Expression: expression,
                    stackId: frameId,
                });
                const info = resp.info ?? {};
                response.body = {
                    result: info.value ?? '',
                    variablesReference: 0,
                };
            }
            else {
                // hover / watch
                const resp = await this.sendLuaRequest('getWatchedVariable', {
                    expression: expression,
                    stackId: frameId,
                });
                const info = resp.info ?? {};
                response.body = {
                    result: info.value ?? 'nil',
                    type: info.type,
                    variablesReference: info.variablesReference ?? 0,
                };
            }
        }
        catch {
            response.body = { result: 'Error evaluating expression', variablesReference: 0 };
        }
        this.sendResponse(response);
    }
    // ────────────────────────────────────────────────────────────────────
    // 12–16. Execution control
    // ────────────────────────────────────────────────────────────────────
    continueRequest(response, _args) {
        this.sendMessage({ cmd: 'continue', info: {} });
        response.body = { allThreadsContinued: true };
        this.sendResponse(response);
    }
    nextRequest(response, _args) {
        this.sendMessage({ cmd: 'stopOnStep', info: {} });
        this.sendResponse(response);
    }
    stepInRequest(response, _args) {
        this.sendMessage({ cmd: 'stopOnStepIn', info: {} });
        this.sendResponse(response);
    }
    stepOutRequest(response, _args) {
        this.sendMessage({ cmd: 'stopOnStepOut', info: {} });
        this.sendResponse(response);
    }
    pauseRequest(response, _args) {
        this.sendMessage({ cmd: 'pauseRequest', info: {} });
        this.sendResponse(response);
    }
    // ────────────────────────────────────────────────────────────────────
    // 17. disconnectRequest
    // ────────────────────────────────────────────────────────────────────
    disconnectRequest(response, _args) {
        this.closeSocket();
        this.sendResponse(response);
    }
    // ════════════════════════════════════════════════════════════════════
    // TCP Communication
    // ════════════════════════════════════════════════════════════════════
    connectToDebugger(host, port) {
        return new Promise((resolve, reject) => {
            const socket = new net.Socket();
            const timeout = setTimeout(() => {
                socket.destroy();
                reject(new Error(`Connection to ${host}:${port} timed out (30s). Is EggyDebugger.start() running?`));
            }, 30000);
            this.log(`connectToDebugger: net.Socket.connect(${port}, ${host}) ...`);
            socket.connect(port, host, () => {
                clearTimeout(timeout);
                this.log(`connectToDebugger: connected!`);
                this.socket = socket;
                this.receiveBuffer = '';
                this.setupSocketListeners();
                resolve();
            });
            socket.on('error', (err) => {
                clearTimeout(timeout);
                this.log(`connectToDebugger: error — ${err.message}`);
                reject(err);
            });
        });
    }
    /**
     * Start a TCP server and wait for the Lua debugger to connect in.
     * This is for the case where Lua calls EggyDebugger.start() (client mode).
     */
    listenForDebugger(port) {
        return new Promise((resolve, reject) => {
            const server = net.createServer((clientSocket) => {
                this.log(`listenForDebugger: incoming connection from ${clientSocket.remoteAddress}:${clientSocket.remotePort}`);
                this.socket = clientSocket;
                this.receiveBuffer = '';
                this.setupSocketListeners();
                resolve();
            });
            const timeout = setTimeout(() => {
                server.close();
                this.tcpServer = null;
                reject(new Error(`No Lua debugger connected within 30s`));
            }, 30000);
            server.on('error', (err) => {
                clearTimeout(timeout);
                this.log(`listenForDebugger: server error — ${err.message}`);
                reject(err);
            });
            server.listen(port, '0.0.0.0', () => {
                this.log(`listenForDebugger: TCP server listening on 0.0.0.0:${port}`);
                this.tcpServer = server;
            });
        });
    }
    /** Wire up data / close / error handlers on the socket. */
    setupSocketListeners() {
        if (!this.socket) {
            return;
        }
        this.socket.on('data', (buf) => {
            this.onDataReceived(buf.toString('utf-8'));
        });
        this.socket.on('close', () => {
            this.log('Socket closed (remote end disconnected)');
            this.socket = null;
            this.receiveBuffer = '';
            this.currentStacks = [];
            this.callbackMap.clear();
            // Terminate the debug session so VSCode allows a new F5.
            // Some VSCode versions need both events to fully clean up.
            this.sendEvent(new debugadapter_1.TerminatedEvent());
        });
        this.socket.on('error', (err) => {
            this.log(`Socket error: ${err.message}`);
            this.sendEvent(new debugadapter_1.OutputEvent(`Socket error: ${err.message}\n`, 'stderr'));
            this.socket = null;
            this.receiveBuffer = '';
            this.currentStacks = [];
            this.callbackMap.clear();
            this.sendEvent(new debugadapter_1.TerminatedEvent());
        });
    }
    /**
     * Send a raw EggyMessage over TCP.
     * Format: JSON + "|*|" + "\n"
     */
    sendMessage(msg) {
        if (!this.socket || this.socket.destroyed) {
            return;
        }
        const payload = JSON.stringify(msg) + TCP_DELIMITER + '\n';
        this.socket.write(payload);
    }
    /**
     * Send a request and return a Promise that resolves with the Lua-side
     * response (matched via callbackId).
     */
    sendLuaRequest(cmd, info, timeoutMs = 30000) {
        return new Promise((resolve, reject) => {
            this.callbackIdCounter++;
            const cbId = `cb_${this.callbackIdCounter}`;
            const timer = setTimeout(() => {
                this.callbackMap.delete(cbId);
                reject(new Error(`Request "${cmd}" timed out (callbackId=${cbId})`));
            }, timeoutMs);
            this.callbackMap.set(cbId, (resp) => {
                clearTimeout(timer);
                resolve(resp);
            });
            this.sendMessage({ cmd, callbackId: cbId, info });
        });
    }
    /**
     * Accumulate incoming TCP bytes, split on "|*|" delimiter, and
     * dispatch each complete JSON message.
     */
    onDataReceived(data) {
        this.receiveBuffer += data;
        while (true) {
            const delimIdx = this.receiveBuffer.indexOf(TCP_DELIMITER);
            if (delimIdx === -1) {
                break;
            }
            const jsonStr = this.receiveBuffer.substring(0, delimIdx);
            this.receiveBuffer = this.receiveBuffer.substring(delimIdx + TCP_DELIMITER.length);
            // Trim any trailing newlines the Lua side may append.
            const trimmed = jsonStr.trim();
            if (trimmed.length === 0) {
                continue;
            }
            try {
                const msg = JSON.parse(trimmed);
                this.handleLuaMessage(msg);
            }
            catch (e) {
                this.log('JSON parse error', e.message, trimmed.substring(0, 200));
            }
        }
    }
    /**
     * Central dispatcher for messages arriving from EggyDebugger.lua.
     *
     * Messages with a `callbackId` are responses to earlier `sendRequest`
     * calls and are routed to their Promise callback.
     *
     * Messages without a `callbackId` are unsolicited events such as
     * stop notifications and output.
     */
    handleLuaMessage(msg) {
        // ── Response to a pending request ──────────────────────────────
        if (msg.callbackId && this.callbackMap.has(msg.callbackId)) {
            const cb = this.callbackMap.get(msg.callbackId);
            this.callbackMap.delete(msg.callbackId);
            cb(msg);
            return;
        }
        // ── Unsolicited events ─────────────────────────────────────────
        const info = msg.info ?? {};
        const reason = info.reason;
        if (reason) {
            // All stop reasons carry a stack snapshot.
            this.currentStacks = info.stack ?? msg.stack ?? [];
            let stoppedReason;
            switch (reason) {
                case 'breakpoint':
                    stoppedReason = 'breakpoint';
                    break;
                case 'entry':
                    stoppedReason = 'entry';
                    break;
                case 'step':
                    stoppedReason = 'step';
                    break;
                case 'pause':
                    stoppedReason = 'pause';
                    break;
                default:
                    stoppedReason = reason;
                    break;
            }
            this.sendEvent(new debugadapter_1.StoppedEvent(stoppedReason, THREAD_ID));
            return;
        }
        // ── output event ───────────────────────────────────────────────
        if (info.logInfo !== undefined) {
            const text = String(info.logInfo);
            const printLevel = info.printLevel ?? 0;
            let category;
            switch (printLevel) {
                case 2:
                    category = 'stderr';
                    break;
                case 3:
                    category = 'stderr';
                    break;
                default:
                    category = 'stdout';
                    break;
            }
            this.sendEvent(new debugadapter_1.OutputEvent(text + '\n', category));
            return;
        }
        // ── refreshLuaMemory (informational) ───────────────────────────
        if (info.memInfo !== undefined) {
            this.sendEvent(new debugadapter_1.OutputEvent(`[Memory] ${info.memInfo}\n`, 'console'));
            return;
        }
        this.log('Unhandled message', JSON.stringify(msg).substring(0, 300));
    }
    // ════════════════════════════════════════════════════════════════════
    // Helpers
    // ════════════════════════════════════════════════════════════════════
    closeSocket() {
        if (this.socket) {
            const sock = this.socket;
            this.socket = null; // prevent further sends
            try {
                // Try to send disconnect message, but don't rely on it.
                // The C++ side will detect the TCP disconnect via recv() returning 0.
                if (!sock.destroyed) {
                    sock.write(JSON.stringify({ cmd: 'disconnect', info: {} }) + TCP_DELIMITER + '\n');
                }
            }
            catch { /* ignore */ }
            sock.destroy();
        }
        if (this.tcpServer) {
            this.tcpServer.close();
            this.tcpServer = null;
            this.log(`closeSocket: tcpServer closed`);
        }
        this.callbackMap.clear();
        this.receiveBuffer = '';
        this.currentStacks = [];
        // Clear path resolution caches so a new debug session starts fresh
        this.sourcePathMap.clear();
        this.resolvedPathCache.clear();
        this.searchFileIndex.clear();
    }
    log(...msgs) {
        const text = msgs.map((m) => (typeof m === 'string' ? m : JSON.stringify(m))).join(' ');
        this.sendEvent(new debugadapter_1.OutputEvent(`[LuaDebug] ${text}\n`, 'console'));
    }
    // ════════════════════════════════════════════════════════════════════
    // Path Resolution (searchPaths support)
    // ════════════════════════════════════════════════════════════════════
    /**
     * Recursively scan all searchPaths directories and build an index of
     * every file found.  Each file is stored with its normalized path
     * (lowercase, forward-slash) as the key.
     */
    buildSearchFileIndex() {
        this.searchFileIndex.clear();
        for (const searchRoot of this.searchPaths) {
            const normalRoot = searchRoot.replace(/\\/g, '/');
            this.walkDirectory(normalRoot);
        }
        // Also register all indexed files into sourcePathMap so that
        // files without breakpoints can still be resolved correctly
        // (e.g. stepping into a module that has no breakpoints set).
        this.registerSearchIndexToSourcePathMap();
    }
    /** Register all files from searchFileIndex into sourcePathMap using
     *  multi-level suffix keys, same logic as sendBreakpointsToLua.
     *  This ensures files without breakpoints can still be resolved. */
    registerSearchIndexToSourcePathMap() {
        for (const [normalizedPath, originalPath] of this.searchFileIndex) {
            const segments = normalizedPath.split('/');
            for (let i = segments.length - 1; i >= 0; i--) {
                const suffix = segments.slice(i).join('/');
                if (!this.sourcePathMap.has(suffix)) {
                    this.sourcePathMap.set(suffix, originalPath);
                }
            }
        }
    }
    walkDirectory(dir) {
        let entries;
        try {
            entries = fs.readdirSync(dir, { withFileTypes: true });
        }
        catch {
            return; // directory doesn't exist or no permission
        }
        for (const entry of entries) {
            const fullPath = dir + '/' + entry.name;
            if (entry.isDirectory()) {
                this.walkDirectory(fullPath);
            }
            else if (entry.isFile()) {
                const normalized = fullPath.toLowerCase();
                this.searchFileIndex.set(normalized, fullPath);
            }
        }
    }
    /**
     * Look up sourcePathMap using longest-suffix-first matching.
     *
     * For a Lua source like "client/math_tests/init.lua", we try:
     *   "client/math_tests/init.lua" → "math_tests/init.lua" → "init.lua"
     * This ensures that when multiple files share the same basename (e.g. init.lua),
     * the most specific (longest) match wins.
     */
    lookupSourcePathMap(luaSource) {
        const normalized = luaSource.replace(/\\/g, '/').toLowerCase();
        const segments = normalized.split('/');
        for (let i = 0; i < segments.length; i++) {
            const suffix = segments.slice(i).join('/');
            const mapped = this.sourcePathMap.get(suffix);
            if (mapped) {
                return mapped;
            }
        }
        return undefined;
    }
    /**
     * Resolve a Lua source path to an absolute file path on disk.
     *
     * Strategy (in order):
     * 1. If already absolute and exists → return as-is.
     * 2. sourcePathMap lookup (basename from breakpoints).
     * 3. cwd + relative path.
     * 4. Longest-suffix match across searchPaths file index.
     *    - Lua uses both '.' and '/' as path separators,
     *      so "game.logic.player" means "game/logic/player.lua".
     *    - We normalize the query to '/' separators and find the
     *      indexed file whose path ends with the longest matching suffix.
     *
     * @param luaSource  The source path as reported by Lua (debug.getinfo).
     * @returns Resolved absolute path, or the original path if unresolvable.
     */
    resolveSourcePath(luaSource) {
        if (!luaSource) {
            return '';
        }
        // Check cache first
        const cached = this.resolvedPathCache.get(luaSource);
        if (cached !== undefined) {
            return cached;
        }
        let resolved = luaSource;
        if (path.isAbsolute(luaSource)) {
            // Already absolute – just normalize separators
            resolved = luaSource.replace(/\\/g, '/');
        }
        else {
            // 1. sourcePathMap (suffix lookup from breakpoints)
            //    Try from longest suffix to shortest to disambiguate same-name files.
            const mapped = this.lookupSourcePathMap(luaSource);
            if (mapped && this.fileExists(mapped)) {
                resolved = mapped;
            }
            else {
                // 2. cwd + relative path
                const cwd = this.launchArgs?.cwd ?? '';
                if (cwd) {
                    const cwdPath = path.join(cwd, luaSource).replace(/\\/g, '/');
                    if (this.fileExists(cwdPath)) {
                        resolved = cwdPath;
                    }
                    else {
                        // 3. Longest-suffix match in searchPaths
                        const suffixMatch = this.findBySuffixMatch(luaSource);
                        if (suffixMatch) {
                            resolved = suffixMatch;
                        }
                        else {
                            // Fallback: cwd + relative (even if not existing)
                            resolved = cwdPath;
                        }
                    }
                }
                else {
                    // No cwd, try suffix match directly
                    const suffixMatch = this.findBySuffixMatch(luaSource);
                    if (suffixMatch) {
                        resolved = suffixMatch;
                    }
                }
            }
        }
        this.resolvedPathCache.set(luaSource, resolved);
        return resolved;
    }
    /**
     * Find the best matching file in the searchFileIndex using longest
     * suffix match from the end of the path.
     *
     * Lua path conventions:
     * - Both '.' and '/' (and '\') are treated as path separators.
     * - "game.logic.player" → search for suffix "game/logic/player.lua"
     * - "scripts/game/player.lua" → search for suffix "scripts/game/player.lua"
     *
     * Algorithm:
     * - Normalize the query: replace '.' and '\' with '/', ensure .lua extension.
     * - Split into path segments from the end.
     * - For each candidate in the index, check if it ends with the query suffix.
     * - Among all matches, pick the one with the longest matching suffix
     *   (i.e., the most specific match).
     *
     * @param luaPath  The Lua source path (may use '.' as separator).
     * @returns The absolute path of the best match, or null.
     */
    findBySuffixMatch(luaPath) {
        if (this.searchFileIndex.size === 0) {
            return null;
        }
        const query = this.normalizeLuaPathToQuery(luaPath);
        const queryLower = query.toLowerCase();
        const querySegments = queryLower.split('/');
        // Collect ALL matches grouped by match length
        let bestMatchLen = 0;
        let bestMatches = [];
        for (const [normalizedPath, originalPath] of this.searchFileIndex) {
            // Quick check: must end with the filename at minimum
            const fileName = querySegments[querySegments.length - 1];
            if (!normalizedPath.endsWith('/' + fileName)
                && normalizedPath !== fileName) {
                continue;
            }
            const candidateSegments = normalizedPath.split('/');
            // Count how many segments match from the end
            let matchLen = 0;
            let qi = querySegments.length - 1;
            let ci = candidateSegments.length - 1;
            while (qi >= 0 && ci >= 0) {
                if (querySegments[qi] === candidateSegments[ci]) {
                    matchLen++;
                    qi--;
                    ci--;
                }
                else {
                    break;
                }
            }
            if (matchLen > 0) {
                if (matchLen > bestMatchLen) {
                    bestMatchLen = matchLen;
                    bestMatches = [originalPath];
                }
                else if (matchLen === bestMatchLen) {
                    bestMatches.push(originalPath);
                }
            }
        }
        if (bestMatches.length === 0) {
            return null;
        }
        if (bestMatches.length === 1) {
            this.log(`findBySuffixMatch: "${luaPath}" -> "${bestMatches[0]}" (matched ${bestMatchLen} segments)`);
            return bestMatches[0];
        }
        // Multiple candidates with same match length — need user to choose.
        // Use the async picker; for now return the first match and schedule the picker.
        this.log(`findBySuffixMatch: "${luaPath}" has ${bestMatches.length} ambiguous matches (${bestMatchLen} segments), prompting user...`);
        this.promptUserForPathChoice(luaPath, bestMatches);
        // Return first match as interim (will be updated by user choice)
        return bestMatches[0];
    }
    /**
     * Normalize a Lua source path into a query suitable for suffix matching.
     * Handles Lua's '.' as path separator convention.
     */
    normalizeLuaPathToQuery(luaPath) {
        let query = luaPath.replace(/\\/g, '/');
        const ext = this.launchArgs?.luaFileExtension ?? '.lua';
        const hasExt = query.toLowerCase().endsWith(ext.toLowerCase());
        if (!hasExt) {
            // Lua module path: "game.logic.player" → "game/logic/player.lua"
            query = query.replace(/\./g, '/') + ext;
        }
        else {
            // Has extension — only replace dots in the directory part
            const lastSlash = query.lastIndexOf('/');
            const extIdx = query.toLowerCase().lastIndexOf(ext.toLowerCase());
            if (lastSlash >= 0) {
                const dirPart = query.substring(0, lastSlash).replace(/\./g, '/');
                const filePart = query.substring(lastSlash);
                query = dirPart + filePart;
            }
            else if (extIdx > 0) {
                // "game.logic.player.lua" → "game/logic/player.lua"
                const modPart = query.substring(0, extIdx).replace(/\./g, '/');
                const extPart = query.substring(extIdx);
                query = modPart + extPart;
            }
        }
        // Remove leading './' or '/'
        return query.replace(/^\.?\//, '');
    }
    /**
     * Show a VS Code quick-pick dialog to let the user choose among ambiguous
     * path matches.  The chosen result is cached so subsequent lookups are instant.
     */
    async promptUserForPathChoice(luaPath, candidates) {
        // Import vscode dynamically to avoid bundling issues
        let vscode;
        try {
            vscode = require('vscode');
        }
        catch {
            // Not available (e.g. running outside VS Code) — just use first match
            return;
        }
        const items = candidates.map(c => ({
            label: path.basename(c),
            description: c,
            fullPath: c,
        }));
        const picked = await vscode.window.showQuickPick(items, {
            placeHolder: `Multiple files match "${luaPath}" — please choose the correct source:`,
            title: 'Ambiguous Lua Source Path',
        });
        if (picked) {
            this.log(`promptUserForPathChoice: user chose "${picked.fullPath}" for "${luaPath}"`);
            this.resolvedPathCache.set(luaPath, picked.fullPath);
        }
    }
    /** Check if a file exists (cached-friendly). */
    fileExists(filePath) {
        try {
            return fs.statSync(filePath).isFile();
        }
        catch {
            return false;
        }
    }
}
exports.LuaDebugSession = LuaDebugSession;
//# sourceMappingURL=lua_debug_session.js.map