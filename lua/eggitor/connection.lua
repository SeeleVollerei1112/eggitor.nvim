local M = {}

local plugin_dir = vim.fs.normalize(vim.fs.dirname(debug.getinfo(1, "S").source:sub(2)) .. "/../..")
local sessions = {}
local log_limit = 2000

local function emit(session, event)
  for listener in pairs(session.listeners) do listener(event) end
end

local function record(session, event)
  event.time = os.date("%Y-%m-%d %H:%M:%S", math.floor(event.timestamp / 1000))
  event.message = event.message:gsub("\r\n", "\n"):gsub("\r", "\n"):gsub("%z", " "):gsub("\n$", "")
  session.sequence = session.sequence + 1
  session.history[(session.sequence - 1) % log_limit + 1] = event
  emit(session, { type = "log" })
end

local function notice(session, message, level, client)
  record(session, { message = message, tag = "neovim_" .. level, timestamp = os.time() * 1000, client = client })
end

function M.entries(session)
  local entries = {}
  for i = math.max(1, session.sequence - log_limit + 1), session.sequence do
    entries[#entries + 1] = session.history[(i - 1) % log_limit + 1]
  end
  return entries
end

function M.clear(session)
  session.history, session.sequence = {}, 0
  emit(session, { type = "log" })
end

function M.get(port)
  if not sessions[port] then
    local session = { port = port, listeners = {}, clients = {}, types = {}, history = {}, sequence = 0,
      status = "正在启动本地连接…" }
    sessions[port] = session
    notice(session, "Eggitor.nvim 已加载", "info")
  end
  return sessions[port]
end

function M.active_port()
  local port = next(sessions)
  if port and not next(sessions, port) then return port end
end

function M.subscribe(session, listener)
  session.listeners[listener] = true
  return function()
    session.listeners[listener] = nil
    if next(session.listeners) then return end
    if session.job then
      session.stopping = true
      pcall(session.job.write, session.job, nil)
    else
      sessions[session.port] = nil
    end
  end
end

local function select_client(session, client)
  local old = session.client
  session.client = client
  emit(session, { type = (old and old.id) ~= (client and client.id) and "selection" or "status" })
end

local function set_clients(session, clients)
  local previous = {}
  for _, client in ipairs(session.clients) do previous[client.id] = client end
  local selected
  for _, client in ipairs(clients) do
    if not previous[client.id] then notice(session, "客户端 " .. client.name .. " 已连接", "info") end
    previous[client.id] = nil
    if session.client and client.id == session.client.id then selected = client end
  end
  for _, client in pairs(previous) do notice(session, "客户端 " .. client.name .. " 已断开", "info") end
  session.clients = clients
  select_client(session, selected or clients[1])
end

function M.pick_client(session)
  if #session.clients < 2 then return end
  vim.ui.select(session.clients, { prompt = "Eggitor 连接", format_item = function(client) return client.name end },
    function(chosen)
      if not chosen then return end
      for _, client in ipairs(session.clients) do
        if client.id == chosen.id then
          select_client(session, client)
          return
        end
      end
    end)
end

function M.send(session, action, params)
  if not session.job or session.stopping or not session.client then return false end
  return pcall(session.job.write, session.job, vim.json.encode({
    action = action, client = session.client.id, params = params,
  }) .. "\n")
end

local function receive(session, event)
  if event.type == "listening" then
    session.status = ("等待连接 · 127.0.0.1:%d"):format(session.editor_port or session.port)
    session.waiting = true
    local address = ("正在监听 127.0.0.1:%d"):format(session.port)
    if session.pipe then
      address = ("等待开发助手连接 · localhost:%d"):format(session.editor_port)
    elseif session.editor_port then
      address = address .. (" · 开发助手连接 %d"):format(session.editor_port)
    end
    notice(session, address, "info")
    emit(session, { type = "status" })
  elseif event.type == "clients" then
    set_clients(session, event.clients)
  elseif event.type == "message_types" then
    local prefixes = {}
    for _, item in ipairs(event.items) do
      if type(item) == "table" and type(item[2]) == "string" then prefixes[tostring(item[1])] = item[2] end
    end
    session.types[event.client] = prefixes
    emit(session, { type = "log" })
  elseif event.type == "diff" then
    local job = session.job
    local function reply(action, success, message)
      if job and session.job == job and not session.stopping then
        pcall(job.write, job, vim.json.encode({
          action = action, params = { token = event.token, success = success, message = message },
        }) .. "\n")
      end
    end
    local ok, err = pcall(function()
      require("eggitor.diff").open(event.files, function() reply("diff_closed") end)
    end)
    reply("diff_result", ok, ok and "Lua diff 已打开" or tostring(err))
    notice(session, ok and ("已打开 Lua 差异 · %d 个文件"):format(#event.files) or tostring(err), ok and "info" or "error")
  elseif event.type == "log" then
    record(session, event)
  elseif event.type == "error" then
    if event.action == "listen" and not session.client then
      session.status = "连接失败 · r 重试"
      session.waiting = false
      emit(session, { type = "status" })
    end
    notice(session, event.message, "error", type(event.client) == "string" and event.client or nil)
    if type(event.client) ~= "string" or (session.client and session.client.id == event.client) then
      vim.notify(event.message, vim.log.levels.ERROR, { title = "Eggitor" })
    end
  elseif event.type == "result" then
    local message = event.message ~= "" and event.message or "操作请求已完成"
    notice(session, message, "info", event.client)
    emit(session, event)
  else
    emit(session, event)
  end
end

local function show_failure(session, status, message)
  session.status = status
  notice(session, message, "error")
  emit(session, { type = "status" })
  vim.notify(message, vim.log.levels.ERROR, { title = "Eggitor" })
end

function M.start(session, cwd)
  local root = cwd and vim.fs.root(cwd, "eggy.json")
  if root then
    root = vim.fs.normalize(vim.uv.fs_realpath(root) or root)
    if session.workspace and session.workspace ~= root then
      notice(session, "该端口的 Lua 同步已绑定到 " .. session.workspace, "warn")
    elseif not session.workspace then
      session.workspace = root
      local listener = vim.g.eggitor_local_listener
      if listener and listener.port == session.port and listener.root == root then
        session.editor_port = listener.editor_port
        session.pipe = listener.pipe
      end
      if session.job and not session.stopping then
        local ok, err = pcall(session.job.write, session.job,
          vim.json.encode({ action = "workspace", params = { root = root } }) .. "\n")
        if not ok then notice(session, "无法启用 Lua 同步  " .. tostring(err), "error") end
      end
    end
  end
  if session.job then return end
  local node = vim.fn.exepath("node")
  local missing
  if node == "" then
    missing = "Eggitor 连接需要 Node.js"
  elseif vim.fn.filereadable(vim.fs.joinpath(plugin_dir, "vendor", "eggitor", "websocket_service.js")) ~= 1 then
    missing = "缺少内置的 websocket_service.js"
  elseif not vim.uv.fs_stat(vim.fs.joinpath(plugin_dir, "node_modules", "ws", "package.json")) then
    missing = "请在 eggitor.nvim 目录运行 npm ci --ignore-scripts"
  end
  if missing then
    show_failure(session, "连接组件缺失 · r 重试", missing)
    return
  end

  session.status = "正在启动本地连接…"
  session.waiting = false
  emit(session, { type = "status" })
  local partial = ""
  local function on_output(_, chunk)
    if not chunk then return end
    local lines = vim.split(partial .. chunk, "\n", { plain = true })
    partial = table.remove(lines)
    if #lines == 0 then return end
    vim.schedule(function()
      if session.stopping or sessions[session.port] ~= session then return end
      for _, line in ipairs(lines) do
        local ok, event = pcall(vim.json.decode, line)
        if ok and type(event) == "table" then receive(session, event) end
      end
    end)
  end
  local update = require("eggitor.update")
  update.run("auto")
  local argv = { node, vim.fs.joinpath(plugin_dir, "sidebar.cjs"), tostring(session.port), session.workspace or "",
    session.pipe or "", update.dir }
  local ok, job = pcall(vim.system, argv, { stdin = true, stdout = on_output }, vim.schedule_wrap(function(result)
    local restarting = session.stopping
    session.job, session.stopping = nil, false
    if not next(session.listeners) then
      sessions[session.port] = nil
      return
    end
    session.status = "连接已停止 · r 重试"
    session.waiting = false
    set_clients(session, {})
    if restarting then
      M.start(session)
    elseif result.code ~= 0 and result.stderr and result.stderr ~= "" then
      show_failure(session, "连接启动失败 · r 重试", vim.trim(result.stderr))
    end
  end))
  if ok then
    session.job = job
  else
    show_failure(session, "连接启动失败 · r 重试", tostring(job))
  end
end

function M.resume(port)
  local listener = assert(vim.g.eggitor_local_listener)
  listener.editor_port = port
  vim.g.eggitor_local_listener = listener
  local session = sessions[listener.port]
  if session then session.editor_port = port end
  if not session or not session.job or session.stopping then
    require("eggitor.sidebar").open(listener.root, listener.port)
  end
  return 1
end

return M
