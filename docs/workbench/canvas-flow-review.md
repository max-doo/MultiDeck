# 无限画布与 Google Flow CLI 审查和验收

> Created: 2026-12-27 15:29 (UTC+08:00)

## 决策摘要

建议保留文件面板中的画布编辑器，先统一绘图入口，继续用现有文件面板并排编辑。当前最重要的风险是保存时丢失工作、多个宿主同时接收命令和插件重装中途破坏可用版本。已在本机验证关键保存、焦点与取消路径。Flow 的本地构建和注册表固定的 Windows 包摘要不同，尚不能据此验收线上安装。暂缓 P5/P6 计费链路。

审查参照[实施计划](infinite-canvas-implementation-plan.md)、[第三版原型](../prototypes/infinite-canvas-v3.html)、[Flow 交接](../agent/flow-plugin-research-and-handoff.md)和仓库 DESIGN.md。核对起点为 b1001623，复验时工作树基于 49c5635b，已包含 84ce6221、409437d1。下表的复现步骤用于对照修复前行为，路径和行号以复验时为准。所有样本均放在隔离库内。

## 画布问题与回归

| 严重度 | 复现与影响 | 处理与证据 |
| --- | --- | --- |
| 高 | 打开损坏或超出 5 MiB 的画布再编辑，或打开后在外部移动文件再保存。缺失基线时可能写出空白文档或重新创建原路径。写入失败后直接写原文件也可能截断原件。 | 读取失败禁止编辑，无基线只允许新建，已有基线遇到删除或外部变更报冲突。按含 BOM 的字节数限长，同目录临时文件替换失败时保留原件。见 src/main/services/canvasFileService.ts 103–176 和 canvasFileService.test.ts。 |
| 高 | 连续编辑两次，让第二次发生在第一次写盘等待期间，再切库或触发保存。旧回包可能错误清除新改动。冲突时选择重载，若读取失败还可能丢掉本地内容。 | 按库和路径串行保存，刷新等待最后一次提交，失败保持脏状态，成功重载清空旧历史。切库和孤图扫描检查保存结果。见 canvasDocStore.ts 117–203、278–434，src/renderer/src/store/workbenchStore.ts 1219、1798、4133。单测覆盖同毫秒改动、并发刷新、重载失败。 |
| 高 | 从文件树打开画布，拖动后在自动保存前用外部编辑器改写同一文件。或在两处编辑同一文本卡和引用的短 Markdown。 | 冲突条提供另存、重载、覆盖，普通写入失败可重试。文本卡原内容变动或删除时保留编辑稿，短文写回前复读比对。实测 conflict.mjs 验证外部内容没有被覆盖、本地内容仍在、点击重载后显示外部版本。复读与写入之间仍有外部并发窗口。 |
| 高 | 自由组合里两文件面板分别开图，依次点选各自卡片再删除或粘贴。切换工作区后向同名路径摘入，也有误投风险。 | 命令按可见性和焦点分派，明确指定库时禁止回落到其他库。拖入文件核对完整路径。同图共享文档、历史和写队列，视口和选择各自保留。见 canvasCaptureBus.ts 38–65、WorkbenchCanvasEditor.tsx、workbenchStore.ts 4133。双面板实测见下。 |
| 中 | 卡片按住拖动超过自动保存周期，再按 Esc。旧实现会留下中间位置。多选拖动、卡片上按空格平移、缩放后再拖动易出错。 | 位移仅在释放时提交一次，Esc、失焦和指针取消丢弃预览。Shift 多选，空格平移，滚轮以指针为中心，按钮以视口中心缩放，统一范围 8%–400%。窄面板缩放控件另起一行。见 CanvasViewport.tsx、WorkbenchCanvasEditor.tsx 和 ui.mjs。 |
| 中 | 双击大分组意外触发打包。分组跨边和外部 AI 依赖可能随迁移丢失。嵌套打开或保存时重复点击容易交叉导航。 | 双击定位分组，打包留在显式操作，保留跨组连线并检查外部依赖。嵌套切换等待保存。见 WorkbenchCanvasEditor.tsx 及 CanvasNodeCard.tsx。复杂嵌套和外部目录迁移仍需更多样本。 |
| 中 | 快速连续运行同一卡，或先收到取消终态、随后才收到启动响应。可能重复提交或重新显示运行中。 | 渲染侧按卡片阻止重复启动，主进程异步准备后再次判重，终态不回退。见 src/main/services/canvasGenerationService.ts 196–225 和 src/renderer/src/store/canvasDocStore.test.ts。只验证本地时序，未发起付费调用。 |

