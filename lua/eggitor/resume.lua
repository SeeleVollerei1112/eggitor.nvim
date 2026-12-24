local M = {}
local dir = "eggitor-sessions"

function M.setup(listener, token)
  local key = listener.pipe
  if not key or #key ~= 24 or not key:match("^%x+$") then return end
  local sessions = require("resession")
  if vim.g.eggitor_rex_restore then
    vim.g.eggitor_rex_restore = nil
    sessions.load(key, { dir = dir, attach = false, silence_errors = true })
    require("eggitor.sidebar").open(listener.root, listener.port)
  end
  if not token then return end

  local script = vim.fs.normalize(vim.fs.dirname(debug.getinfo(1, "S").source:sub(2)) .. "/../../resume.vim")
  local argv = vim.tbl_map(vim.base64.encode, { "nvim.exe", "-S", script })
  local body = ("pid=%d:time=%d:argv=%s:cwd=%s"):format(
    vim.uv.os_getppid(), os.time(), table.concat(argv, ","), vim.base64.encode(listener.root)
  )
  local report = "\27]7577;" .. body .. ":mac=" .. vim.fn.sha256(body .. ":" .. token) .. "\27\\"
  if vim.api.nvim_ui_send then
    vim.api.nvim_ui_send(report)
  else
    io.stderr:write(report)
    io.stderr:flush()
  end

  local pending = false
  local function save()
    if pending then return end
    pending = true
    vim.defer_fn(function()
      pending = false
      -- resession.save would detach a session the user explicitly selected.
      for _, tab in ipairs(vim.api.nvim_list_tabpages()) do
        if vim.api.nvim_win_call(vim.api.nvim_tabpage_get_win(tab), sessions.get_current) then return end
      end
      for _, win in ipairs(vim.api.nvim_list_wins()) do
        if vim.wo[win].diff then return end
      end
      sessions.save(key, { dir = dir, notify = false, attach = false })
    end, 400)
  end
  vim.api.nvim_create_autocmd({ "BufWinEnter", "WinClosed", "TabEnter", "CursorHold", "BufWritePost" }, {
    group = vim.api.nvim_create_augroup("EggitorResume", { clear = true }),
    callback = save,
  })
  save()
end

return M
