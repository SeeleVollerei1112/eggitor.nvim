local M = {}
local api = vim.api

local function write(buf, lines)
  vim.bo[buf].modifiable, vim.bo[buf].readonly = true, false
  api.nvim_buf_set_lines(buf, 0, -1, false, lines)
  vim.bo[buf].modified, vim.bo[buf].readonly, vim.bo[buf].modifiable = false, true, false
end

local function lines(text)
  return vim.split(text:gsub("\r\n", "\n"):gsub("\n$", ""), "\n", { plain = true })
end

function M.open(files, closed)
  vim.cmd.tabnew()
  local tab = api.nvim_get_current_tabpage()
  local list = api.nvim_get_current_win()
  local index = 1

  local function build()
    local menu = api.nvim_get_current_buf()
    vim.bo[menu].buftype = "nofile"
    local left, right = api.nvim_create_buf(false, true), api.nvim_create_buf(false, true)
    local map = api.nvim_open_win(left, false, { split = "right", win = list })
    local saved = api.nvim_open_win(right, false, { split = "right", win = map })
    api.nvim_win_set_width(list, math.min(36, math.floor(vim.o.columns / 4)))
    vim.wo[list].winfixwidth = true
    vim.wo[list].number, vim.wo[list].relativenumber, vim.wo[list].cursorline = false, false, true
    vim.wo[list].wrap = false
    vim.cmd("wincmd =")
    for _, win in ipairs({ map, saved }) do
      api.nvim_win_call(win, function()
        vim.cmd.diffthis()
        vim.wo.wrap = false
        vim.bo.syntax = "lua"
      end)
    end

    local function select_file(n)
      index = (n - 1) % #files + 1
      local file = files[index]
      local path = file.path:gsub("%%", "%%%%")
      vim.wo[list].winbar = (" Eggitor Diff  %d/%d"):format(index, #files)
      vim.wo[map].winbar = " 地图版本 · %<" .. path
      vim.wo[saved].winbar = (file.localExists and " 本地已保存 · %<" or " 本地不存在 · %<") .. path
      write(left, lines(file.mapContent))
      write(right, lines(file.localContent))
      api.nvim_win_set_cursor(list, { index, 0 })
      for _, win in ipairs({ map, saved }) do api.nvim_win_set_cursor(win, { 1, 0 }) end
      api.nvim_set_current_win(map)
      vim.cmd.diffupdate()
      vim.cmd("silent! normal! gg0")
    end

    for _, buf in ipairs({ menu, left, right }) do
      local bo = vim.bo[buf]
      bo.buflisted, bo.swapfile, bo.modeline, bo.bufhidden = false, false, false, "wipe"
      local opts = { buffer = buf, nowait = true, silent = true }
      vim.keymap.set("n", "]f", function() select_file(index + 1) end, opts)
      vim.keymap.set("n", "[f", function() select_file(index - 1) end, opts)
      vim.keymap.set("n", "q", function()
        if #api.nvim_list_tabpages() == 1 then vim.cmd.tabnew() end
        vim.cmd.tabclose(api.nvim_tabpage_get_number(tab))
      end, opts)
    end
    write(menu, vim.tbl_map(function(file) return file.path end, files))
    vim.keymap.set("n", "<CR>", function() select_file(api.nvim_win_get_cursor(list)[1]) end, { buffer = menu })
    select_file(1)
    api.nvim_create_autocmd("BufWipeout", { buffer = menu, once = true, callback = closed })
  end
  local ok, err = pcall(build)
  if not ok then
    if api.nvim_tabpage_is_valid(tab) then pcall(vim.cmd.tabclose, api.nvim_tabpage_get_number(tab)) end
    error(err)
  end
end

return M
