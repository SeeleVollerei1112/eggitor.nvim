local M = { name = "eggitor", display_name = "Eggitor" }

local connection = require("eggitor.connection")
local renderer
local common
local view

local function text(value)
  if type(value) ~= "string" and type(value) ~= "number" then return "" end
  return (tostring(value):gsub("%c", " "))
end

local function notify(message, level)
  vim.notify(text(message), level, { title = "Eggitor" })
end

local function children(item)
  if vim.islist(item.items) and #item.items > 0 then return item.items end
  if vim.islist(item.children) then return item.children end
  return {}
end

local function checked(current, key, item)
  if current.checks[key] ~= nil then return current.checks[key] end
  return item.checked
end

local function items(current, entries, parent, section)
  local nodes, occurrences = {}, {}
  for _, item in ipairs(entries) do
    if type(item) ~= "table" then item = { name = text(item) } end
    local id, name = text(item.id), text(item.name or item.label)
    local label = name ~= "" and name or (id ~= "" and id or "未命名")
    local identity = id ~= "" and "id:" .. id or "name:" .. label
    occurrences[identity] = (occurrences[identity] or 0) + 1
    local key = parent .. ("%d:%s:%d/"):format(#identity, identity, occurrences[identity])
    local list = children(item)
    nodes[#nodes + 1] = {
      id = key,
      name = label,
      type = #list > 0 and "directory" or "file",
      loaded = true,
      children = #list > 0 and items(current, list, key, section) or nil,
      extra = { item = item, section = section, checked = checked(current, key, item), desc = text(item.desc) },
    }
  end
  return nodes
end

local function group(current, section, title)
  local key = section .. "/"
  local nodes = items(current, current[section], key, section)
  if #nodes == 0 then
    nodes[1] = { id = key .. "empty", name = current.loading and "正在读取…" or "暂无数据", type = "message" }
  end
  return { id = key, name = title, type = "directory", loaded = true, children = nodes }
end

local function is_export(node)
  local row = node.extra
  return row and row.section == "tools" and (node.name == "导出数据" or row.item.id == "export_data")
end

local function export_open(state)
  local tree = state.tree
  local root, panel = tree:get_node("eggitor/"), tree:get_node("tools/")
  if not (root and root:is_expanded() and panel and panel:is_expanded()) then return false end
  return vim.iter(tree:get_nodes(panel.id)):any(function(node)
    return node:is_expanded() and is_export(node)
  end)
end

local function update_check_mapping(state)
  if not state.tree then return end
  local opts = { buffer = state.bufnr }
  -- A newly defined Space takes precedence over a partial <Leader>e match.
  vim.keymap.del("n", "<space>", opts)
  opts.nowait = export_open(state)
  opts.desc = "切换勾选"
  vim.keymap.set("n", "<space>", function() M.commands.check(state) end, opts)
end

local function draw(state, current, callback)
  if state.eggitor_view ~= current or state.force_open_folders or not state.tree then
    state.force_open_folders = true
    state.default_expanded_nodes = { "eggitor/", "map/", "tools/" }
  end
  state.eggitor_view = current
  state.path = current.cwd
  state.dirty = false
  current.trees[state] = true

  local session = current.session
  local status = session.status
  if session.client then
    status = (current.loading and "正在刷新 · " or "已连接 · ") .. text(session.client.name)
    if #session.clients > 1 then status = status .. "  [c 切换]" end
  end
  local timestamp = current.synced and " · " .. current.synced or ""
  local nodes = { group(current, "map", "地图数据" .. timestamp), group(current, "tools", "功能面板") }
  if not session.client and session.waiting then
    table.insert(nodes, 1, { id = "eggitor/connect", name = "在蛋仔开发助手里点击连接", type = "message" })
  end
  renderer.show_nodes({ {
    id = "eggitor/",
    name = status,
    type = "directory",
    loaded = true,
    children = nodes,
  } }, state, nil, callback)
  state.default_expanded_nodes = nil
  if state.bufnr and vim.api.nvim_buf_is_valid(state.bufnr) then
    update_check_mapping(state)
    vim.b[state.bufnr].eggitor_cwd = current.cwd
    vim.b[state.bufnr].eggitor_port = session.port
  end
end

local function redraw(current)
  for state in pairs(current.trees) do
    if renderer.window_exists(state) then draw(state, current) end
  end
end

local function refresh(current)
  if current.loading then
    current.refresh_again = true
    return
  end
  if not connection.send(current.session, "refresh") then return end
  current.loading = true
  redraw(current)
end

local function receive(current, event)
  if view ~= current then return end
  local client = current.session.client
  if event.type == "selection" then
    current.map, current.tools, current.checks = {}, {}, {}
    current.loading, current.refresh_again, current.synced = false, false, nil
    for state in pairs(current.trees) do state.force_open_folders = true end
    redraw(current)
    if client then refresh(current) end
  elseif event.type == "status" then
    redraw(current)
  elseif client and event.client == client.id then
    if event.type == "tree" and (event.section == "map" or event.section == "tools") then
      current[event.section] = event.items
      if event.section == "map" then current.synced = os.date("%H:%M:%S") end
      redraw(current)
    elseif event.type == "refreshed" then
      current.loading = false
      if current.refresh_again then
        current.refresh_again = false
        refresh(current)
      else
        redraw(current)
      end
    elseif event.type == "result" then
      notify(event.message ~= "" and event.message or "操作请求已完成")
    end
  end
end

local function release(keep)
  local previous = view
  if not previous then return end
  view = nil
  previous.unsubscribe()
  for state in pairs(previous.trees) do
    state.dirty = true
    state.eggitor_view = nil
    if not keep then renderer.close(state, false) end
  end
end

local function connect(cwd, port)
  cwd = vim.fs.normalize(cwd)
  if view and view.session.port == port then
    view.cwd = cwd
    connection.start(view.session, cwd)
    return view
  end
  release(true)
  local session = connection.get(port)
  local current = { cwd = cwd, session = session, map = {}, tools = {}, checks = {},
    trees = setmetatable({}, { __mode = "k" }) }
  view = current
  current.unsubscribe = connection.subscribe(session, function(event) receive(current, event) end)
  connection.start(session, cwd)
  if session.client then refresh(current) end
  return current
end

local function active(state)
  if view and state.eggitor_view == view then return view end
end

local function toggle_check(state, node)
  local current = active(state)
  if not current or not node.extra or type(node.extra.checked) ~= "boolean" then return end
  current.checks[node.id] = not node.extra.checked
  redraw(current)
end

local function tool_id(row)
  local item = row and row.item
  if not item or row.section ~= "tools" or type(item.id) ~= "string" or item.id == ""
    or type(item.checked) == "boolean" then return end
  return item.id
end

local function tool(state)
  local current = active(state)
  local node = state.tree:get_node()
  local id = node and tool_id(node.extra)
  if not current or not id then return end
  local params = {}
  for _, child in ipairs(state.tree:get_nodes(node.id)) do
    local extra = child.extra
    if extra.checked and type(extra.item.id) == "string" then params[#params + 1] = extra.item.id end
  end
  connection.send(current.session, "tool", { cmd = id, params = params })
end

local function details(node)
  local item = node.extra.item
  local lines = { node.name }
  for _, field in ipairs({ "id", "type", "desc", "extra" }) do
    local value = text(item[field])
    if value ~= "" and not (field == "id" and item.show_id == false) then
      lines[#lines + 1] = field .. "  " .. value
    end
  end
  vim.lsp.util.open_floating_preview(lines, "text", { border = "rounded", max_width = 60 })
end

local function copy(value)
  if value == "" then return end
  vim.fn.setreg('"', value)
  if vim.fn.has("clipboard") == 1 then vim.fn.setreg("+", value) end
  notify("已复制 " .. value)
end

M.commands = {
  focus_files = function(state)
    if export_open(state) then return end
    require("neo-tree.command").execute({ source = "filesystem", position = state.current_position, action = "focus" })
  end,
  open = function(state)
    if not active(state) then return end
    local node = state.tree:get_node()
    if not node then return end
    if node:has_children() then
      common.toggle_node(state, nil, node)
      update_check_mapping(state)
    elseif node.extra and node.extra.item then
      if type(node.extra.checked) == "boolean" then toggle_check(state, node)
      elseif node.extra.section == "map" then details(node) end
    end
  end,
  expand = function(state)
    local node = state.tree:get_node()
    if node and node:has_children() and node:expand() then
      renderer.redraw(state)
      update_check_mapping(state)
    end
  end,
  collapse = function(state)
    local node = state.tree:get_node()
    if not node then return end
    if node:collapse() then
      renderer.redraw(state)
      update_check_mapping(state)
    elseif node:get_parent_id() then renderer.focus_node(state, node:get_parent_id()) end
  end,
  check = function(state)
    local node = state.tree:get_node()
    if node then toggle_check(state, node) end
  end,
  tool = tool,
  focus_in_editor = function(state)
    local current = active(state)
    local node = state.tree:get_node()
    local row = node and node.extra
    if current and row and row.section == "map" and text(row.item.id) ~= "" and text(row.item.group) ~= "" then
      connection.send(current.session, "focus", { id = row.item.id, group = row.item.group })
    end
  end,
  copy_name = function(state)
    local node = state.tree:get_node()
    if node and node.extra and node.extra.item then copy(node.name) end
  end,
  copy_id = function(state)
    local node = state.tree:get_node()
    local item = node and node.extra and node.extra.item
    if item and item.show_id ~= false then copy(text(item.id)) end
  end,
  refresh = function(state)
    local current = active(state)
    if not current then return end
    if current.session.job then refresh(current) else connection.start(current.session) end
  end,
  select_client = function(state)
    local current = active(state)
    if current then connection.pick_client(current.session) end
  end,
  disconnect = function(state)
    if active(state) then release() end
  end,
}

M.components = {
  indent = function(...) return require("neo-tree.sources.common.components").indent(...) end,
  label = function(_, node)
    local row = node.extra or {}
    local desc = row.section == "map" and row.desc
    local marker = type(row.checked) == "boolean" and (row.checked and "[x] " or "[ ] ") or ""
    local group = node.type == "message" and "NeoTreeMessage"
      or (node.level == 0 and "NeoTreeRootName")
      or (node:has_children() and "NeoTreeDirectoryName" or "NeoTreeFileName")
    return {
      { text = marker .. node.name, highlight = group },
      { text = desc and desc ~= "" and "  " .. desc or "", highlight = "Comment" },
    }
  end,
}

local node_renderer = { { "indent", with_expanders = true }, { "label" } }
M.default_config = {
  renderers = {
    directory = node_renderer,
    file = node_renderer,
    message = { { "indent", with_expanders = false }, { "label" } },
  },
}

function M.setup(config)
  renderer = require("neo-tree.ui.renderer")
  common = require("neo-tree.sources.common.commands")
  for _, name in ipairs({ "close_window", "prev_source", "next_source", "show_help" }) do
    config.commands[name] = common[name]
  end
  -- Map data nodes are not filesystem paths.
  config.window.mappings = {
    ["<cr>"] = { "open", desc = "展开或查看节点" },
    ["<2-LeftMouse>"] = "open",
    l = "expand", h = "collapse",
    ["<space>"] = { "check", nowait = false, desc = "切换勾选" },
    ["<leader>e"] = { "focus_files", desc = "跳转到 File 标签" },
    x = { "tool", desc = "执行功能面板操作" },
    f = { "focus_in_editor", desc = "在蛋仔编辑器中定位" },
    yn = { "copy_name", desc = "复制节点名称" },
    yi = { "copy_id", desc = "复制节点 ID" },
    r = { "refresh", desc = "刷新地图数据" },
    c = { "select_client", desc = "选择编辑器连接" },
    q = { "close_window", desc = "收起窗口并保留连接" },
    Q = { "disconnect", desc = "关闭 Eggitor 侧栏会话" },
    ["<"] = "prev_source", [">"] = "next_source", ["?"] = "show_help",
  }
end

local function valid_port(port)
  return port and port % 1 == 0 and port >= 1 and port <= 65535
end

function M.current_port(cwd)
  if view and view.cwd == vim.fs.normalize(cwd) then return view.session.port end
end

function M.navigate(state, path, _, callback)
  if not path and view then
    draw(state, view, callback)
    return
  end
  local explorer = require("neo-tree.sources.manager").get_state_for_window()
  local cwd = path or (explorer and explorer.path) or vim.fn.getcwd()
  local root = vim.fs.root(cwd, "eggy.json")
  cwd = root or cwd
  local port, err = M.current_port(cwd)
  if not port then port, err = require("eggitor").panel_port(root) end
  port = tonumber(port)
  if not valid_port(port) then
    notify(err or "eggy.json 的 serverPort 无效", vim.log.levels.ERROR)
    return
  end
  draw(state, connect(cwd, port), callback)
end

local function restore_editor(win)
  if not vim.api.nvim_win_is_valid(win) then return end
  local buf = vim.api.nvim_win_get_buf(win)
  if vim.b[buf].neo_tree_position ~= "current" or vim.b[buf].neo_tree_source ~= "filesystem" then return end
  vim.api.nvim_win_call(win, function()
    local state = require("neo-tree.sources.manager").get_state_for_window()
    renderer.close(state, false)
  end)
end

function M.open(cwd, port)
  if not valid_port(port) then
    notify("用法  :Eggitor sidebar [1-65535]", vim.log.levels.ERROR)
    return
  end
  local ok, neo_tree = pcall(require, "neo-tree")
  if not ok or not vim.tbl_contains(neo_tree.ensure_config().sources, M.name) then
    notify("请在 Neo-tree 中注册 Eggitor 来源 eggitor.sidebar", vim.log.levels.ERROR)
    return
  end
  connect(cwd, port)
  local win = vim.api.nvim_get_current_win()
  if vim.bo.filetype == "directory" then
    -- Neo-tree replaces the startup directory asynchronously, then wipes its buffer.
    vim.api.nvim_create_autocmd("BufWipeout", {
      buffer = 0, once = true,
      callback = vim.schedule_wrap(function() restore_editor(win) end),
    })
  else
    restore_editor(win)
  end
  local position = vim.b.neo_tree_position
  if not position then
    for _, win in ipairs(vim.api.nvim_tabpage_list_wins(0)) do
      local candidate = vim.b[vim.api.nvim_win_get_buf(win)].neo_tree_position
      if candidate and candidate ~= "current" then
        position = candidate
        break
      end
    end
  end
  require("neo-tree.command").execute({ source = M.name, position = position, action = "focus", dir = cwd })
end

return M
