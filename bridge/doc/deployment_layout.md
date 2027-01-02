# 模块化部署目录

> Skynet 2 的插件位于游戏目录 `BepInEx\plugins\SkynetCommander`。下文的 `<MOD_ROOT>` 是客户端目录 `<InstallRoot>\mcp`，默认为 `%LOCALAPPDATA%\SeaPowerSkynet\mcp`。

归属：跨层物理部署布局。参见 [四层文档索引](README.md)。

安装程序使用 `bridge/package_release.py` 和 `bridge/deployment/modules.json` 将 Python 脚本、资源及文档部署到以下位置。

```text
<MOD_ROOT>/
  README.md                     部署说明
  persona.md                    可编辑的通联风格
  setting.ini                   现有用户配置
  mcp_server.py                 MCP 客户端入口
  ticket_scheduler.py           调度器入口
  modules/
    runtime_layout.py           路径与入口引导
    mcp/                        MCP、字段投影、轨迹/MLP、Watch 事件读取
    tickets/                    工单调度、持久状态、判据、共享执行契约
    api/                        接口目录、共享 schema、受控业务调用
  harness/
    DSH/                        DSH 收发、插件、执行 Adapter、提示词
      legacy/                   已停用的旧 Node 工单运行时
    Codex/                      每局聊天、app-server 执行 Adapter、提示词
      legacy/                   旧桌面 UI 投递（停用）
  comms/                        队列和运行数据，路径保持原样
  language_cn/、language_en/    游戏语言资源
  portrait/                     头像资源
  shots/                        游戏截图输出
```

BepInEx 从插件目录加载 `SeaPowerAi.PlayerBridge.dll`，构建标识为同目录下的 `SkynetCommander.build`。客户端目录只存放脚本、配置、资源及运行数据。

### 兼容入口与启动

使用安装根目录中 `mcp.json` 或 `codex.toml` 提供的命令和参数更新客户端，脚本入口是 `<MOD_ROOT>/mcp_server.py`。工单调度器使用 `python "<MOD_ROOT>/ticket_scheduler.py" --out "<MOD_ROOT>/comms" --executor dsh`。

运行时路径统一从安装布局定位：setting.ini 仍读根目录，Watch 仍读 comms/outbox.jsonl，MLP 权重和 API schema 与各自模块共置。适配器位于相应 Harness 文件夹，普通 Python 导入不需要手动设置 PYTHONPATH。

### 部署和验证

关闭游戏后运行 Skynet 根目录中的 `Install.bat`。启动游戏，在主菜单运行 `Check.bat` 验证插件、MCP 工具和 Commander 身份。如果使用 DSH，同步插件并将 `runtimeDir` 指向新的 `<MOD_ROOT>/comms/run`。保留会话和鉴权文件的私密性，不要把运行目录作为发行包。

在源码的 `bridge` 目录下可以单独检查客户端布局，无需启动游戏或调用模型。

```powershell
python "<SOURCE_ROOT>/test/deployment_layout_probe.py" "<MOD_ROOT>" --out "<EVIDENCE_DIR>/layout-check.json"
```


异常通知升级新增 modules/tickets/ticket_notifications.py 与 harness/DSH/dsh_ticket_notifications.mjs。DSH 插件包中正在配置的入口和同目录 helper 必须一起更新，并在主会话空闲时重载；health.notificationProtocol=1 确认已加载。详情见 [工单异常通知](ticket_notifications.md)。

Settings 升级新增的 PlayerSettings / SettingsWindow 由原有 C# 构建自动收集，不新增后台进程或 Python 依赖。说明同步到 harness/SETTINGS.md，部署不覆盖已有 setting.ini。见 [Settings 页面](settings_page.md)。
