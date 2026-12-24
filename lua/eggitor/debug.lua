local M = {}
local bridge_dir = vim.fs.normalize(vim.fs.dirname(debug.getinfo(1, "S").source:sub(2)) .. "/../..")

function M.attach(workspace, argument)
  local port = argument == "" and 1635 or tonumber(argument)
  if not port or port % 1 ~= 0 or port < 1 or port > 65535 then
    vim.notify("用法  :Eggitor debug [1-65535]", vim.log.levels.ERROR)
    return
  end
  local node = vim.fn.exepath("node")
  if node == "" or vim.fn.filereadable(vim.fs.joinpath(bridge_dir, "vendor", "eggitor", "lua_debug_session.js")) ~= 1 then
    vim.notify("Lua 调试需要 Node.js 和 内置的 lua_debug_session.js", vim.log.levels.ERROR)
    return
  end
  local modules_dir = vim.fs.joinpath(bridge_dir, "node_modules")
  if not vim.uv.fs_stat(vim.fs.joinpath(modules_dir, "@vscode/debugadapter/package.json")) then
    vim.notify("请在 eggitor.nvim 目录安装 package.json 中的调试依赖", vim.log.levels.ERROR)
    return
  end
  local ok, dap = pcall(require, "dap")
  if not ok then
    vim.notify("Lua 调试需要 nvim-dap", vim.log.levels.ERROR)
    return
  end

  local update = require("eggitor.update")
  update.run("auto")
  dap.adapters["eggy-lua"] = {
    type = "executable",
    command = node,
    args = { vim.fs.joinpath(bridge_dir, "adapter.cjs"), update.dir },
    options = { cwd = bridge_dir, detached = false },
  }
  dap.run({
    type = "eggy-lua",
    request = "attach",
    name = "Eggitor Lua",
    host = "127.0.0.1",
    port = port,
    cwd = workspace,
    autoPathMode = true,
  })
end

return M
