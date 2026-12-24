# Eggitor.nvim

在 Neovim 中启动蛋仔 PC 编辑器、操作 Lua 工程以及附加 Lua 调试器。

## lazy.nvim 安装

在 Windows 上安装 Neovim 0.10+、Git 和 Node.js 22+（含 npm）。使用 AstroNvim 时，将 [完整配置](examples/eggitor.lua) 保存到 Neovim 配置目录的 `lua/plugins/eggitor.lua`，重启并运行 `:Lazy install eggitor.nvim`。安装和更新时，lazy.nvim 会按锁文件安装 Node.js 依赖。同步配置时保留该文件和 `lazy-lock.json`。

完整配置会把 Eggitor 加到现有的 Neo-tree 来源列表，并在 Rex 中注册地图窗口。使用侧栏需启用 `nvim-neo-tree/neo-tree.nvim`，Rex 会话恢复需要 `stevearc/resession.nvim`，Lua 调试需要 `mfussenegger/nvim-dap`。如果只用控制台和命令，可以使用以下最小配置。

```lua
return {
  "SeeleVollerei1112/eggitor.nvim",
  cmd = "Eggitor",
  build = "npm.cmd ci --ignore-scripts --no-audit --no-fund",
}
```

地图启动、试玩和手动同步命令使用 `~/.eggitor/cli/editor-cli.exe`，可用 `vim.g.eggitor_cli` 指定其他路径。开发助手的自动启动项和 Rex 信任规则需要在每台电脑上按实际路径设置。

## 使用

从包含 `eggy.json` 的 Lua 工程目录启动 Neovim，也可以先打开工程内的 Lua 文件。插件会读取工程绑定的 `projectID`，连接该地图对应的编辑器实例。

| 命令 | 作用 |
| --- | --- |
| `:Eggitor start [地图]` | 启动编辑器。默认打开工程绑定的地图，工程外默认打开选图界面。参数也接受地图 ID、地图 Key 或本地地图目录。 |
| `:Eggitor sidebar [端口]` | 切换到 Neo-tree 的 Eggitor 标签，查看地图数据和功能面板。默认读取 `eggy.json` 的 `serverPort`，未配置时使用 9000。 |
| `:Eggitor console [端口]` | 打开底部实时日志控制台，同一端口的侧栏和控制台共用连接。 |
| `:Eggitor status [实例]` | 查看编辑器、地图和试玩状态。 |
| `:Eggitor instances` | 列出运行中的实例。可用其中的 HTTP 端口指定实例。 |
| `:Eggitor init [实例]` | 在 Neovim 当前目录为编辑器中已打开的地图生成 Lua 工程。请先切换到要绑定的目录。 |
| `:Eggitor diff` | 查看工作区与地图脚本的差异。 |
| `:Eggitor validate` | 检查工作区 Lua 的结构、编码和目录布局。 |
| `:Eggitor push` | 将已保存的工作区脚本写入地图。建议先看 `diff`。 |
| `:Eggitor pull` | 从地图拉取缺失的文件。保存编辑内容后，可用 `:Eggitor! pull` 允许覆盖有差异的本地文件。 |
| `:Eggitor play [实例]` / `:Eggitor stop [实例]` | 开始或结束试玩。 |
| `:Eggitor logs [行数] [实例]` | 查看最近日志，默认 100 行。 |
| `:Eggitor debug [端口]` | 使用 `nvim-dap` 附加已启动的 Eggy Lua 调试器，默认连接 `127.0.0.1:1635`。 |

从 Lua 工程打开侧栏或控制台后，蛋仔开发助手连接时会收到工作区和 Lua 根目录，触发编辑器自己的全量同步。连接期间，文件写入磁盘后自动同步新增、修改和删除。监听使用 `eggy.json` 的 `fileTypes`（默认 `.lua`）和 `excludePatterns`，自动同步需要 Node.js 22+。

`:Eggitor console` 会显示同步回执、失败原因和编辑器发来的「已全量同步Lua」。也可以用 `diff`、`push` 和 `pull` 手动核对及同步。需要手动推送时，先用 `:wall` 保存缓冲区。`push` 保留仅存在于地图中的文件。

