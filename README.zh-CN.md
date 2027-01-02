# Sea Power Skynet ｜ 海权天网

[English](README.md) · **简体中文**　|　[预编译插件与 SHA-256 校验值](payload/SHA256SUMS) · [编译与测试说明](tools/README.md)

![海权天网｜夕阳下，一架海鹞战机飞越皇家海军“竞技神”号航空母舰](assets/skynet-banner.png)

**把舰桥交给 AI 值班。回来记得查航海日志。**

Skynet 2 以 [Sea Power Commander](arena/) 为基础。游戏面板、Codex 等客户端的 MCP 工具和独立实验室中的 AI 对战都使用同一套 BepInEx 插件。你可以为双方分别选择 AI，自行调整观战速度，并在赛后核对命令、目标和损失。

| 组件 | 用途 |
| --- | --- |
| [MCP 接口](arena/SKYNET_MCP.md) | 读取己方态势，通过 Commander 的 `SurfaceCommandBroker` 下令并核对游戏回执。 |
| [外部智能体技能](commander/) | 使用 `seapower-tactical-play` 读取 Commander 态势、核实命令、管理战役和监控任务。 |
| [Headless 无窗口运行器](headless/) | 使用独立的游戏配置，支持重复运行、记录模拟时间和生成战役报告。 |
| [Skynet Commander](arena/) | 在游戏中设置双方 AI，分配舰艇与编队，查看战术地图、电影镜头和回放。 |
| [AI 对战](headless/DUELS.md) | 支持自由调速观战和固定 1 倍速基准测试。双方各自接收本方情报，赛后可查指令回执和战报。 |

## 福克兰群岛航母对决 · Carriers at War

