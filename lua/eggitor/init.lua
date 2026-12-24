local M = {}

local actions = {
  diff = { "code", "diff", "--show-diff" },
  init = { "code", "init" },
  instances = { "editor-instances", "list" },
  logs = { "log", "tail" },
  play = { "play", "start" },
  pull = { "code", "pull" },
  push = { "code", "push" },
  start = { "start" },
  status = { "status" },
  stop = { "play", "stop" },
  validate = { "code", "validate" },
}
local targeted = { init = true, logs = true, play = true, status = true, stop = true }
local subcommands = vim.tbl_keys(actions)
local updates = { "version", "check", "update", "rollback" }
vim.list_extend(subcommands, updates)
table.insert(subcommands, "debug")
table.insert(subcommands, "sidebar")
table.insert(subcommands, "console")
table.sort(subcommands)

local output
local pending = false

local function notify(message, level)
  vim.notify(message, level, { title = "Eggitor" })
end

local function show_result(result, verb, cwd)
  pending = false
  local parts = {}
  for _, stream in ipairs({ result.stdout or "", result.stderr or "" }) do
    local body = stream:gsub("\n+$", "")
    if body ~= "" then parts[#parts + 1] = body end
  end
  local content = table.concat(parts, "\n")
  if result.code ~= 0 then
    notify(("%s 失败（退出码 %d）"):format(verb, result.code), vim.log.levels.ERROR)
  end
  if content == "" then
    if result.code == 0 then notify(verb == "logs" and "日志为空" or "命令已完成") end
    return
  end

  if not output or not vim.api.nvim_buf_is_valid(output) then
    output = vim.api.nvim_create_buf(false, true)
    vim.api.nvim_buf_set_name(output, "Eggitor://output")
    vim.bo[output].buftype = "nofile"
    vim.bo[output].bufhidden = "wipe"
    vim.bo[output].swapfile = false
  end
  vim.b[output].eggitor_cwd = cwd
  vim.bo[output].modifiable = true
  vim.api.nvim_buf_set_lines(output, 0, -1, false, vim.split(content, "\n", { plain = true }))
  vim.bo[output].modifiable = false

  local win = vim.fn.bufwinid(output)
  if win == -1 then
    win = vim.api.nvim_open_win(output, true, { split = "below", win = -1, height = 12 })
  else
    vim.api.nvim_set_current_win(win)
  end
  local line = verb == "logs" and vim.api.nvim_buf_line_count(output) or 1
  vim.api.nvim_win_set_cursor(win, { line, 0 })
end

local function spawn(argv, cwd, callback)
  local ok, err = pcall(vim.system, argv, { cwd = cwd, text = true }, vim.schedule_wrap(callback))
  if not ok then callback({ code = -1, stderr = tostring(err) }) end
end

local function workspace()
  local cwd = vim.fn.getcwd()
  if vim.b.eggitor_cwd then
    cwd = vim.b.eggitor_cwd
    return vim.fs.root(cwd, "eggy.json"), cwd
  end
  return vim.fs.root(0, "eggy.json") or vim.fs.root(cwd, "eggy.json"), cwd
end

local function project_config(root)
  local ok, data = pcall(function()
    return vim.json.decode(table.concat(vim.fn.readfile(vim.fs.joinpath(root, "eggy.json")), "\n"))
  end)
  if not ok or type(data) ~= "table" then return nil, "无法读取 eggy.json" end
  return data
end

function M.panel_port(root)
  if not root then return require("eggitor.connection").active_port() or 9000 end
  local listener = vim.g.eggitor_local_listener
  if listener and vim.fs.normalize(vim.uv.fs_realpath(root) or root) == listener.root then return listener.port end
  local config, err = project_config(root)
  if not config then return nil, err end
  return config.serverPort or 9000
end

local function project_id(root)
  local data, err = project_config(root)
  if not data then return nil, err end
  local id = data.projectID
  if type(id) == "string" and vim.trim(id) ~= "" then return vim.trim(id) end
  if type(id) == "number" and id > 0 and id <= 9007199254740991 and id % 1 == 0 then
    return ("%.0f"):format(id)
  end
  return nil, "eggy.json 缺少有效的 projectID"
end

function M.complete(lead, command)
  if command:match("Eggitor!?%s+%S+%s") then return {} end
  return vim.tbl_filter(function(verb) return vim.startswith(verb, lead) end, subcommands)
end

function M.run(opts)
  local verb, argument = vim.trim(opts.args):match("^(%S+)%s*(.*)$")
  if not vim.tbl_contains(subcommands, verb) then
    notify("可用命令  " .. table.concat(subcommands, "  "))
    return
  end
  if opts.bang and verb ~= "pull" then
    notify("! 仅用于允许 pull 覆盖本地文件", vim.log.levels.ERROR)
    return
  end

  if vim.tbl_contains(updates, verb) then
    if argument ~= "" then return notify(verb .. " 无需额外参数", vim.log.levels.ERROR) end
    return require("eggitor.update").run(verb)
  end
  local root, cwd = workspace()
  cwd = root or cwd
  if verb == "debug" then
    require("eggitor.debug").attach(cwd, argument)
    return
  end
  if verb == "sidebar" or verb == "console" then
    local panel = require("eggitor." .. verb)
    local port = argument ~= "" and argument or vim.b.eggitor_port or ""
    if port == "" and verb == "sidebar" then port = panel.current_port(cwd) or "" end
    if port == "" then
      local err
      port, err = M.panel_port(root)
      if err then
        notify(err, vim.log.levels.ERROR)
        return
      end
    end
    panel.open(cwd, tonumber(port))
    return
  end
  if pending then
    notify("正在等待上一条 editor-cli 命令完成", vim.log.levels.WARN)
    return
  end

  local args = vim.list_extend({}, actions[verb])
  local target = targeted[verb] and argument ~= "" and argument or nil
  if verb == "logs" then
    local count, selector = argument:match("^(%S+)%s*(.*)$")
    if count and (not count:match("^%d+$") or tonumber(count) == 0) then
      notify("用法  :Eggitor logs [行数] [实例]", vim.log.levels.ERROR)
      return
    end
    vim.list_extend(args, { "--lines", count or "100" })
    target = selector and selector ~= "" and selector or nil
  elseif verb == "start" and argument ~= "" then
    vim.list_extend(args, { "--map", argument })
  elseif not targeted[verb] and argument ~= "" then
    notify(verb .. " 无需额外参数", vim.log.levels.ERROR)
    return
  end

  if args[1] == "code" then
    if not root and verb ~= "init" then
      notify("请从含有 eggy.json 的 Lua 工程运行 " .. verb, vim.log.levels.ERROR)
      return
    end
    vim.list_extend(args, { "--workspace", cwd })
    if opts.bang then table.insert(args, "--yes") end
  end

  local bound_id
  if root and not target and ((verb == "start" and argument == "") or (targeted[verb] and verb ~= "init")) then
    local err
    bound_id, err = project_id(root)
    if not bound_id then
      notify(err, vim.log.levels.ERROR)
      return
    end
    if verb == "start" then vim.list_extend(args, { "--map", bound_id }) end
  end

  local cli = vim.fs.normalize(vim.g.eggitor_cli or "~/.eggitor/cli/editor-cli.exe")
  if vim.fn.executable(cli) ~= 1 then
    notify("找不到 editor-cli  " .. cli, vim.log.levels.ERROR)
    return
  end

  local function issue(selector)
    local argv = { cli }
    if selector then vim.list_extend(argv, { "--editor-instance", selector }) end
    vim.list_extend(argv, args)
    spawn(argv, cwd, function(result) show_result(result, verb, cwd) end)
  end

  pending = true
  if not bound_id or verb == "start" then
    issue(target)
    return
  end

  -- editor-cli accepts an HTTP port as the instance selector. projectID is a map ID.
  spawn({ cli, "--json", "editor-instances", "list" }, cwd, function(result)
    if result.code ~= 0 then
      show_result(result, "instances", cwd)
      return
    end
    local ok, data = pcall(vim.json.decode, result.stdout or "")
    if not ok or type(data) ~= "table" or type(data.instances) ~= "table" then
      pending = false
      notify("无法读取编辑器实例列表", vim.log.levels.ERROR)
      return
    end
    local matches = vim.tbl_filter(function(instance)
      return type(instance) == "table" and tostring(instance.map_id) == bound_id
        and instance.status == "alive" and type(instance.http_port) == "number" and instance.http_port > 0
    end, data.instances)
    if #matches == 1 then
      issue(tostring(matches[1].http_port))
      return
    end
    pending = false
    if #matches == 0 then
      notify("当前工程的地图尚未连接  :Eggitor start", vim.log.levels.WARN)
    else
      notify("有多个匹配实例  :Eggitor instances 可查看端口", vim.log.levels.WARN)
    end
  end)
end

return M
