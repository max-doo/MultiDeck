> Created: 2026-12-24 18:02 (+08:00)

# Computer Use 内置 Skill 设计

## 结论

MultiDeck 以 `trycua/cua` 的 CUA Driver `0.85.0` 作为 Computer Use 的底层运行时，通过内置 CLI 插件 `computer-use` 按需从上游官方 Release 下载，并通过 Agent shell 中的 `cua-driver` CLI 调用。插件安装后会把名为 `computer-use` 的 Skill 挂载进 Agent；应用在首条获准执行的 `cua-driver` 命令前启动一个应用私有的 daemon，端点由 `MULTIDECK_CUA_SOCKET` 注入；它不连接也不停止用户自己的默认 CUA 服务。

模型始终能看到 Skill 的名称和一句用途描述；完整 `SKILL.md`、平台指南和工作流文档只在任务需要时读取。底层不注册为常驻工具，也不占用 `tool_search` 工具组。这样既能被模型发现，又不会把完整说明和大量工具 schema 默认塞进每轮上下文。

## 社区方案对比

以下 GitHub 数据查询于 2026-12-24，只用于判断项目定位与维护信号，不把 star 数当成质量结论。

| 项目 | 定位与数据 | 对本项目的判断 |
| --- | --- | --- |
| `trycua/cua`（Cua Driver） | 36,973 stars，MIT，跨平台原生 GUI 驱动，同时提供 CLI、MCP 与宿主嵌入接口 | 最贴合。任务对象是真实桌面应用，能在 Windows、macOS、Linux 共用一套工作流，且上游明确说明 Pi 类宿主优先使用 CLI |
| `browser-use/browser-use` | 124,249 stars，MIT，浏览器任务框架 | 浏览器自动化采用度高，但不覆盖原生桌面窗口；与 MultiDeck 已有浏览器面板能力部分重叠 |
| `microsoft/playwright-mcp` | 41,408 stars，Apache-2.0，Microsoft 维护的浏览器 MCP | 适合需要稳定 DOM 操作、选择器与回归脚本的网页任务；不解决大多数桌面应用操作 |
| `browserbase/stagehand` | 26,412 stars，MIT，浏览器自动化 SDK | 更偏高开发者集成，不是面向 Agent Skill 的现成桌面运行时 |
| `bytedance/UI-TARS-desktop` | 39,601 stars，Apache-2.0，桌面 Agent 产品栈；仓库已于 2026-10-09 归档 | 产品形态接近，但归档状态使其不适合作为长期内置依赖 |
| `microsoft/OmniParser` | 25,708 stars，CC-BY-4.0，纯视觉屏幕解析组件 | 是 GUI 代理的感知部件，不是可直接完成点击、输入和验证的驱动，还需额外模型与编排 |

本机原有的 Codex `computer-use` 插件通过 `@oai/sky` 和 Codex 的 `node_repl` 会话运行，不具备可直接搬进 Electron 宿主的等价工具环境，因此没有作为底座。Google 的 Computer Use 属于模型侧工具能力，不是可嵌入 MultiDeck 的跨平台驱动；当前可核实的一手来源显示 CUA Driver 来自独立开源项目 `trycua/cua`，未发现 Google 官方出品或背书的证据。

社区采用度并不能代替场景匹配。CUA Driver 的优势是把“定位窗口、读取可访问性树或截图、执行动作、重新观察验证”做成跨平台契约；浏览器型项目更适合保留给网页任务。

## 加载与发现策略

### Skill 两层加载

1. 常驻层只有 `name` 与 `description`，用于模型判断何时使用 `computer-use`；用户也可以在输入框显式选择或通过 `/skill:computer-use` 调用。
2. 完整正文由资源加载器在选中后读取；平台指南、批处理说明和故障恢复文档再由正文中的引用按需读取。
3. 用户停用插件后，Skill 描述、正文、显式调用与模型主动选择都消失，宿主同时停掉私有 daemon 并把受管目录移出 Agent shell 的 `PATH`；卸载会连同受管二进制与 Skill 副本一起清理。

### 为什么不放进 `tool_search`

`tool_search` 搜索并激活的是注册为 `deferred` 或 `codemode` 的工具，不会搜索 Skill。若把 CUA 注册成 MCP，MCP 扩展会在每个会话各建立一条连接与运行时；即使工具 schema 暂不暴露，也会放大进程与共享桌面控制者的数量。当前方案让一个应用进程共用一个私有 daemon，且直到首条 CUA 命令获准执行前才启动；Skill 与 CLI 动作仍在实际使用时才展开。

CUA Driver 0.85 的新 MCP 模式已能把接口压缩为少量包装工具，旧模式或 CLI 仍包含约 60 个动作。无论采用哪种工具包装，当前任务都可以通过 Agent shell 按需启动一次 CLI 完成，没有必要让所有会话先连接一个计算机控制服务。