上表中的画布组件和状态文件位于 src/renderer/src/components/workbench/canvas/。文件标识只在 Windows 折叠大小写，见 src/shared/utils/canvasFile.ts 78。未实测非 Windows 文件系统。

### 计划核对

- P0–P2 已具备 DOM 卡片、SVG 连线、分组、撤销、文件引用、图片预览、Markdown 与摘录、嵌套画布和双宿主。沿用现行简化布局及左键框选、右键平移。未恢复原型中的常驻模式按钮、抽屉和保存标记。右上角可导出通用画布副本，复杂连线样式和内部剪贴板仍需补齐或验收。未覆盖真实 Obsidian 往返和关闭状态下的目录引用迁移。
- P3–P4 有文字节点、材料引用、API 与网页文字路径、记录与版本、发送至 AI 或 Agent、文档与导图输出、内置排版脚本。已核对代码及本地脚本用例，未验证线上模型、真实网页采集和跨供应商输出质量。
- P5–P6 只确认模态与角色字段、部分预览和文字链路中的图片材料。下阶段先做槽位兼容、输入校验和失败恢复，再用有授权的单一供应商分别验证生图及视频提交、轮询、落盘、重启不重投。保留已有文字路径，不把只读样例、桩或 CLI 探测计为生成成功。

## Flow 的可用性与权限边界

| 严重度 | 复现与风险 | 处理与证据 |
| --- | --- | --- |
| 高 | 受管版本已可用时再次安装同版本，在下载、解压或目录切换期间取消。原有目录可能被当作残留删除。安装与卸载并发还会留下错误状态。 | 按插件互斥，替换前备份，替换失败恢复。旧版本清理延迟到配置、Skill 与宿主切换成功后。见 src/main/services/PluginService.ts 610–765 和 plugins/pluginCliRuntime.ts 537–636。后续 Skill 复制或配置写入失败时，同版本替换仍缺少跨步骤整体回滚。 |
| 中 | 解析代理期间取消或重复点击取消。进程可能继续启动，弹窗提前恢复按钮，随后又收到失败或取消通知。 | 在关键异步边界检查取消，区分非零退出和超时，等待原操作 IPC 返回，取消失败保持可操作。见 pluginCliRuntime.test.ts 286–340 和 PluginSetupModal.tsx 139、446–496、924。运行真实本地子进程验证只有一次取消终态。 |
| 中 | 市场把第三方封装标为官方 CLI，授权前也难判断哪些命令会自动执行。 | 通用标识改为 CLI，Flow 卡片注明第三方 gflow，向导显示 Chrome 前提与图片配额风险。见 pluginRegistry.ts 55–95、pluginUi.tsx、PluginSetupModal.tsx。未改权限规则。 |

受管包固定为 0.123.0-portable.1，注册表提供 Windows x64、Linux x64，未声明 macOS。测试用临时目录含空格，隔离 GFLOW_CLI_HOME，关闭遥测，下载器用本地文件替代。安装、解包、启动和状态探测走真实实现。

