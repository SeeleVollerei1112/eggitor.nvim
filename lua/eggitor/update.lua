local M = { dir = vim.fn.stdpath("data") .. "/eggitor" }
local plugin = vim.fs.normalize(vim.fs.dirname(debug.getinfo(1, "S").source:sub(2)) .. "/../..")
local checked, busy = false, false

function M.run(action)
  local auto = action == "auto"
  if auto and (checked or vim.g.eggitor_auto_check == false or #vim.api.nvim_list_uis() == 0) then return end
  local vsix = vim.g.eggitor_vsix or "D:/FeverApps/party_pc/Documents/res/luac/eggitor.vsix"
  checked = true
  if auto and vim.fn.filereadable(vsix) == 0 then return end
  local function notify(message, level) vim.notify(message, level, { title = "Eggitor" }) end
  if busy then return notify("正在切换 Eggitor 版本", vim.log.levels.WARN) end
  local node = vim.fn.exepath("node")
  if node == "" then
    if not auto then notify("需要 Node.js 22+", vim.log.levels.ERROR) end
    return
  end
  if auto and vim.g.eggitor_auto_update == true then action = "auto-update" end
  local switching = action == "update" or action == "rollback" or action == "auto-update"
  busy = switching
  local ok, err = pcall(vim.system, { node, plugin .. "/update.cjs", action, M.dir, vsix },
    { cwd = plugin, text = true, timeout = 32000 }, vim.schedule_wrap(function(result)
      if switching then busy = false end
      if action == "auto" and (busy or result.code ~= 0) then return end
      if result.code ~= 0 then
        local message = vim.trim(result.stderr or "")
        notify(message ~= "" and message or "版本操作失败", vim.log.levels.ERROR)
      elseif vim.trim(result.stdout or "") ~= "" then
        notify(vim.trim(result.stdout))
      end
    end))
  if not ok then
    busy = false
    if action ~= "auto" then notify(tostring(err), vim.log.levels.ERROR) end
  end
end

return M