`tool_search` 继续服务于其他真正按工具组织的能力。浏览器网页任务优先复用 MultiDeck 自身的 `browser_*` 工具；只有结果位于原生应用窗口、系统对话框或跨应用流程中，才选择 `computer-use`。

### 视觉提示与光标颜色

- 屏幕边缘光由 MultiDeck 主进程的 `ComputerUseIndicator` 绘制：每个显示器一个透明、置顶、点击穿透、不可聚焦的窗口，视觉上使用静止的内侧渐变呼吸光（项目主蓝 `#3B82F6`、`#60A5FA` 与项目粉色 `#DB2777` 三层柔和扩散，2.8 秒呼吸，减少动态效果时保持常亮）。首条获准的 CUA 命令点亮，Agent 回合结束、会话销毁或应用退出时渐隐并销毁窗口。它只是宿主提示层，不改变 CUA 工具行为。
- MultiDeck 不内置或覆盖 CUA 的 Agent 光标主题；该覆盖光标独立于物理鼠标，其配色由 CUA 自身管理。

## 运行时与安全边界

- `prepare-runtime.mjs` 不再随包分发 `cua-driver`，Windows 安装包与 macOS 双架构 DMG 不再背负这份运行时；构建脚本会清掉 `build/runtime/cua-driver` 的历史残留。版本号、上游 URL 与 SHA-256 写在 `pluginRegistry.ts` 的 `computer-use` 清单中，升级只需同步这四处常量，不在本仓库打包、镜像或上传 Release。
- 插件设置页的安装动作复用预览扩展的受控下载原语：只允许 GitHub 官方发行域及重定向主机、流式写盘、30 秒无数据停滞超时、实时进度、可取消、下载完校验 SHA-256。目录包整体解包到 `agentDir/plugins/computer-use/<version>/`：Windows 保留多文件目录，macOS 保留签名后的 `CuaDriver.app` 并生成 `cua-driver` shim，Linux 保留归档中的可执行位；停用或卸载前先停私有 daemon 再清理目录。
- 安装或启用后，宿主把受管目录热前置进 Agent shell 的 `PATH`，停用或卸载时移除；`CuaDriverHost` 通过动态解析器读取当前受管二进制，支持同一会话内停用后重装。受管插件不复用系统 PATH 中的同名命令，避免旧版抢占。
- `CuaDriverHost.ts` 在首条获准的 `cua-driver` 命令执行前以 `serve --embedded --socket <应用私有端点>` 启动 daemon，并把端点写入 `MULTIDECK_CUA_SOCKET`；停用或退出时正常 `stop` 并兜底终止子进程。Skill 的所有 daemon 调用显式带 `--socket`，因此不会混入用户已安装版本或默认命名管道。
- macOS 的官方 CLI 包只含 `CuaDriver.app`，解包时补一个 `cua-driver` shim，统一调用入口。macOS 的辅助功能与屏幕录制授权仍必须由用户完成，脚本不会代批。
- CUA Driver 0.85 默认开启 content-free telemetry。宿主在 `DO_NOT_TRACK` 未设置时默认注入 `DO_NOT_TRACK=1`，利用上游支持的退出开关；不改写用户已有的 `~/.cua-driver/config.json`，也不强制覆盖用户显式配置的环境变量。
- Skill 明确禁止模型自行执行 `update`、`skills install`、`autostart`、`connect` 或启停共享 daemon。找不到命令时提示用户在插件设置中安装或启用，不自行下载；版本升级由 MultiDeck 的插件清单统一完成。
- Shell 通道仍经过 MultiDeck 权限引擎。`auto` 模式按命令审批，`bypass` 下与其它 shell 命令一样放行；若后续需要把每个 UI 动作按读、写、不可逆精确分级，再评估 deferred MCP 或专用工具层，而不是现在提前增加一层常驻服务。

## 验证边界

Windows x64 已验证官方归档校验、`cua-driver --version` 返回 `0.85.0`、工具目录可读取、私有 daemon 的启动、只读窗口枚举、状态查询与退出清理，以及边缘光 HTML 的无头渲染。改为插件按需下载后，需在 Windows 桌面端实测插件安装进度、取消、校验、停用/重装与安装包体积回归；macOS 的目录解包与 shim 只有单测覆盖，TCC 授权路径仍需在签名后的 Mac 构建中做桌面验收，Linux 可执行位保留同理，边缘光的实际置顶与点击穿透仍需桌面验收。

## 来源

- Cua Driver 仓库与文档：https://github.com/trycua/cua 、https://cua.ai/docs/cua-driver
- CUA Driver 0.85.0 发布包与校验值：https://github.com/trycua/cua/releases/tag/cua-driver-rs-v0.85.0
- Browser Use：https://github.com/browser-use/browser-use
- Playwright MCP：https://github.com/microsoft/playwright-mcp
- Stagehand：https://github.com/browserbase/stagehand
- UI-TARS Desktop：https://github.com/bytedance/UI-TARS-desktop
- OmniParser：https://github.com/microsoft/OmniParser