| Windows 包 | SHA-256 |
| --- | --- |
| 注册表固定值 | `1d4b03339bacf95f7dfa9bc28712ef2b057256b226649c4959f920ef71b43a7e` |
| 本机同版本 fork 构建，89,167,544 字节 | `c65240257bb95c283389fece8d4743c6be950b1c7c6c7f64e31a0ee6638e0c6d` |

本地包与本地校验文件一致，按产品注册表安装时正确拒绝。只在测试进程内对清单副本使用本地摘要，随后受管 gflow.cmd 报告内核 0.123.0，空环境下 auth status 返回退出码 2 和 No profiles，登录态为假。注册表摘要保持原值。未下载远端资产，无法判定线上包是否异常。发布前应对可信发布原件单独核对摘要，再验收插件市场全流程安装。

启停测试覆盖受管目录 PATH 的加入和移除、禁用冷启动、失败恢复和操作互斥。移除受管入口无法禁用用户独立安装的同名程序。src/main/services/commandAnalyzer/externalCommandGate.ts 289–357 与 permissionPolicy.flow.test.ts 的 24 项用例覆盖 Bash 和 PowerShell 等路径。即使 bypass，已识别的视频生成、movie、audio、voice、scene create、auth logout 会要求确认。本地 video assemble 例外，image t2i 在 bypass 下可直接执行。确认机制不能作为所有调用均免费或所有外部执行均受控的保证。

没有使用真实账号、读取登录凭据、打开授权浏览器、处理 CAPTCHA 或提交生成。尚未验证登录成功、授权过期、服务端错误、真实扣费和远端任务取消。后台任务已提交后，本地中止也无法保证退费。

## 绘图入口、格式与宿主

当前共享的能力主要在文件与工作区。src/shared/types/workbench.ts 487–532 已区分 .mindmap.md、.canvas 和 draw.io 新建类型。WorkbenchFileSurface.tsx 435–463 分派导图和画布，WorkbenchCodePreview.tsx 1500–1575、1844 与 WorkbenchDrawioPreview.tsx 已有 iframe 编辑、历史及图像导出。自由组合另有导图库面板，见 src/shared/types/freeWorkbench.ts 6、40、77 和 FreePaneHost.tsx。后续可复用当前 draw.io 接入，本次未实测其编辑器。

| 内容 | 必须保留的源数据 | 宿主管理边界 |
| --- | --- | --- |
| 无限画布 | JSON Canvas 节点、绝对坐标和边，外加 multideck v3 的引用、材料角色、AI 草稿和版本 | 工作区与文件路径定位同一文档，历史和保存共享，面板各自持有视口、选择、嵌套导航 |
| 思维导图 | 带元信息的 Markdown 层级以及库成员关系 | 区分按路径打开和按库内 ID 打开，保留库切换、生成会话、Markmap 布局与折叠 |
| draw.io | .drawio 或 .dio 的 XML、压缩图页和图形样式 | 由原有 iframe 协议处理就绪、保存与历史，宿主只向当前实例派发命令 |

自由坐标和任意边无法无损映射为单根层级，导图折叠和多页图形也无法在通用 JSON Canvas 中完整还原。若提供跨格式输出，应保留源文件、生成新副本并标明会丢失的内容。只读链接和预览比自动转换更适合作为跨编辑器复用方式。

| 路线 | 收益 | 成本及风险 | 粗估 |
| --- | --- | --- | --- |
| 复用文件面板，在自由组合提供“绘图”入口 | 用户直接选画布、思维导图或 draw.io，沿用多标签、并排和工作区授权 | 需明确新建落点、库未选择时的行为和重名处理，仍保留原导图库 | 1–2 人日 |
| 新增独立 canvas 面板类型 | 可独立固定视图、预设和画布专属工具 | 要接入面板选择、最小尺寸、布局持久化、文件监听、关闭保护、同图多开与恢复。与文件面板存在重复维护 | 4–7 人日 |
| 引入独立 drawing 宿主，整合导图、画布和 draw.io | 统一最近项目、预设和工具入口，适合以后频繁跨类型切换 | 必须处理库 ID 与文件路径共存、异步 iframe 生命周期、焦点、历史和布局回退。强行共用编辑引擎会增加格式丢失风险 | 8–14 人日 |