Lua 运行时需要先调用 `EggyDebugger.start()` 开启调试监听。然后可以用 `:DapToggleBreakpoint` 设置断点，并使用 `:Eggitor debug` 附加。断点、单步和变量查看由插件内置的调试适配器处理。

## 查看 Lua 源码差异

在开发助手的冲突警告中点击「查看差异」，对应工程会用 Neovim 原生 Diff 打开新标签页。文件列表在左，地图源码居中，右侧为本地已保存的版本。两个版本都是开发助手发送的只读快照，未保存的缓冲区不参与比较。查看和关闭不会选择覆盖方向，请回到开发助手决定使用哪个版本。

- 在文件列表按 `Enter` 查看选中文件。`]f` / `[f` 切换下一个或上一个文件。
- 在源码窗口按 `]c` / `[c` 跳到下一个或上一个差异。按 `q` 关闭整个差异页。
- `:Eggitor diff` 仍然调用 editor-cli，在输出窗口显示手动比较结果。

## 地图侧栏

点击 Neo-tree 顶部的 **Eggitor** 标签，或运行 `:Eggitor sidebar`。Neo-tree 的 `<` 和 `>` 键也可以切换来源。切换标签时保留连接和展开状态。首次使用，在蛋仔编辑器的开发助手里连接到标签内显示的 `127.0.0.1` 和端口。若同一端口已被 VS Code 的 Eggitor 监听，可以关闭对应工作区，或用另一个端口分别配置两端。

- `Enter` 展开或折叠节点、查看地图数据详情。`l` 展开，`h` 折叠或回到上级。
- 功能面板按 `x` 执行运行游戏、导出 API 或导出数据。
- 在 Eggitor 标签按 `<Leader>e` 切到 File。「导出数据」的选项可见时，暂停此快捷键。
- `r` 刷新地图数据，`yi` 复制 ID，`yn` 复制名称，`f` 在编辑器中定位支持定位的节点。多个地图端连接时用 `c` 切换。
- 展开「导出数据」后用 `Space` 立即切换勾选，再回到「导出数据」行按 `x` 提交所选项目。功能面板的项目和初始勾选由编辑器提供。
- `q` 收起 Neo-tree，保留连接和展开状态。再次选择 Eggitor 标签或运行 `:Eggitor sidebar` 恢复。
- `Q` 结束 Eggitor 的侧栏会话。若控制台也在使用同一端口，连接保留到控制台关闭。

## 实时控制台

运行 `:Eggitor console` 打开底部专用窗口。Neo-tree 打开文件时会跳过控制台。侧栏已连上地图时，控制台沿用该连接。直接打开控制台时，在蛋仔开发助手里连到顶栏显示的地址即可。每个连接保留最近 2000 条日志，关闭任一面板后，仍打开的面板会继续接收消息。

| 按键 | 操作 |
| --- | --- |
| `s` / `l` | 按来源或级别筛选 |
| `/` / `R` | 按关键词筛选或重置筛选 |
| `G` | 跳到末尾并继续跟随新日志 |
| `c` | 有多个编辑器连接时切换当前地图端 |
| `C` | 清空当前会话的内存日志 |
| `r` / `q` | 重试连接或关闭控制台 |

## 从开发助手打开 Rex

Windows 上可以用本地启动器从开发助手的「连接」打开 Rex 中的 Lua 工程。安装支持 `rex://tab` 链接的 Rex，从插件目录启动监听。

```powershell
node .\launcher.cjs --projects 'C:\path\to\项目目录' 'nvim.exe' 'D:\FeverApps\party_pc\Documents\vscode_projs.json'
```

启动器每 1.5 秒检查项目目录下的一级子目录，以及可选的开发助手工程列表。每个工程的端口取自其 `eggy.json` 的 `serverPort`。启动器只监听本机 `127.0.0.1` 和 `::1`，通过 Windows 命名管道转发给对应工程。端口忙时会重试。多个目录声明同一端口时暂停接受该端口的新连接，请检查工程副本。

点击开发助手的「连接」，启动器会在 Rex 的 `Eggitor` 会话中按地图名称创建标签。每个标签运行独立的 Neovim。启动器用 `projectID` 和工程真实路径识别窗口，端口改变后重连仍使用原窗口。同名地图可以分开工作，移动工程目录后会打开新标签。手动打开工程时，配套的 AstroNvim 配置读取 `launcher-state.json` 注册现有窗口。切到 File 或收起侧栏后也可重连。

