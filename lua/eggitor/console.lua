local M = {}

local connection = require("eggitor.connection")
local view

local function log_type(prefix)
  prefix = prefix:gsub("%c", " ")
  local level, source = prefix:match("^([^/]+)/(.+)$")
  if not level then source, level = prefix:match("^(.+)_([^_]+)$") end
  level = (level or (prefix:match("^%a+$") and prefix) or "info"):lower()
  source = (source or "editor"):lower()
  if level == "warning" then level = "warn" end
  return level, source
end

local function entry_type(session, entry)
  local prefixes = session.types[entry.client]
  return log_type((prefixes and prefixes[entry.tag]) or entry.tag)
end

local function in_selection(session, entry)
  return not session.client or not entry.client or entry.client == session.client.id
end

local function winbar_text(value)
  return (value:gsub("%c", " "):gsub("%%", "%%%%"))
end

local function render(state, jump)
  if view ~= state or not vim.api.nvim_win_is_valid(state.win) then return end
  local session = state.session
  local status = session.client and ("已连接 · " .. session.client.name) or session.status
  local search = state.query == "" and "搜索" or vim.fn.strcharpart(state.query, 0, 18)
  local filters = ("s %s  l %s  / %s"):format(state.source or "所有来源", state.level or "所有级别", search)
  vim.wo[state.win].winbar = " Eggitor 控制台  " .. winbar_text(filters) .. " %= " .. winbar_text(status) .. " "

  local lines = {}
  local query = state.query:lower()
  for _, entry in ipairs(connection.entries(session)) do
    if in_selection(session, entry) then
      local level, source = entry_type(session, entry)
      local tag = ("[%s/%s]"):format(level, source)
      if (not state.source or source == state.source) and (not state.level or level == state.level)
        and (query == "" or (tag .. " " .. entry.message):lower():find(query, 1, true)) then
        local message = vim.split(entry.message, "\n", { plain = true })
        lines[#lines + 1] = entry.time .. " " .. tag .. " " .. message[1]
        for i = 2, #message do lines[#lines + 1] = "    " .. message[i] end
      end
    end
  end
  if #lines == 0 then
    lines[1] = (state.source or state.level or query ~= "") and "没有匹配的日志" or "等待日志…"
  end

  local position = vim.api.nvim_win_call(state.win, vim.fn.winsaveview)
  local follow = jump or position.lnum == vim.api.nvim_buf_line_count(state.buf)
  vim.bo[state.buf].modifiable = true
  vim.api.nvim_buf_set_lines(state.buf, 0, -1, false, lines)
  vim.bo[state.buf].modifiable = false
  if follow then
    vim.api.nvim_win_set_cursor(state.win, { #lines, 0 })
  else
    position.lnum = math.min(position.lnum, #lines)
    position.topline = math.min(position.topline, #lines)
    vim.api.nvim_win_call(state.win, function() vim.fn.winrestview(position) end)
  end
end

local function schedule_render(state)
  if state.scheduled then return end
  state.scheduled = true
  vim.defer_fn(function()
    state.scheduled = false
    render(state)
  end, 50)
end

local function choose_filter(state, key, title)
  local session = state.session
  local seen = key == "level" and { debug = true, info = true, warn = true, error = true } or { neovim = true }
  local function add(level, source) seen[key == "level" and level or source] = true end
  if session.client then
    for _, prefix in pairs(session.types[session.client.id] or {}) do add(log_type(prefix)) end
  end
  for _, entry in ipairs(connection.entries(session)) do
    if in_selection(session, entry) then add(entry_type(session, entry)) end
  end
  local options = vim.tbl_keys(seen)
  table.sort(options)
  table.insert(options, 1, "")
  vim.ui.select(options, {
    prompt = "日志" .. title,
    format_item = function(item) return item == "" and "所有" .. title or item end,
  }, function(item)
    if view ~= state or item == nil then return end
    state[key] = item ~= "" and item or nil
    render(state, true)
  end)
end

local function install_keys(state)
  local function bind(key, handler, desc)
    vim.keymap.set("n", key, handler, { buffer = state.buf, nowait = true, desc = desc })
  end
  bind("s", function() choose_filter(state, "source", "来源") end, "筛选日志来源")
  bind("l", function() choose_filter(state, "level", "级别") end, "筛选日志级别")
  bind("/", function()
    vim.ui.input({ prompt = "搜索日志 ", default = state.query }, function(input)
      if view ~= state or input == nil then return end
      state.query = vim.trim(input)
      render(state, true)
    end)
  end, "搜索日志")
  bind("R", function()
    state.source, state.level, state.query = nil, nil, ""
    render(state, true)
  end, "重置日志筛选")
  bind("C", function() connection.clear(state.session) end, "清空显示的日志")
  bind("c", function() connection.pick_client(state.session) end, "选择编辑器连接")
  bind("r", function() connection.start(state.session) end, "重试本地连接")
  bind("q", function() vim.api.nvim_win_close(state.win, false) end, "关闭控制台")
end

function M.open(cwd, port)
  if not port or port % 1 ~= 0 or port < 1 or port > 65535 then
    vim.notify("用法  :Eggitor console [1-65535]", vim.log.levels.ERROR)
    return
  end
  if view and vim.api.nvim_win_is_valid(view.win) then
    if port == view.session.port then
      connection.start(view.session, cwd)
      vim.api.nvim_set_current_win(view.win)
      return
    end
    vim.api.nvim_win_close(view.win, false)
  end

  local buf = vim.api.nvim_create_buf(false, true)
  vim.api.nvim_buf_set_name(buf, "Eggitor://console")
  vim.bo[buf].bufhidden = "wipe"
  vim.bo[buf].filetype = "eggitor-console"
  vim.b[buf].eggitor_cwd = cwd
  vim.b[buf].eggitor_port = port
  local height = math.min(12, math.max(1, math.floor(vim.o.lines * 0.38)))
  local win = vim.api.nvim_open_win(buf, true, { split = "below", win = -1, height = height })
  local session = connection.get(port)
  local state = { buf = buf, win = win, session = session, query = "" }
  view = state
  vim.wo[win].number = false
  vim.wo[win].relativenumber = false
  vim.wo[win].signcolumn = "no"
  vim.wo[win].foldcolumn = "0"
  vim.wo[win].statuscolumn = ""
  vim.wo[win].wrap = true
  vim.wo[win].linebreak = true
  vim.wo[win].winfixheight = true
  vim.wo[win].winfixbuf = true
  vim.api.nvim_win_call(win, function()
    local colors = { error = "DiagnosticError", warn = "DiagnosticWarn", info = "DiagnosticInfo", debug = "Comment" }
    for level, group in pairs(colors) do
      vim.fn.matchadd(group, [=[^\d\{4}.\{15} \zs\[]=] .. level .. [=[/[^]]\+\]]=])
    end
  end)

  local unsubscribe = connection.subscribe(session, function(event)
    if event.type == "log" or event.type == "selection" or event.type == "status" then schedule_render(state) end
  end)
  vim.api.nvim_create_autocmd("BufWipeout", {
    buffer = buf, once = true,
    callback = function()
      if view == state then view = nil end
      unsubscribe()
    end,
  })
  install_keys(state)
  render(state, true)
  connection.start(session, cwd)
end

return M