以上为单人复用现有引擎的设计估计，包含基本回归，不含格式转换、生成服务及大规模迁移。先采用第一条路线。本轮保留现有入口与面板类型，未迁移用户布局。建议按以下顺序实施。

1. 入口先复用现有新建和打开命令。画布和 draw.io 落到 file，库型导图继续使用 mindmap。无库时沿用工作区选择。关闭该入口即可回退。
2. 若用户确实需要固定的跨类型绘图面板，再引入带类型标识的目标，分别存库路径和文件路径，或库路径和导图 ID。只复用标题、最近文件、打开、保存、缩放、撤销及剪贴板的命令分发。画布连线、导图层级和图形属性由对应编辑器处理。
3. 保持旧布局直接可读，新布局选择性启用并保留旧布局副本。切换前等待写盘，失败保持原面板。隐藏缓存不接收键盘、粘贴与摘录，卸载注销监听，iframe 就绪后才发送命令。以双开同图、跨库同名文件、隐藏后恢复、切换失败、退出重开和回退旧布局作为迁移门槛。

## 本地验收与复现

验收在 Windows x64 上使用开发态 Electron、已有依赖和本地缓存。脚本、截图和日志位于本机 [scratch/review26](../../scratch/review26/)，该目录受 Git 忽略。测试脚本只用于自建样本库，会改写样本和隔离实例的布局，请勿指向个人数据。

- 静态与构建通过 pnpm run lint、pnpm run build，分别运行 pnpm exec tsc --noEmit -p tsconfig.node.json --composite false --incremental false 和同参数的 tsconfig.web.json。构建有 Browserslist 数据过期提醒，未更新依赖。
- pnpm exec vitest run -c vitest.config.markdown.ts --maxWorkers=4 最新一轮通过 120 个文件、1,800 项，见[测试日志](../../scratch/review26/v3-tests.log)。Flow 提示调整后，以同一配置筛选 PluginService、pluginCliRuntime、permissionPolicy.flow、canvasDocStore、canvasFileService 再通过 69 项。两组有重叠。另做了界面、静态与构建验收。
- 本地包探测用 pnpm exec vitest run -c scratch/review26/vitest.config.mts，依赖 D:/Project/multideck-flow-cli/dist/release/ 下的本地 zip 及其校验文件。日志见 [flow.log](../../scratch/review26/flow.log)。
- 在仓库根运行 node scratch/review26/setup.mjs。设置 MULTIDECK_INSTANCE 为全新测试实例名、MULTIDECK_DEBUG_PORT 为 9763、MULTIDECK_VITE_PORT 为 6487，GFLOW_CLI_HOME 指向 scratch 下的空目录，GFLOW_CLI_TELEMETRY 设为 0，执行 pnpm run dev。确认端口仅属于该实例，再依次用 node 运行下表中的 mjs 脚本。脚本会通过 store 准备布局或定位设置页，具体交互经渲染界面触发。