如有其他软件占用工程端口，请关闭对应的监听。原有的单工程命令 `node .\launcher.cjs 'C:\path\to\lua-project' 35965` 仍可单独使用。

开发助手的「启动助手」和「连接」是两个步骤。游戏可能先直接启动 Code.exe，再连接工程端口。握手中的 `vscode_dir` 无法阻止已发生的启动。插件本身无需安装 VS Code。

## Rex 会话恢复

配套的 AstroNvim 配置为多工程启动器管理的地图启用 [OSC 7577](https://www.superlogical.com/rex/docs/build/program-resume)。每个地图在 `stdpath("data")/eggitor-sessions` 中使用一份独立的 resession 快照。Rex 服务重启时会按原工作目录运行 `nvim.exe -S <插件目录>/resume.vim`，重新注册地图、恢复文件和分屏，再打开 Eggitor 侧栏。正常退出 Neovim 后 Rex 会撤销该程序记录。未保存的编辑内容不会写入快照，查看差异或使用已绑定的其他 resession 会话时暂停更新。

在 Rex 的 `init.lua` 中添加以下规则，将路径改为实际插件目录的绝对路径，使用正斜杠。运行 `rex config check` 和 `rex config reload`。只信任这个固定的脚本，不要把工程目录加入信任范围。

```lua
rex.set("resume.trust.eggitor", {
  command = { "nvim.exe", "-S", "C:/Users/用户名/AppData/Local/nvim-data/lazy/eggitor.nvim/resume.vim" },
})
```

## 更新和回滚

用 `:Lazy update eggitor.nvim` 更新 Neovim 插件本身。蛋仔编辑器附带的通信和调试模块单独管理，无需安装 VS Code。

| 命令 | 作用 |
| --- | --- |
| `:Eggitor version` | 查看已选版本、内置版本、上一版和本地 VSIX 版本。 |
| `:Eggitor check` | 比较版本和两个模块的内容摘要，不运行安装包里的代码。 |
| `:Eggitor update` | 从本地 VSIX 读取两个原始模块，在子进程中测试 WebSocket 和 DAP，成功后一起切换。 |
| `:Eggitor rollback` | 离线测试并恢复上一次成功切换前的版本，仅保留一步回滚。 |

每次启动 Neovim 后，首次打开侧栏、控制台或调试器会自动检查一次，只在发现更新时提示。默认从 `D:/FeverApps/party_pc/Documents/res/luac/eggitor.vsix` 读取。安装位置不同时，在配置中设置以下变量。

```lua
vim.g.eggitor_vsix = "E:/FeverApps/party_pc/Documents/res/luac/eggitor.vsix"
-- vim.g.eggitor_auto_check = false
-- vim.g.eggitor_auto_update = true
```

可选的 `vim.g.eggitor_auto_update = true` 会在自动检查时测试并安装更高版本。请先确认 VSIX 路径可信。同版本内容变化只提醒。回滚后自动检查会跳过刚撤回的包，仍可用 `:Eggitor update` 手动重装。关闭自动检查也会关闭自动安装。

只使用可信的蛋仔编辑器安装包。更新会执行其中的 JavaScript。包名、版本和内容摘要检查无法证明发布者身份。检查和更新需要 Windows 自带的 `tar.exe` 和 Node.js 22+。支持三段数字版本，同版本内容变化也会提示，较旧的安装包不会自动降级。

模块保存在 `stdpath("data")/eggitor/runtime.json`，同一 Neovim 配置下的地图共用。测试失败时保留原版本。切换只影响新启动的连接和调试进程，已有会话不会断开。保存工作并重启 Neovim 即可统一使用所选版本。

## 内置模块

`vendor/eggitor/` 内置 Eggitor 0.3.13 的 WebSocket 模块、Lua 调试会话和 MIT 许可证。通信层使用本地事件适配，调试器对歧义路径沿用独立运行时的首个匹配。`@vscode/debugadapter` 是随插件安装的 Node.js 库。运行时无需 VS Code 或其扩展目录。