在[福克兰群岛实测](headless/DUELS.md#falklands-integration-checks)中，游戏在 **1:00:07.6** 判定英方胜利。英方由单一 Astra 会话指挥，击沉阿方航母“五月二十五日”号后，“无敌”号又坚持了任务要求的 30 分钟。阿方使用 Neon Orchestrator 和 Helium。双方初始条件不同，比较模型表现时建议交换阵营进行配对测试。

需要 Windows x64、PowerShell 7.4 或更新版本和 Steam 版游戏。从源码运行时，请把 Python 3.11 或更新版本加入 PATH。首次运行会在 `%LOCALAPPDATA%\SeaPowerSkynet\arena-lab` 创建游戏副本并下载经过校验的运行环境。请为副本和回放预留磁盘空间。默认只用脚本检查双方能否下令，不调用模型。

```powershell
.\Run-Duel.bat
.\Run-Duel.bat -Mode Helium -Seconds 300
.\Run-Duel.bat -Mode Live
.\Run-Duel.bat -Mode Replay
```

模型对战会使用已登录的 `codex.exe` 和 `agy.exe`，并消耗相应账户的额度。英方由单一 GPT-6.3 Astra 会话指挥。阿方在 **Helium** 短测中只用 Helium，在 **Live** 模式中使用 Neon Orchestrator 和 Helium。**Team** 模式把规划和执行分配给独立的 Neon 和 Helium 会话。[对战指南](headless/DUELS.md) 列出了模型标识、时限和回放方法。

启动对战时加上 `-Spectator`，即可使用无边框全屏模式并打开[实时观战地图](headless/DUELS.md#follow-a-live-game)。双方完成开局决策后，在游戏中按**空格键**暂停或继续，按 **−** 减速，按 **=** 加速，按 **I** 恢复 1 倍速。速度过快可能导致 AI 命令过期。只有固定 1 倍速的对战才计入基准测试成绩。

**Both sides** 同时显示双方单位，**Britain** 和 **Argentina** 分别显示英国或阿根廷的部队及其探测到的目标。对战开始后也可以运行 `.\Run-Duel.bat -Mode Watch -Spectator` 打开地图。切换观战视角不会改变双方 AI 各自能获取的情报。

在第二个终端运行 `.\Run-Duel.bat -Mode Watch` 即可查看实时战况。使用 `-Mode Report` 生成离线战报，使用 `-Mode Scores` 查看本地赛绩。加上 `-SwapSides` 可交换阵营进行一局。`-Paired` 会以相同参数连续运行两局，每局重新启动游戏与模型会话，第二局交换阵营。

正常游玩 Steam 版时，先退出游戏，再运行 `Install.bat`。请先停用单独安装的 Commander 与 Agent Bridge 工坊版，避免重复加载。BepInEx 直接加载 Skynet Commander，因此游戏的模组管理器中没有单独的 Skynet 条目。Commander 面板位于主菜单右上角，收起后点击 **Commander OFF** 可再次打开。使用 MCP 让 Codex 接管己方时，请关闭面板中的己方 AI。

## 实战示例 · UK07

Skynet 在聊天中实时汇报任务进展，并在任务结束后总结结果。

[![UK07 实时进展](assets/uk07-live-run.png)](assets/uk07-live-run.png)

[![UK07 任务复盘](assets/uk07-debrief.png)](assets/uk07-debrief.png)

## 安装与首次启动

需要 Windows x64、受支持的 Steam 版游戏（0.9.3/261116 或 0.9.3/261216）和游戏目录写入权限。`main` 分支的 `addons/` 包含预编译的 Commander，`payload/` 包含无窗口实验室控制器。安装程序优先使用 PATH 中的 Python 3.11+，也可以下载并校验独立运行环境，同时为配套服务准备并校验独立的 Node.js 24。

1. **准备 BepInEx 5 x64。** 已安装可跳过。也可以在 Steam 订阅 [R.A.T.S. Keel](https://steamcommunity.com/sharedfiles/filedetails/?id=3835527459)，运行 `steamapps\workshop\content\1286220\3835527459` 中的 `KeelSetup.exe` 并点击 **Install**。Skynet 直接通过 BepInEx 加载。
2. **退出游戏。** 将 `https://github.com/thunderrun/sea-power-skynet.git` 克隆到路径较短的本地文件夹，或解压 Windows 安装包。运行 **`Install.bat`** 查找游戏、检查版本、安装 Commander 并测试 MCP 服务。
3. **从 Steam 启动游戏。** 游戏面板和 MCP 接口共用 Commander 插件。只用 MCP 时可以让面板保持关闭。
4. **进入主菜单后双击 `Check.bat`。** 同时看到 `MCP OK` 和 `Live Commander SurfaceCommandBroker OK` 表示已验证游戏连接和插件版本。BepInEx 直接加载 Commander，因此 Keel 可能显示运行中的模组数为 0。离线时可校验安装文件与 MCP 客户端。请载入任务后再测试态势和命令。

### 接入 AI 客户端

Python 客户端默认位于 `%LOCALAPPDATA%\SeaPowerSkynet\mcp`，所有请求都交给 Commander 插件处理。升级时会将旧的 `dsh-spmcp` 目录备份至 StreamingAssets 之外并保留个人设置。若客户端仍使用旧路径，请重新运行 **Connect-Codex.bat** 或根据 `mcp.json` 更新其他客户端的配置。[迁移和备份说明](arena/SKYNET_MCP.md)

**Codex 用户**　如果能在命令行运行 `codex.exe`，双击 **`Connect-Codex.bat`**，然后重启 Codex。这一步会注册名为 `seapower` 的 MCP 服务，并将技能复制到 `$CODEX_HOME\skills\seapower-tactical-play`，默认位于 `%USERPROFILE%\.codex\skills`。已有技能会原样保留，遇到配置不同的同名服务时会停止并提示检查。

**其他客户端**　打开 `%LOCALAPPDATA%\SeaPowerSkynet`，把 `mcp.json` 中的 `seapower` 条目合并到客户端的 MCP 配置中。目录中也提供了 `codex.toml` 配置片段。若客户端支持技能，可将 `app\commander` 复制到其技能目录，命名为 `seapower-tactical-play`。另请参阅 [MCP 示例与权限说明](arena/SKYNET_MCP.md)。

**监控任务**　[状态查询和监控脚本](commander/references/commander.md#monitoring)默认只读取游戏状态。如需调整时间倍率或自动关闭提示，请显式启用相应选项。游戏内指挥官和 AI 对战各自使用独立的提示词。

接入后新建一个对话，先试试这句话。

> 用 sp_ping 检查 Skynet 和 Commander 的版本，再用 sp_mission 确认是否已进入任务。只读取信息，不下达任何游戏指令。

打开战后报告后，调用 `sp_mission_debrief({})`，或在仓库根目录运行 `python -X utf8 commander/scripts/sp_ops.py debrief`，即可读取评级、得分、任务目标和各方损失。读取不会关闭报告。报告未打开时，桥接插件返回 `debriefOpen: false`，不包含战果。

在战役地图上，调用 `sp_campaign_repair({"ship":"General Belgrano C-4","validate_only":true})` 可预览送修条件。补充弹药用 `sp_campaign_rearm`。派舰离队前请先核对费用和预计归队时间。详见[战役送修与补给](bridge/doc/layer1_bridge.md#战役送修与补给)。

请将 `127.0.0.1:19080` 限于本机使用，只接入信任的客户端，交出控制权前先存档。桌面 MCP 提供己方部队和已报告的接触目标。只有在独立实验室中明确启用战役裁判时才能读取全图。安装程序不会自动开局、修改 Steam 设置或登录 AI 账号。

## 可选功能 · 无窗口实验室

保持 Steam 运行。需要 **PowerShell 7.4 或更新版本**、支持 Direct3D 11 的显卡，以及足够再复制一份游戏的磁盘空间，实测约 19 GiB。双击 **`Setup-Headless.bat`**，程序会下载并校验 BepInEx 5.4.23.6，将游戏复制到 `%LOCALAPPDATA%\SeaPowerSkynet\lab`，使用独立的 `SeaPwrLab` 配置。正式游戏桥接目录里的私人数据不会被复制。重复运行时会复用校验一致的实验室。

用 PowerShell 7 运行下面的命令，让教程场景推进五秒。

```powershell
$sky = Join-Path $env:LOCALAPPDATA 'SeaPowerSkynet'
& "$sky\app\headless\Invoke-HeadlessSmoke.ps1" -LabDirectory "$sky\lab" -Mission 'original/missions/Tutorials/Officer_Training_1.ini' -Seconds 5 -Speed 3
```

输出中的 `advanced_seconds` 表示实际推进的模拟时间，`target_reached` 表示达到目标。每轮日志位于 `lab\runs`。进行[战役批量对比](commander/references/campaign-batches.md)时，需要有效的起始存档，并显式指定 `-RevealAll`。常规安装和上面的教程测试均不会开启全图可见。无窗口模式仍会使用显卡，同一个 Windows 用户一次运行一个实验室会话。

## 路径、升级与卸载

| 情况 | 处理方法 |
| --- | --- |
| 找不到 Steam 游戏 | 在 PowerShell 中执行 `.\Install.bat -GameDirectory "D:\SteamLibrary\steamapps\common\Sea Power"`，换成真实的游戏路径，避免使用目录联接。 |
| 更新版本 | 退出游戏和使用桥接的客户端，在 `main` 分支执行 `git pull`（或让 AI 智能体拉取更新），重新运行 `Install.bat`。自定义设置、角色说明、头像和翻译会保留。被替换的文件备份在 `%LOCALAPPDATA%\SeaPowerSkynet\backups`。 |
| 排查连接 | 模组目录为 `BepInEx\plugins\SkynetCommander`。查看 `BepInEx\LogOutput.log` 排查问题。`Check.bat` 返回 0 表示在线且版本匹配，2 表示离线或依赖不全，1 表示出错。 |
| 卸载 | 退出游戏，运行 `Uninstall.bat`。程序会还原被替换的原文件，并保留手动改过的文件、备份、独立 Python 和实验室。客户端配置和技能需单独处理。Codex 可用 `codex mcp remove seapower` 移除服务。清理剩余目录前请保存需要的实验结果。 |

## 开发与来源

本仓库保留了三个原项目的提交历史。详见[来源与许可](CREDITS.md)和[编译测试说明](tools/README.md)。安装程序会寻找 PATH 中的 Python 3.11 或更新版本，缺少时再下载并校验独立运行环境。

这是非官方玩家项目。请使用自己拥有的正版游戏，发行包不含 Steam 游戏文件。