| 本地脚本 | 已观察到的行为 | 证据 |
| --- | --- | --- |
| verify.mjs、ui.mjs | Markdown、图片灯箱、嵌套导航、右键平移、拖动保持 720 ms 磁盘未变、Esc 回退、Shift 多选与一次撤销重做、空格平移、两种缩放锚点、失焦删除保护、窄屏工具栏。块拖入使用合成事件 | [主视图](../../scratch/review26/shot-01-main.png) · [窄屏](../../scratch/review26/narrow.png) · [日志](../../scratch/review26/final-ui.log) |
| conflict.mjs | 从文件树点击新样本，拖动后立即外部改写，磁盘无覆盖。窄宽度下提示与操作分行，另存副本优先显示，重载后内容与磁盘相符。未操作原生另存对话框 | [冲突提示](../../scratch/review26/conflict-narrow.png) |
| flow-ui.mjs | 设置中打开 Google Flow 安装向导，核对版本、三步流程、Chrome 与积分提示，Esc 关闭，止于下载按钮之前 | [向导](../../scratch/review26/flow-wizard.png) |
| export.mjs | 在 1080×720 点击右上角下载图标两次，同目录生成两个独立 .canvas 文件。源文件逐字节不变，副本保留 8 个节点、1 条连线及引用路径，移除 AI 配置与扩展，草稿显示占位文本。重新打开成功。扩展版本 99 进入只读并保留原文 | [导出](../../scratch/review26/export.png) · [只读](../../scratch/review26/unsupported.png) · [日志](../../scratch/review26/export.log) |
| burst.mjs | 打开主画布，在同一帧向同一锚点派发 6 次滚轮，每次 deltaY 为 −24。原先只累积一次，倍率为 1.032。改用函数式更新后实测 1.208，与 1.14 的 1.44 次方一致。反向滚动恢复初始位置和比例 | [修复前](../../scratch/review26/burst-before.log) · [修复后](../../scratch/review26/burst-after.log) |
| dual.mjs | 左右各 8 张卡，右侧删除后分别 8 和 7 张。粘贴仅左侧新增，撤销恢复。改为两处同图后，右删左撤，分别等候并检查磁盘节点消失和恢复。粘贴为合成 ClipboardEvent | [同图双开](../../scratch/review26/same.png) · [日志](../../scratch/review26/final-dual.log) |

### 缩放采样与对照复测

perf.mjs 在 20 列文本卡片上逐帧派发 40 次滚轮事件，前后各 20 次方向相反。打开耗时从点击文件到节点可见后再等两帧。下表为单轮观测，单位毫秒，见[调整前](../../scratch/review26/perf-before.log)和[调整后](../../scratch/review26/perf-after.log)。

| 卡片数 | 打开前后 | 帧间隔 P50 前后 | 帧间隔 P95 前后 |
| --- | --- | --- | --- |
| 100 | 163 → 273 | 29.3 → 16.6 | 33.9 → 16.9 |
| 500 | 1686 → 954 | 134.6 → 48.2 | 166.3 → 66.3 |

节点层复用和索引共享后，100 张卡缩放样本达到计划的 33 ms 目标，但打开时间变长。500 张卡仍有卡顿。两次初始适配比例由 0.15 变为约 0.117，缓存状态也可能不同，无法把所有差异归因于单个改动。

随后用 compare.mjs 在同一开发实例内复测。先执行 perf.mjs 创建 bench100.canvas 和 bench500.canvas，再运行 compare.mjs。每种规模在同一文档中交替运行对照和当前实现各三轮，每轮均为 40 次合成滚轮事件。对照轮用 CSS 强制关闭变换合成提示，当前实现只在缩放和平移期间启用，滚轮停止 150 ms 后撤销提示。两组都使用修复后的滚轮累积逻辑。同一规模六轮的开始与结束变换矩阵一致。见[逐轮记录](../../scratch/review26/v3-ab.log)。

| 卡片数 | 固定起始比例 | 对照 P95，毫秒 | 当前 P95，毫秒 | 两组三轮中位数 |
| --- | --- | --- | --- | --- |
| 100 | 0.189767 | 18.3、17.6、17.9 | 17.9、17.8、17.7 | 17.9 → 17.8 |
| 500 | 0.181864 | 44.6、42.7、37.6 | 19.9、33.4、18.4 | 42.7 → 19.9 |

100 张卡保持在目标内，500 张卡的中位数下降但仍有波动。帧间隔从开发态 requestAnimationFrame 采样，不能据此推断所有硬件上的实际帧率。尚缺多轮冷启动、实际拖动帧时间、保存耗时、十次开关内存和系统级文件拖放。
