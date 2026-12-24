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
exports.WebSocketHost = exports.ConnectionStatus = void 0;
const ws_1 = __importStar(require("ws"));
// Standalone Eggitor.nvim adapter. Reserve stdout for the Neovim message stream.
const console = { log() {}, error() {} };
class EventEmitter {
    listeners = new Set();
    event = (listener) => {
        this.listeners.add(listener);
        return { dispose: () => this.listeners.delete(listener) };
    };
    fire(value) {
        for (const listener of this.listeners) listener(value);
    }
}
const crypto = __importStar(require("crypto"));
var ConnectionStatus;
(function (ConnectionStatus) {
    ConnectionStatus["DISCONNECTED"] = "disconnected";
    ConnectionStatus["CONNECTED"] = "connected";
    ConnectionStatus["ERROR"] = "error";
})(ConnectionStatus || (exports.ConnectionStatus = ConnectionStatus = {}));
class WebSocketHost {
    wss = null;
    clients = new Map(); // 多客户端管理
    _status = ConnectionStatus.DISCONNECTED;
    requestId = 1;
    pendingRequests = new Map();
    rpcTimeout = 30000; // 30秒超时
    clientCounter = 0; // 客户端计数器
    // 创建事件发射器
    onMessageEmitter = new EventEmitter();
    onStatusChangeEmitter = new EventEmitter();
    onErrorEmitter = new EventEmitter();
    onRpcEmitter = new EventEmitter();
    onTraceEmitter = new EventEmitter();
    onClientConnectedEmitter = new EventEmitter();
    onClientDisconnectedEmitter = new EventEmitter();
    onClientsChangedEmitter = new EventEmitter();
    // 公开的事件
    onMessage = this.onMessageEmitter.event;
    onStatusChange = this.onStatusChangeEmitter.event;
    onError = this.onErrorEmitter.event;
    onRpc = this.onRpcEmitter.event;
    onTrace = this.onTraceEmitter.event;
    onClientConnected = this.onClientConnectedEmitter.event;
    onClientDisconnected = this.onClientDisconnectedEmitter.event;
    onClientsChanged = this.onClientsChangedEmitter.event;
    constructor(rpcTimeoutMs) {
        if (rpcTimeoutMs !== undefined) {
            this.rpcTimeout = rpcTimeoutMs;
        }
    }
    /**
     * 生成认证令牌（与客户端验证算法一致）
     */
    generateAuthToken(protocol) {
        try {
            // 5分钟时间窗口（与Python客户端一致）
            const timestamp = Math.floor(Date.now() / 1000 / 300);
            // 生成数据字符串（与Python客户端算法完全一致）
            const data = `auth_${protocol}_${timestamp}_2026`;
            // 计算SHA256哈希，取前24位
            const hash = crypto.createHash('sha256').update(data).digest('hex').substring(0, 24);
            // Base64编码 "timestamp:hash"
            const token = Buffer.from(`${timestamp}:${hash}`).toString('base64');
            return token;
        }
        catch (error) {
            console.error('生成认证令牌失败:', error);
            return '';
        }
    }
    get status() {
        return this._status;
    }
    /**
     * 启动WebSocket服务器
     */
    start(serverPort, Server) {
        if (this.wss) {
            this.stop();
        }
        this._setStatus(ConnectionStatus.DISCONNECTED);
        try {
            this.wss = new Server({
                port: serverPort
            });
            this.wss.on('headers', (headers, request) => {
                const protocol = request.headers['sec-websocket-protocol'];
                if (protocol) {
                    const authToken = this.generateAuthToken(protocol.trim());
                    headers.push(`X-Eggitor-Auth-Token: ${authToken}`);
                }
            });
            // 支持多客户端连接
            this.wss.on('connection', (ws, request) => {
                // 从URL查询参数中获取用户标识
                const url = new URL(request.url, `http://${request.headers.host}`);
                const userId = url.searchParams.get('userId');
                const userName = url.searchParams.get('userName');
                let clientId;
                let isReconnection = false;
                let existingClient;
                if (userId) {
                    // 使用提供的用户标识作为客户端ID
                    clientId = this._sanitizeUserId(userId);
                    existingClient = this.clients.get(clientId);
                    if (existingClient) {
                        // 检查是否是重连（旧连接已断开）
                        if (existingClient.ws.readyState === ws_1.default.CLOSED ||
                            existingClient.ws.readyState === ws_1.default.CLOSING) {
                            isReconnection = true;
                            this.onMessageEmitter.fire(`检测到客户端 ${existingClient.name} 重新连接`);
                        }
                        else {
                            // 旧连接仍然活跃，强制断开
                            existingClient.ws.close(1000, "新连接已建立");
                            isReconnection = true;
                            this.onMessageEmitter.fire(`客户端 ${existingClient.name} 的旧连接被新连接替换`);
                        }
                    }
                }
                else {
                    // 没有提供用户标识，生成随机客户端ID
                    clientId = this._generateClientId();
                }
                const clientNumber = isReconnection ?
                    this._extractClientNumber(existingClient?.name) :
                    this._getNextClientNumber();
                const finalName = userName ||
                    (isReconnection && existingClient ? existingClient.name : `客户端-${clientNumber}`);
                const clientInfo = {
                    id: clientId,
                    ws: ws,
                    connectedAt: isReconnection ? existingClient.connectedAt : new Date(),
                    lastActivity: new Date(),
                    userAgent: request.headers['user-agent'],
                    name: finalName,
                    status: 'connected'
                };
                // 添加到客户端列表（覆盖旧的连接信息）
                this.clients.set(clientId, clientInfo);
                this._updateConnectionStatus();
                if (isReconnection) {
                    this.onMessageEmitter.fire(`客户端 ${clientInfo.name} 重新连接成功`);
                }
                else {
                    this.onMessageEmitter.fire(`客户端 ${clientInfo.name} 已连接`);
                }
                this.onClientConnectedEmitter.fire(clientInfo);
                this._notifyClientsChanged();
                // 监听客户端消息
                ws.on('message', (data) => {
                    const message = data.toString();
                    console.log(`收到来自 ${clientInfo.name} 的消息:`, message);
                    // 更新最后活动时间
                    clientInfo.lastActivity = new Date();
                    // 处理可能的RPC响应
                    this._handlePossibleRpcResponse(message, clientId);
                });
                ws.on('error', (error) => {
                    this.onErrorEmitter.fire(`客户端 ${clientInfo.name} 错误: ${error.message}`);
                    this._handleClientDisconnect(clientId, ws, `错误: ${error.message}`);
                });
                ws.on('close', (code, reason) => {
                    const reasonText = reason ? reason.toString() : 'No reason';
                    this.onMessageEmitter.fire(`客户端 ${clientInfo.name} 断开连接: Code=${code}, Reason=${reasonText}`);
                    this._handleClientDisconnect(clientId, ws, `连接关闭: Code=${code}, Reason=${reasonText}`);
                });
                // 发送欢迎消息
                this._sendToClient(clientId, JSON.stringify({
                    jsonrpc: '2.0',
                    method: 'welcome',
                    params: {
                        clientId: clientId,
                        serverTime: new Date().toISOString()
                    }
                }));
            });
            this.wss.on('error', (err) => {
                this._setStatus(ConnectionStatus.ERROR);
                this.onErrorEmitter.fire(`WebSocket服务器错误: ${err.message}`);
                // 拒绝所有待处理的请求
                this._rejectAllPendingRequests(new Error(`WebSocket服务器错误: ${err.message}`));
            });
        }
        catch (error) {
            this.onErrorEmitter.fire(`启动失败: ${error.message}`);
            this._setStatus(ConnectionStatus.ERROR);
            return false;
        }
        return true;
    }
    /**
     * 断开WebSocket连接
     */
    stop() {
        if (this.wss) {
            // 关闭所有客户端连接
            for (const [clientId, clientInfo] of this.clients) {
                clientInfo.ws.close(1000, "服务器已关闭");
            }
            this.clients.clear();
            // 关闭服务器
            this.wss.close((err) => {
                if (err) {
                    console.error('关闭WebSocket服务器时出错:', err);
                }
                else {
                    console.log('WebSocket服务器已成功关闭');
                }
            });
            this.wss = null;
            this._setStatus(ConnectionStatus.DISCONNECTED);
            // 拒绝所有待处理的请求
            this._rejectAllPendingRequests(new Error('连接已手动断开'));
            this._notifyClientsChanged();
        }
    }
    /**
     * 获取所有连接的客户端
     */
    getClients() {
        return Array.from(this.clients.values());
    }
    /**
     * 获取特定客户端信息
     */
    getClient(clientId) {
        return this.clients.get(clientId);
    }
    /**
     * 断开特定客户端
     */
    disconnectClient(clientId) {
        const clientInfo = this.clients.get(clientId);
        if (clientInfo) {
            clientInfo.ws.close(1000, "服务器主动断开");
            return true;
        }
        return false;
    }
    /**
     * 向所有客户端广播消息
     */
    broadcastMessage(message) {
        let successCount = 0;
        for (const [clientId, clientInfo] of this.clients) {
            if (this._sendToClient(clientId, message)) {
                successCount++;
            }
        }
        return successCount;
    }
    /**
     * 向特定客户端发送消息
     */
    sendMessageToClient(clientId, message) {
        return this._sendToClient(clientId, message);
    }
    /**
     * 重命名客户端
     */
    renameClient(clientId, newName) {
        const clientInfo = this.clients.get(clientId);
        if (clientInfo) {
            const oldName = clientInfo.name;
            clientInfo.name = newName;
            this.onMessageEmitter.fire(`客户端 ${oldName} 重命名为 ${newName}`);
            this._notifyClientsChanged();
            return true;
        }
        return false;
    }
    /**
     * 调用RPC方法（支持指定客户端或广播）
     * @param method 方法名
     * @param params 参数
     * @param clientId 可选的客户端ID，如果不指定则广播给所有客户端
     * @returns 返回包含结果的Promise
     */
    async callMethod(method, params = {}, clientId) {
        return new Promise((resolve, reject) => {
            if (this.clients.size === 0) {
                reject(new Error("没有连接的客户端"));
                return;
            }
            // 生成请求ID
            const requestId = this._getNextRequestId();
            // 构造RPC请求对象
            const request = {
                jsonrpc: '2.0',
                method,
                params,
                id: requestId,
                clientId: clientId
            };
            if (clientId) {
                // 发送给特定客户端
                const clientInfo = this.clients.get(clientId);
                if (!clientInfo) {
                    reject(new Error(`客户端 ${clientId} 不存在`));
                    return;
                }
                // 设置超时
                const timeoutId = setTimeout(() => {
                    if (this.pendingRequests.has(requestId)) {
                        this.pendingRequests.delete(requestId);
                        reject(new Error(`调用 ${method} 超时`));
                    }
                }, this.rpcTimeout);
                // 存储挂起的请求
                this.pendingRequests.set(requestId, {
                    resolve: (result) => {
                        resolve(result);
                    },
                    reject,
                    timeout: timeoutId,
                    targetClientId: clientId
                });
                // 发送请求
                if (!this._sendToClient(clientId, JSON.stringify(request))) {
                    clearTimeout(timeoutId);
                    this.pendingRequests.delete(requestId);
                    reject(new Error("发送消息失败"));
                }
            }
            else {
                // 广播给所有客户端（暂时只支持单个客户端响应）
                if (this.clients.size === 1) {
                    const firstClientId = this.clients.keys().next().value;
                    return this.callMethod(method, params, firstClientId);
                }
                else {
                    // 对于多客户端广播，这里需要更复杂的逻辑
                    reject(new Error("多客户端广播RPC调用暂不支持，请指定特定客户端ID"));
                }
            }
        });
    }
    /**
     * 向特定客户端发送消息的私有方法
     */
    _sendToClient(clientId, message) {
        const clientInfo = this.clients.get(clientId);
        if (clientInfo && clientInfo.status === 'connected') {
            try {
                clientInfo.ws.send(message);
                clientInfo.lastActivity = new Date();
                return true;
            }
            catch (error) {
                this.onErrorEmitter.fire(`发送消息给客户端 ${clientInfo.name} 失败: ${error.message}`);
                this._handleClientDisconnect(clientId, clientInfo.ws, `发送消息失败: ${error.message}`);
                return false;
            }
        }
        return false;
    }
    /**
     * 生成客户端ID
     */
    _generateClientId() {
        return `client_${Date.now()}_${Math.random().toString(36).substr(2, 9)}`;
    }
    /**
     * 获取下一个客户端编号
     */
    _getNextClientNumber() {
        return ++this.clientCounter;
    }
    /**
     * 处理客户端断开连接
     */
    _handleClientDisconnect(clientId, ws, reason) {
        const clientInfo = this.clients.get(clientId);
        if (clientInfo && clientInfo.ws === ws) {
            clientInfo.status = 'disconnected';
            this.clients.delete(clientId);
            this.onClientDisconnectedEmitter.fire(clientInfo);
            this._updateConnectionStatus();
            this._notifyClientsChanged();
            // 拒绝该客户端的待处理请求
            for (const [reqId, { reject, timeout, targetClientId }] of this.pendingRequests.entries()) {
                if (targetClientId === clientId) {
                    clearTimeout(timeout);
                    this.pendingRequests.delete(reqId);
                    reject(new Error(`客户端 ${clientId} 已断开连接`));
                }
            }
        }
    }
    /**
     * 更新连接状态
     */
    _updateConnectionStatus() {
        const connectedClients = this.clients.size;
        if (connectedClients === 0) {
            this._setStatus(ConnectionStatus.DISCONNECTED);
            this.clientCounter = 0;
        }
        else {
            this._setStatus(ConnectionStatus.CONNECTED);
        }
    }
    /**
     * 通知客户端列表变化
     */
    _notifyClientsChanged() {
        this.onClientsChangedEmitter.fire(this.getClients());
    }
    _setStatus(status) {
        if (this._status !== status) {
            this._status = status;
            this.onStatusChangeEmitter.fire(status);
        }
    }
    _getNextRequestId() {
        return this.requestId++;
    }
    _handlePossibleRpcResponse(message, clientId) {
        try {
            const response = JSON.parse(message);
            console.log('处理RPC响应:', response);
            // 检查是否是有效的RPC响应
            if (response && typeof response.id === 'number' &&
                (response.result !== undefined || response.error !== undefined)) {
                // 查找相应的挂起请求
                if (this.pendingRequests.has(response.id)) {
                    const { resolve, reject, timeout } = this.pendingRequests.get(response.id);
                    // 清除超时
                    clearTimeout(timeout);
                    // 删除挂起的请求
                    this.pendingRequests.delete(response.id);
                    // 使用微任务立即解析Promise，确保在当前事件循环完成
                    if (response.error !== undefined) {
                        // 处理错误
                        const error = new Error(`RPC错误 (${response.error.code}): ${response.error.message}`);
                        this.onTraceEmitter.fire(`RPC Traceback:\n${response.error.message}`);
                        // 立即执行reject
                        reject(error);
                    }
                    else {
                        // 处理成功结果，立即执行resolve
                        resolve(response.result);
                    }
                }
                else {
                    console.log(`未找到挂起的请求 ID: ${response.id}`);
                }
            }
            else {
                // 来自客户端端的rpc调用
                const rpcMsg = JSON.parse(message);
                if (rpcMsg && rpcMsg.method !== undefined) {
                    rpcMsg.clientId = clientId; // 设置来源客户端ID
                    this.onRpcEmitter.fire(rpcMsg);
                    return;
                }
                console.log('收到非RPC响应或通知:', message);
            }
        }
        catch (error) {
            // 不是JSON或不是RPC响应，通过事件发射出去
            this.onMessageEmitter.fire(message);
            console.log('非JSON消息或解析错误:', message);
        }
    }
    _rejectAllPendingRequests(error) {
        // 拒绝所有待处理的请求
        for (const [id, { reject, timeout }] of this.pendingRequests.entries()) {
            clearTimeout(timeout);
            reject(error);
        }
        // 清空映射
        this.pendingRequests.clear();
    }
    /**
     * 清理用户输入的ID，去除非法字符
     */
    _sanitizeUserId(userId) {
        // 移除非字母数字字符，只保留字母、数字、下划线和连字符
        return userId.replace(/[^a-zA-Z0-9_-]/g, '').substring(0, 50) || 'anonymous';
    }
    /**
     * 从客户端名称中提取编号，用于重连时保持一致性
     */
    _extractClientNumber(clientName) {
        if (!clientName) {
            return this._getNextClientNumber();
        }
        const match = clientName.match(/客户端-(\d+)$/);
        if (match) {
            return parseInt(match[1], 10);
        }
        return this._getNextClientNumber();
    }
    dispose() {
        this.stop();
        this.onMessageEmitter.dispose();
        this.onStatusChangeEmitter.dispose();
        this.onErrorEmitter.dispose();
        this.onTraceEmitter.dispose();
    }
}
exports.WebSocketHost = WebSocketHost;
//# sourceMappingURL=websocket_service.js.map
