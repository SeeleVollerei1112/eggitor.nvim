vim.api.nvim_create_user_command("Eggitor", function(opts)
  require("eggitor").run(opts)
end, {
  nargs = "*",
  bang = true,
  complete = function(...)
    return require("eggitor").complete(...)
  end,
  desc = "蛋仔编辑器",
})
