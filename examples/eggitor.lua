local eggitor = {
  "SeeleVollerei1112/eggitor.nvim",
  build = "npm.cmd ci --ignore-scripts --no-audit --no-fund",
  cmd = "Eggitor",
  init = function(plugin)
    local token
    if vim.env.REX_BLOCK and (vim.g.eggitor_local_listener or vim.fs.root(vim.fn.getcwd(), "eggy.json")) then
      token, vim.env.OSC7577_TOKEN = vim.env.OSC7577_TOKEN, nil
    end

    local function register()
      local root = vim.fs.root(0, "eggy.json") or vim.fs.root(vim.fn.getcwd(), "eggy.json")
      if not root then return end
      root = vim.fs.normalize(vim.uv.fs_realpath(root) or root)
      local ok, state = pcall(function()
        return vim.json.decode(vim.fn.readfile(plugin.dir .. "/launcher-state.json")[1])
      end)
      if not ok or (not vim.g.eggitor_rex_restore and not vim.uv.kill(state.pid, 0)) then return end
      for port, project in pairs(state.projects) do
        if type(project) == "table" and vim.fs.normalize(project.root):lower() == root:lower() then
          local registered = pcall(vim.fn.serverstart, [[\\.\pipe\eggitor-]] .. project.key)
          if registered then
            vim.g.eggitor_local_listener = { root = root, port = tonumber(port), editor_port = tonumber(port), pipe = project.key }
          end
          break
        end
      end
    end

    vim.api.nvim_create_autocmd("VimEnter", {
      once = true,
      callback = function()
        if #vim.api.nvim_list_uis() == 0 then return end
        if not vim.g.eggitor_local_listener then register() end
        local listener = vim.g.eggitor_local_listener
        if listener and listener.pipe and (token or vim.g.eggitor_rex_restore) then
          require("eggitor.resume").setup(listener, token)
        end
      end,
    })
  end,
}

return {
  eggitor,
  {
    "nvim-neo-tree/neo-tree.nvim",
    optional = true,
    dependencies = { eggitor },
    opts = function(_, opts)
      local defaults = require("neo-tree.defaults")
      local protected = opts.open_files_do_not_replace_types or vim.deepcopy(defaults.open_files_do_not_replace_types)
      if not vim.tbl_contains(protected, "eggitor-console") then table.insert(protected, "eggitor-console") end
      opts.open_files_do_not_replace_types = protected
      opts.sources = opts.sources or vim.deepcopy(defaults.sources)
      if not vim.tbl_contains(opts.sources, "eggitor.sidebar") then table.insert(opts.sources, "eggitor.sidebar") end

      opts.source_selector = opts.source_selector or {}
      local selector = opts.source_selector
      selector.winbar = true
      selector.tabs_layout = selector.tabs_layout or "start"
      selector.sources = selector.sources or vim.deepcopy(defaults.source_selector.sources)
      if not vim.iter(selector.sources):any(function(source) return source.source == "eggitor" end) then
        table.insert(selector.sources, { source = "eggitor", display_name = "Eggitor" })
      end
    end,
  },
}
