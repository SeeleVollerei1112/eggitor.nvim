local function check()
  vim.opt.rtp:prepend(vim.fn.getcwd())
  vim.cmd.runtime("plugin/eggitor.lua")
  vim.g.eggitor_vsix = assert(vim.env.TEST_EGGITOR_VSIX)
  require("eggitor.update").dir = assert(vim.env.TEST_EGGITOR_DATA)
  local message, level
  vim.notify = function(m, l) message, level = m, l end
  local function command(action, expected)
    message = nil
    vim.cmd("Eggitor " .. action)
    assert(vim.wait(12000, function() return message ~= nil end), action)
    assert(level ~= vim.log.levels.ERROR and message:find(expected, 1, true), message)
  end
  command("check", "9.0.0")
  command("update", "已更新")
  command("version", "已选 9.0.0")
  command("rollback", "已回滚")
  command("version", "已选 " .. assert(vim.env.TEST_EGGITOR_VERSION))
end

local ok, err = pcall(check)
if not ok then
  print(err)
  vim.cmd.cquit()
end
