# 文件预览扩展（内置插件按需安装）设计与实施方案

> Created: 2026-12-24 17:45 (+08:00)
> Updated: 2026-12-24 18:14 (+08:00)

本文定义 MultiDeck 工作台“文件预览扩展”机制。首版在内置目录中提供 4 个官方扩展（DXF、DWG、3DM、SKP），默认均未启用，由用户在设置页或文件兜底页自行选择安装。扩展与现有 Agent 插件体系解耦，运行在独立非持久分区的 `<webview>` guest 进程内；主应用只向扩展交付单文件字节和接收渲染状态，不把重型解析库、WASM 或外部转换器打进主程序包。

## 1. 背景、目标与非目标

### 1.1 背景

工作台按扩展名把文件映射为 `markdown / code / image / pdf / document / epub / archive / media / text / other`，不支持的格式归入 `other`。此前的卡死来自 `other` 被送进 BlockNote 富文本内核（纯 ASCII 的 DXF 图纸），现已修复为轻量兜底卡片，并由主进程 `readFile` 对 `other` 直接返回空内容。在此基础上，用“预览扩展”补齐 CAD/3D 查看能力，同时避免主安装包承担冷门格式的解析依赖、WASM 和外部工具包体积。

首版 4 类格式的技术约束（基于本机真实文件实测）：

| 格式 | 核心约束 | 首版路线 |
| --- | --- | --- |
| DXF | 纯文本交换格式；`dxf-parser@1.1.2`（MIT，解压约 188 KB）支持 2D 图元、`3DFACE`、3D `POLYLINE`，不支持 `3DSOLID`/`MESH`/`HATCH`；程序导出的 DXF 常带无效 `$EXTMIN/$EXTMAX`（`±1e20`） | 扩展自带 `dxf-parser` + `three`，Worker 解析，遍历实体自算包围盒；2D 正视 + 3D 线框/面片旋转 |
| DWG | 私有二进制格式；`@mlightcad/libredwg-web` npm WASM 为 GPL-3.0 且编译时 `--disable-dxf`（实测 `dwg_write_dxf` 返回 error 2048） | 主进程调用 GNU LibreDWG 官方独立子进程 `dwg2dxf.exe` 转临时 DXF，再交给与 DXF 相同的渲染器；**MultiDeck 不重打包分发 GPL 二进制，下载官方原包校验哈希后本地解压** |
| 3DM | Rhino 二进制模型，以曲面/NURBS/网格为主 | McNeel 官方 `rhino3dm@9.2.0`（MIT，wasm32 约 3.58 MiB）+ `three`，Worker 内以 `wasmBinary` 初始化 |
| SKP | SketchUp 私有容器（2021+ VFF 为 ZIP 容器；旧版 MFC CArchive） | `openskp@1.11.0`（MIT，纯 JS）`buildInstancedScene(bytes)` + `three`；`extractThumbnail(bytes)` 提供内嵌缩略图兜底 |

### 1.2 目标

- 首版交付 4 个内置官方扩展：`preview-dxf`、`preview-dwg`、`preview-3dm`、`preview-skp`。设置页始终列出这 4 张卡片，包体按需从官方 Release / 官方上游地址下载，默认不安装不启用；用户点击安装即视为选择启用（安装完成后 `enabled: true`），可随时禁用或卸载。
- 未安装时对应后缀保持现有的问号图标兜底卡片，增加“安装预览扩展”操作，绝不把文件正文送进 Markdown 编辑器。
- 扩展运行在与主窗口不同的渲染进程（独立 Session `<webview>`），扩展主线程或 Worker 死循环、WebGL 崩溃、内存超限都不会卡死主窗口关闭和文件切换；宿主切换文件或关闭标签页即可卸载 `<webview>` 释放该进程。
- 安装包经 Ed25519 签名索引验明确保下载包哈希与字节大小；安装原子落盘、失败零残留；禁用或卸载立即切断资源访问。
- 预留后续格式扩展位（GLB/OBJ/STL/3MF/STEP/IFC/PSD/EML/Parquet 等），首版不实现，也不做开放第三方代码市场。

### 1.3 非目标

- 不编辑、不保存、不回写被预览的源文件；不接入 `saveActiveFile`、标注、diff 审阅或快照链路。
- 不做通用第三方插件市场，不复用 Agent `PluginService`（MCP/CLI + Skill），不提供远程任意 JS 市场。
- 不承诺 AutoCAD / Rhino / SketchUp 级工程还原度；SHX 字体近似、天正自定义实体、`3DSOLID`/`MESH` 实体等限制如实提示。

## 2. 与现有体系的关系与运行容器

### 2.1 与 Agent 插件、现有预览解耦

`src/shared/types/plugin.ts` 与 `src/main/services/PluginService.ts` 面向 Agent 工具（MCP/CLI/Skill），不负责 UI 渲染。文件预览扩展使用独立类型 `src/shared/types/previewExtension.ts`、独立 IPC 域 `preview-ext:*` 和设置页“通用”区块。

### 2.2 隔离 `<webview>` + 独立非持久 Session + 独立协议 handler

普通 `<iframe>` 与主窗口共处同一渲染进程，扩展死循环仍会卡死主窗口。因此使用 Electron `<webview>`：

1. **非持久独立分区**：`partition="preview-ext"`（不带 `persist:` 前缀，内存 Session），与登录态共享的 `persist:shared` 完全隔离，不共享 Cookie/缓存。
2. **为 `preview-ext` 单独注册协议 handler（必须）**：`session.protocol.handle()` 是 per-Session 的。现有 `workbench-file` 只在 `session.fromPartition('persist:shared')` 注册（`src/main/index.ts:475-476`），独立分区 `preview-ext` 收不到该 handler；`attachGuestPreloadGuard` 不改写 `partition`。因此需在 `app.whenReady()` 中取 `const previewSession = session.fromPartition('preview-ext')`，在 `previewSession.protocol.handle(WORKBENCH_FILE_SCHEME, handlePreviewExtProtocolRequest)` 上注册一个**只服务 `hostname === 'preview-ext'` 的独立 handler**，其它 host（`local`、`epub`）一律 403。这样预览 Session 上物理不存在工作区文件路由，不依赖请求头判断即可阻断跨 host 读取。
   - 扩展 URL：`workbench-file://preview-ext/<extensionId>/<version>/<file>`。handler 只允许访问当前**已安装且启用**的扩展版本目录；拒绝路径穿越；仅放行扩展 `extension.json.files` 表声明的资源，显式 403 `tools/`；按扩展名设置正确 MIME（`.html→text/html`、`.js/.mjs→text/javascript`、`.wasm→application/wasm`、`.css→text/css`、`.png→image/png` 等），不依赖 `net.fetch(file://)` 的默认 MIME。
   - `workbench-file` 注册不变：`standard: true, secure: true, stream: true, supportFetchAPI: true`，`corsEnabled` 保持 `false`、`bypassCSP` 保持 `false`（同源脚本/Worker/fetch 不需要 CORS；共享 Session 不得开放跨源本地读取）。
   - 扩展页响应的 CSP 头：
     `default-src 'none'; script-src 'self' 'wasm-unsafe-eval'; worker-src 'self'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; font-src 'self' data:; connect-src 'self'; object-src 'none'; base-uri 'none'; form-action 'none'`
     使用 `'self'`（即 `workbench-file://preview-ext`）而不是 scheme 通配，避免加载 local/epub 资源；`connect-src 'self'` 保证同源 `fetch('./rhino3dm.wasm')` 可用且无法访问外网。另外在 `previewSession.webRequest.onBeforeRequest` 取消所有非 `workbench-file://preview-ext/` 请求作为纵深防御。
3. **preload 守卫与专用桥**：现有 `attachGuestPreloadGuard`（`src/main/webviewManager.ts:739`）对所有 webview 强制 `preload=guest.js`、`sandbox: true`、`contextIsolation: true`、`nodeIntegration: false`，继续沿用（不改 `partition`）。`guest.ts` 增加分支：仅当 `location.protocol === 'workbench-file:' && location.hostname === 'preview-ext'` 时通过 `contextBridge` 暴露 `window.__previewBridge`。沙箱 preload 支持 `contextBridge` 与 `ipcRenderer`。
4. **禁止继承浏览器面板 guest 行为**：`mainWindow.webContents` 的 `did-attach-webview` 当前会对所有 webview 调用 `registerWebviewHandlers`（`src/main/webviewManager.ts:1262-1266`），从而挂上外链路由、AI 右键菜单、快捷键转发、可弹窗的 `setWindowOpenHandler`。必须在 `registerWebviewHandlers` 入口判断 `webContents.session === session.fromPartition('preview-ext')` 时走独立的轻量守卫：`setWindowOpenHandler` 一律 `{ action: 'deny' }`、`will-navigate`/`will-redirect` 一律 `preventDefault()`（禁止跳离扩展入口页）、`setPermissionRequestHandler` 全拒、不挂右键菜单与快捷键转发。

### 2.3 消息通道：优先 `<webview>` 原生通道，不经主进程转发

- `guest.ts` 暴露最小桥：

```ts
const isPreviewExtGuest =
  window.location.protocol === 'workbench-file:' && window.location.hostname === 'preview-ext'

if (isPreviewExtGuest) {
  contextBridge.exposeInMainWorld('__previewBridge', {
    onHostMessage: (callback: (payload: unknown) => void) => {
      // 预加载阶段收到的 host 消息先缓冲，页面注册回调后补发，消除 ready/open 竞态
      ...
    },
    sendToHost: (payload: unknown) => {
      ipcRenderer.sendToHost('preview-ext:event', payload)
    }
  })
}
```

- **宿主 → guest**：宿主 React 组件拿到 `<webview>` 元素后直接调用 `webviewEl.send('preview-ext:host-message', payload)`（guest preload 的 `ipcRenderer.on('preview-ext:host-message', ...)` 接收）。加载消息、主题、工具栏命令都走这条通道，主进程不需要维护转发路由。
- **guest → 宿主**：`ipcRenderer.sendToHost('preview-ext:event', payload)`，宿主在 `<webview>` DOM 元素的 `ipc-message` 事件里监听 `event.channel === 'preview-ext:event'`。该通道天然只送达嵌入它的那个 `<webview>`，不可能串到别的预览或主窗口其它页面。每条上行消息带 `loadToken`（宿主每次发 `load` 时生成的新随机串），宿主丢弃 `loadToken` 与当前加载不一致或字段不合法的旧消息，防止切换文件后的迟到异步事件污染当前文件。
- 扩展页面拿不到 `window.api`、`fs`、`ipcRenderer.invoke`，只有 `window.__previewBridge` 两个函数。

### 2.4 `<webview>` 生命周期约束

仓库已有实测经验：`<webview>` 一旦发生 DOM reparent（在容器之间移动）就会被销毁重建。`PreviewExtensionSurface` 必须用稳定 `key` 原地渲染/隐藏或整块重建，不把 `<webview>` 在不同标签容器之间搬运。切换文件优先复用同一个 `<webview>` 并发送新的 `load` 消息；切换扩展 id/版本或重建时旧 `loadToken` 作废，必要时由宿主重挂载。

## 3. 扩展包格式、分发与验签

### 3.1 “内置官方插件”的含义与分发来源

“内置”指官方预置 4 个扩展的元数据与固定入口，设置页始终可见、无需添加第三方源；包体不随主程序安装包分发，用户点击安装时按需下载。下载走现有 GitHub Releases 网络白名单（`allowedApiHosts / allowedAssetHosts`，沿用 OTA 主机限制），扩展资产放在固定 Release tag（如 `preview-extensions`），文件名带版本号。

**信任根为签名索引**：远端 `preview-ext-index.json` 与分离签名 `preview-ext-index.json.sig`（Ed25519，算法与 OTA `src/main/updater/manifest.ts` 一致），验签公钥复用构建注入的 `__MULTIDECK_OTA_BUILD_CONFIG__.publicKeyPem`（dev-test 模式使用本地测试公钥；若运行环境无公钥，返回明确错误“未配置扩展验签公钥”，不跳过验签）。索引包含：

```ts
export interface PreviewExtensionIndex {
  schemaVersion: 1
  generatedAt: string
  packages: Partial<Record<PreviewExtensionPlatform, PreviewExtensionPackageEntry[]>>
  externalTools?: {
    dwgConverter?: {
      id: 'libredwg-win64'
      version: '0.15'
      url: string           // GNU LibreDWG 官方 Release 直链
      sizeBytes: number
      sha256: string        // 钉死的官方 zip 哈希
      homepage: string
      licenseNote: string   // GPL-3.0 + libiconv LGPL-2.1 说明
    }
  }
}

export interface PreviewExtensionPackageEntry {
  id: PreviewExtensionId
  version: string
  minAppVersion: string
  bridgeVersion: 1
  url: string
  sizeBytes: number
  sha256: string
}
```

由于签名索引已承诺 zip 完整 SHA-256，**不再要求包内额外 `SIGNATURE` 文件或二次签名**，避免重复验签与 key 排序规范维护。`extension.json` 仅保留资源白名单和功能声明：

```ts
export interface PreviewExtensionPackageManifest {
  schemaVersion: 1
  id: PreviewExtensionId
  version: string
  minAppVersion: string
  bridgeVersion: 1
  displayName: string
  extensions: string[]          // 首版互不冲突：['.dxf'] / ['.dwg'] / ['.3dm'] / ['.skp']
  downloadSizeBytes: number
  fileSizeLimitBytes: number    // DXF 8MB、DWG 20MB、3DM 256MB、SKP 25MB
  twoD: boolean
  threeD: boolean
  entry: 'index.html'
  files: Record<string, { size: number }>   // 资源白名单（不含 tools/）
}
```

### 3.2 安装目录与状态

安装目录：`<userData>/preview-extensions/<id>/<version>/`，与安装目录分离，主程序 NSIS/DMG 升级不会清空。安装状态持久化于 `electron-store` 键 `preview_extensions_state`：

```ts
export interface PreviewExtensionInstallRecord {
  installedVersion: string
  installedAt: number
  enabled: boolean
  bridgeVersion: 1
  toolsReady?: boolean          // 仅 DWG：官方 dwg2dxf 工具是否已本地解压就绪
}
```

`tools/` 目录放在 `<id>/<version>/tools/win32-x64/`，仅主进程可直接访问，协议 handler 403；DWG 官方工具由主进程单独按官方直链下载解压，流程见 5.2。

### 3.3 安装、更新、卸载与启动对账

**安装流程**（`previewExtensionInstaller.ts`，同 id 互斥）：

1. 校验 id 属于内置 4 个扩展；拉取并验签远端索引（或使用本次会话已验签缓存），取当前平台条目，校验 `minAppVersion` / `bridgeVersion` 兼容。
2. 下载 zip 到 `.tmp/<id>-<uuid>.zip.part`。进度按字节回调，**采用无数据停滞超时**（如 30 秒未收到任何字节则超时失败），不设固定总时长，支持取消并删除 `.part`。下载完成后核对大小与 SHA-256 与签名索引一致，不一致删除并报错。
3. 用 `jszip` 解压到 `.tmp/<id>-<version>-<uuid>/`：
   - 预检与解压**串行逐条** `entry.async('uint8array')`（不 `Promise.all` 并发，防止峰值内存翻倍）；禁止路径穿越（`..`、绝对路径、盘符）、拒绝符号链接条目（可复用 `archiveService.ts:171-185` 的 unix mode 检查与路径规范化思路）；按**实际解压出的 `byteLength`** 累加检查单文件 ≤ 256 MB、总量 ≤ 200 MB（不信任 zip 头声明大小），文件数 ≤ 200。
   - 读取 `extension.json` 校验 schema、id/version 与索引一致；按 `files` 表核对解压出的资源文件大小。无二次签名文件要求。
4. 将临时目录 `rename` 到 `<id>/<version>/`（同名版本已存在且完整则丢弃临时目录复用）；更新 `electron-store` 记录（`enabled: true`）；后台清理同 id 的旧版本目录（失败留待下次启动清理）。
5. 任一步骤失败：清理本次 `.tmp` 目录，保留旧版本和旧记录不变，返回 `{ success: false, error }`。

**更新**：设置页提供“刷新/检查更新”（`preview-ext:refresh-catalog`），远端版本高于本地时卡片显示“更新”按钮，由用户点击安装，不后台静默替换扩展。

**卸载/禁用**：主进程先把内存状态标记为 `disabled/uninstalled`，使协议 handler 立即对该扩展资源返回 403；若有该扩展正在运行的转换子进程，先终止并等待退出（Windows 下运行中的 exe 会锁目录）；通过 `preview-ext:event` 通知渲染进程关闭对应 `<webview>`（尽力而为不强依赖回执）；再 `fs.rm(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 200 })` 删除目录，失败则记为孤儿目录由下次启动清理，最后删除 store 记录。

**启动对账**：应用启动时清理 `.tmp` 残留；逐条核对 store 记录对应目录存在、`extension.json` 的 id/version/bridgeVersion 一致且资源文件齐全，不满足的记录移除并标记 `not_installed`（或 `needs_update`）；启动时也清理超过 24 小时的孤儿版本目录。

**备份边界**：`backupService.ts` 不导出 `preview-extensions` 目录与 `preview_extensions_state`（换机重装即可，不把外部二进制或可执行文件打进备份包）。

## 4. 文件路由与宿主交互

### 4.1 分类保持 `other`，视图层分流

`getFileCategory()` 不新增类别，`.dxf/.dwg/.3dm/.skp` 继续返回 `other`，复用现有防写保护与“不读正文”行为。`WorkbenchFileSurface.tsx` 中当 `activeFileCategory === 'other'` 时，用 `PREVIEW_EXTENSION_BY_FILE_EXT` 匹配扩展名（`previewExtension.ts` 共享常量）：

- 未命中：显示现有 `file_question` 兜底卡片；
- 命中：渲染 `<PreviewExtensionGate>`：
  - `installed && enabled` 且平台/桥版本兼容 → `<PreviewExtensionSurface>`；
  - `not_installed` → `PreviewFallbackState` 卡片（问号图标、标题“预览 .dxf 文件需要安装预览扩展”、简短说明“官方扩展 · 约 X MB · 仅本地解析”、主按钮“安装预览扩展”点击后显示进度与取消、次按钮“用系统默认程序打开”）；装完自动切到预览；
  - `disabled` → 主按钮“启用并预览”；
  - `supportedOnPlatform === false`（首版非 Windows x64 的 DWG）→ 不显示安装按钮，文字说明当前系统暂不支持 + “用系统默认程序打开”；
  - 安装/加载/解析错误 → 简短原因 + “重试” + “用系统默认程序打开”。

`PreviewFallbackState`（`WorkbenchPreviewChrome.tsx`）增加可选 `secondaryActionLabel/secondaryAction`。压缩包内嵌预览（`WorkbenchArchivePreview`）首版不支持扩展，避免跨层解压大量临时文件。

### 4.2 数据流与主进程职责

渲染层调用 `window.api.previewExt.prepareFile({ workspaceRoot, relativePath, extensionId })`，主进程 `preview-ext:prepare-file` 完成全部校验并返回文件字节：

1. 校验 `event.sender === getMainWindow()?.webContents`（仅受信主窗口可调用扩展 IPC）。
2. 先调 `assertWorkspaceAccessible(workspaceRoot)`（`src/main/services/workbenchService.ts:1001`，检查已注册/已授权；**注意 `assertSafePath` 只做路径逃逸检查、不查授权，不能单独用它当授权门控**），再调 `assertSafePath(workspaceRoot, relativePath)`，`stat` 确认为普通文件。
3. 校验扩展 `extensionId` 已安装、启用、平台兼容，且目标文件扩展名在 `extension.json.extensions` 内；校验文件大小 ≤ `fileSizeLimitBytes`，超限返回 `FILE_TOO_LARGE`。
4. 主进程读取文件字节（返回 `Uint8Array`，不转 base64）。
   - DWG 额外执行 5.2 的转换（或若尚未下载官方工具，返回 `{ needsConverter: true, converter: { downloadSizeBytes, licenseNote } }`，由宿主弹出下载确认后调 `preview-ext:download-dwg-converter`）。
5. 返回 `{ data: { bytes: Uint8Array; fileName: string; extensionId: string; size: number; mtime: number; convertedFromDwg?: boolean; warnings?: string[] } }`。

宿主拿到字节后通过 `<webview>.send('preview-ext:host-message', { type: 'load', loadToken, fileName, data: bytes, theme })` 交给 guest；guest 的 `__previewBridge` 在页面注册回调前缓冲消息，消除 `ready` 与 `open` 时序竞态。扩展 Worker 解析完把进度/图层/统计/错误通过 `sendToHost('preview-ext:event', payload)` 发给所属 `<webview>` 的 `ipc-message`，宿主按 `loadToken` 校验后更新 React 状态与工具栏。主进程不中转 guest 上行消息。

**工具调用的非经 guest 操作**：“用系统默认程序打开”直接沿用已有工作台 store 的 `openInSystem(activeFilePath)`；安装/卸载/刷新目录走 `preview-ext:*` handle（带主窗口 sender 校验）。

### 4.3 工具栏与加载提示

- 工具栏（2D 正视 / 3D 俯视 / 等轴测 / 重置视图 / 线框与面片切换 / 图层显隐下拉 / 用系统默认程序打开）放在宿主 React 的 `PreviewHeader` 区域，不放在扩展内部，风格统一且不受扩展样式影响。图层列表由 guest 通过 `loaded` 事件回传 `{ name, visible, color }[]`，宿主渲染成原生下拉；下拉经 React portal 挂到 `document.body`，以固定定位浮层呈现，避免被 `<webview>` 的独立合成层遮挡。
- 加载与解析期间宿主显示轻量状态条与进度条：读取/转换阶段显示阶段文案（如“正在准备 DWG 预览…”）与不确定进度条，同时按秒显示已用时间；解析阶段由 Worker 上报真实百分比（DXF/3DM/SKP 几何整理；SKP 使用 openskp 的 `onProgress` 阶段回调）并显示确定进度条。为单次加载设置一个**界面提示超时**（默认 20 秒）：超时后不自动杀进程，只在状态文案后追加“加载较慢，请稍候…”与已用秒数，不提供额外操作按钮；用户可切换文件或关闭标签页结束预览。
- **不实现心跳状态机**（避免隐藏标签后台节流误报、Worker 死循环与主线程死循环语义混淆）。结束预览依靠卸载 `<webview>` DOM 节点（Electron 会销毁对应 guest WebContents 及其 Worker），不调用不存在的 `WebContents.close()`。
- **3D 导航**：沿用 `OrbitControls`（左键旋转、右键平移、中键推拉、滚轮缩放）；未选中对象时滚轮朝光标位置缩放（`zoomToCursor`），与 Rhino/Blender 的 Zoom to Mouse 一致。3DM/SKP Worker 随 loaded 消息下发对象 AABB 拾取盒（`picks`，每 6 个 float 一个对象，超量按包围盒尺寸截断）；单击对象将其设为目标点（旋转与缩放围绕对象中心，并显示蓝色包围盒轮廓），双击执行 Frame Selected 聚焦该对象；单击空白或 Esc 清除选择并恢复模型中心与朝光标缩放；视角预设围绕当前目标点；重置视图清除选择。DXF 为 2D 模式不提供对象拾取。
- 监听 `<webview>` 的 `render-process-gone`、`did-fail-load` 显示错误卡片与“重试 / 用系统默认程序打开”。注意 `forcefullyCrashRenderer()` 可能连带同一渲染进程中的其它 guest，不作为首版常规手段；首版依靠卸载单个 `<webview>` 节点回收。

## 5. 四个首版扩展的详细实现

### 5.1 `preview-dxf`

- 依赖：`dxf-parser@1.1.2`（MIT）+ `three`（MIT，`OrbitControls`）。
- Worker（`parser.worker.js`，单文件 classic worker）：
  - 二进制 DXF 首版不支持（检测 `AutoCAD Binary DXF` 标识后提示）；检测 `dxf.tables.layer`、`dxf.blocks`、`dxf.entities`。
  - 图元：`LINE` / `LWPOLYLINE`（含 `bulge` 凸度圆弧离散、闭合标志）/ `POLYLINE`（3D `is3dPolyline`）/ `CIRCLE` / `ARC` / `ELLIPSE` / `SPLINE`（采样折线）/ `3DFACE`（注意 `dxf-parser` 三点面会多出一个空 `{}` 顶点，需过滤）/ `SOLID` / `INSERT`（位置、旋转、缩放矩阵递归展开，深度 ≤ 16、实例总数 ≤ 10 万，超出截断进 `warnings`）/ `TEXT`、`MTEXT`（2D 模式用 Canvas 纹理 Sprite 显示，最多 500 条；3D 模式默认关文字保证流畅）。
  - `HATCH` 与 `DIMENSION` 不在 `dxf-parser` 支持范围，按统计 warning 提示；检测到 `3DSOLID`/`MESH` 类实体时提示“部分三维实体未展开，仅显示线框与可解析面片”。
  - 包围盒遍历实际顶点计算，忽略 NaN/Infinity 与绝对值 > `1e15` 的异常坐标（实测多份 DXF 的 `$EXTMIN` 为 `±1e20` 默认值，不可信），对角线为 0 时用默认半径 1。
- 渲染：2D 模式正交相机俯视 XY（禁用旋转，仅平移缩放）；3D 模式正交/透视轨道旋转与“俯视 / 前视 / 右视 / 等轴测”预设；面片双面材质 + 平行光，线框用 `polygonOffset` 防深度闪烁，正交相机近远裁剪面按模型半径放宽以避免大坐标模型被裁掉；图层色优先 `ByLayer`。DXF/DWG 画布固定使用深色 CAD 工作区配色（不随应用明/暗主题切换），ACI 7 映射为亮色线条。
- 上限：`fileSizeLimitBytes = 8 MB`，Worker 内单行 > 5 MB 或实体数超限时报错退出，避免极端文件拖垮 guest。

### 5.2 `preview-dwg`

DWG 包自带与 DXF 相同的渲染/解析文件（独立打包，互不依赖）。前置转换在主进程完成。

**转换器获取与合规（不分发 GPL 二进制）**

- 使用 GNU LibreDWG 官方 GitHub Release `0.15` 的 `libredwg-0.15-win64.zip`（实测 12.58 MB）。**MultiDeck 官方签名扩展 zip 中只包含纯 JS 渲染文件，不重打包/不镜像 GPL 或 libiconv 二进制**。
- 首次需要查看 DWG 时，主进程从索引 `externalTools.dwgConverter.url` 的 GNU LibreDWG 官方 Release 直链下载**未修改的官方原始 zip**，先核对索引中钉死的 SHA-256（实测当前 `libredwg-0.15-win64.zip` 的 SHA-256 为 `D1470A554DF855D6ADC6423E6E6DC564FF1AC64506D552C34816CE6B454E23DA`，发布时在签名索引中钉死；若上游改包导致哈希不符则拒绝并提示等待扩展更新），下载 UI 在开始前展示简短确认：说明将下载 GNU LibreDWG（GPL-3.0，约 12.6 MB，另含 libiconv LGPL-2.1 组件）并附官方项目链接与许可证说明，由用户确认后下载。
- 下载完成后本地用 JSZip 只提取 `dwg2dxf.exe`、`libredwg-0.dll`、`libiconv-2.dll`、`libpcre2-16-0.dll`、`libpcre2-8-0.dll`（实测 5 文件即可完成转换，合计解压约 46.4 MB），以及包内自带 LICENSE / 版权文本到 `<id>/<version>/tools/win32-x64/`；同样执行 zip 路径安全检查；写入 `toolsReady: true`。原 zip 可缓存或删除，不影响重装。
- 因为 MultiDeck 没有 convey GPL/LGPL 二进制（用户直接从上游获取，MultiDeck 仅本地提取并调用），主程序与扩展 JS 分发不受 GPL 传染；若后续要自托管镜像，必须在同一 Release 同时原样镜像官方 zip 与对应源码包（含 libiconv 源码）并持续维护获取链接（GPLv3 §6(d) 义务），首版不采用此路线。
- 平台范围：官方 Release 只提供 win32/win64 zip，无 macOS 二进制。首版 `preview-dwg` 仅 `win32-x64` 可用，其它平台 `supportedOnPlatform: false`（不展示安装按钮）。

**转换实现（`dwgConvertService.ts`）**

- `preview-ext:prepare-file` 对 `.dwg` 先确认 `toolsReady`，未就绪返回 `needsConverter` 让宿主提示下载。转换输入输出都在 `<userData>/preview-extensions-cache/dwg/<hash>/` 下（`<hash>` = 文件规范化路径+size+mtimeMs+converter版本），**绝不写回用户工作区**；缓存总上限 500 MB，LRU 淘汰最久未访问目录；应用退出时杀掉活动转换进程。
- 调用：`spawn(exePath, ['-y', '--as', 'r2000', '-o', outDxfPath, inputDwgPath], { shell: false, windowsHide: true, cwd: workDir })`；参数数组直传，不经 shell。超时 30 秒时先 `child.kill()`，2 秒未退出则 Windows 下 `taskkill /pid <pid> /T /F` 兜底；stderr 环形保留尾部 64 KB 防内存膨胀。
- **必须使用 `--as r2000`（或 r2010/r2013）**：实测默认参数输出的 DXF 在 `THUMBNAILIMAGE` 段含空 `310` hex 组码，触发 `dxf-parser` 报 `Unexpected end of input: EOF group not read`（9.12 MB 产物解析失败）；加 `--as r2000` 后实测转换 < 2 秒、产物 8.14 MB、`dxf-parser` 193 ms 解析出 4746 个实体 + 205 个块。解析失败时自动重试 `--as r12` 并提示降级。
- 成功判定：不能只看退出码（非致命 warning 时可能非 0，例如实测天正 `TCH_WALL`/`TCH_OPENING` 输出 `Unhandled Class entity` 但仍写出完整 DXF）；检查输出文件存在、大于 1 KB 且尾部 4 KB 内含 `EOF` 组码，否则报错并附 stderr 尾部诊断。实测中文路径（`共享文件`）可正常读写，仅控制台回显 stdout 有代码页乱码，不直接展示乱码路径。
- 还原度：定位为“本地快速查看 CAD 线稿布局”；天正自定义代理对象、部分填充（HATCH）、属性文字（ATTRIB）不保证完整，DWG 扩展卡片标 `Beta` 并附简短说明“部分建筑自定义图元可能不完整”，始终提供“用系统默认程序打开”。

### 5.3 `preview-3dm`

- 依赖锁定 `rhino3dm@9.2.0`（MIT）+ `three`。扩展只需 `rhino3dm.module.js` 与 wasm32 `rhino3dm.wasm`（实测 3,748,664 字节，约 3.58 MiB），打包后 zip 预计约 2 MB 左右；不要带 `wasm64/` 目录（体积翻倍且首版无超大模型需求）。卡片展示体积以构建产物实测为准。
- **按 9.x API 实现**（8.x 的 `doc.objects()`/`doc.layers()` 在 9.x 已改为属性，写成方法调用会抛 `TypeError`）：
  - Worker 内 `fetch` 同源 `rhino3dm.wasm` 得到 `ArrayBuffer`，以 `rhino3dm({ wasmBinary })` 初始化（不依赖 `locateFile` 路径推断）。
  - `const file = rhino.File3dm.fromByteArray(buffer)`；遍历 `file.objects`（属性，可迭代或 `.count`/`.get(i)`）与 `for (const layer of file.layers)` / `file.layers.findIndex(layerIndex)`；图层颜色从 `doc.materials` / 图层索引获取。
  - Brep 没有 `getMesh`，渲染网格按面缓存：用 `BrepFace.getMesh(rhino.MeshType.Render) ?? …Any` 逐面提取并合并；无缓存网格的 Brep 至少用 `BrepEdge.pointAt` 采样边线兜底，并保留边线作为线稿（`rhino3dm` 中**不存在** `Mesh.createFromBrep`）。注意 Brep 同样带 `vertices/faces` 表，必须先于 Mesh 分支识别，否则会被误判为网格而整体跳过。Extrusion 用 `geometry.getMesh(MeshType.Render) ?? …Any` 取已存网格。Mesh 直接读顶点/面索引。Curve 采样为 `LineSegments`。`InstanceReference` 递归应用 `xform`（深度与实例数上限同 DXF）。
  - 颜色与着色：Rhino 默认图层色为纯黑、也常见纯白图层，二者按自适应色处理（浅/深主题分别映射中性灰面与深/浅线色），其余图层沿用图层色；网格使用 `MeshStandardMaterial` + 半球光/主方向光/补光（光源只创建一次并按模型中心与半径布置），保留受光明暗层次，避免整模发黑或白底隐身。取景使用稳健包围盒（按对象包围盒到中位中心的距离剔除孤立离群对象参与取景，仍正常渲染），避免个别 16 万坐标外的场地参照对象把相机拉远、主体缩成一个点。
  - 材质：读取 `file.materials` 的 `diffuseColor` / `shine` / `transparency`，对象 `materialIndex >= 0` 时使用对应材质颜色、粗糙度与透明度；同一图层内按材质拆成多个 `WorkerMeshPart` 传给渲染壳分别建材质与网格。未赋材质的对象回退图层色（黑/白图层自适应）。贴图（bitmap texture）暂不复原，样本材质均无贴图。
  - 对 embind 返回的临时 WASM 对象（`File3dm`、`Mesh` 等）在提取完几何后用 `.delete()` 释放，防止 WASM 堆泄漏；几何数组通过 transferable `ArrayBuffer` 传回主线程建 `BufferGeometry`。
- 上限：`fileSizeLimitBytes = 256 MB` 作为读取内存的硬保护（NURBS 模型体积远大于等价网格：65.31 MB 的 `Hurva_1968_full.3dm` 仅 48,056 三角面；实测纯 Brep 复制件 136 MB/77,630 面约 4 秒出图、204 MB/144,168 面可完整打开；真实 `小学改造渲染.3dm` 160.69 MB/2,350,672 三角面约 38 秒完整出图）。真正的复杂度约束是三角面预算 800 万（`Float32Builder` 流式累加，避免 number[] 峰值），超出才截断并提示；文件大小只在超过 256 MB 时拒绝。

### 5.4 `preview-skp`

- 依赖锁定 `openskp@1.11.0`（MIT，纯 JS，依赖 `fflate`/`earcut`/`flatbuffers`，顶层无 Node 依赖，可打包进浏览器 Worker）+ `three`。
- **浏览器模式禁止使用 `SkpFile.open(path)`**（内部检测 `process.versions.node` 并直接抛错）。Worker 统一用传字节的 API：`buildInstancedScene(bytes, options)`（首选，保留实例化）或 `buildScene(bytes)`（回退）、`extractThumbnail(bytes)`。
- **缩略图兜底使用官方 `extractThumbnail(bytes)`**，不自研裸扫 PNG 签名：VFF（2021+）是 ZIP 压缩容器，PNG 在 `meta/model_thumbnail.png` 等条目里压缩存储，裸扫签名必然找不到；旧版 MFC 内嵌 PNG 无名称区分，裸扫会把材质贴图误当缩略图。`extractThumbnail(bytes)` 只读容器元数据、不做几何解析，返回 `{ data, mimeType, width, height, source } | null`（可能为 PNG 或 JPEG）。
  - Worker 加载后**优先**调用 `extractThumbnail(bytes)`（try/catch，处理 `SkpParseError`），成功即通过 `sendToHost` 发 `{ type: 'thumbnail', mimeType, data: ArrayBuffer }`，宿主用 `Blob URL` 显示；随后再执行完整几何解析，失败或超限时保留缩略图并标注“当前显示内嵌预览图”。`extractThumbnail` 返回 null 时显示普通失败卡片。
- **`buildInstancedScene` 坐标与矩阵语义**：输出已经转换为米制、glTF Y-up（不要按 SketchUp Z-up 英寸处理）；`LocalPrimitive.positions` 是相对 `InstancedMeshResource.origin` 的局部坐标；`InstancedNode.matrix` 为 16 元素列主序、相对父节点的矩阵，必须沿组件树逐级组合父矩阵（用 Three 父子 `Group/Object3D` 层级或矩阵乘链）并叠加 `origin` 偏移，不能平铺直接设一次局部矩阵。
- 内存与上限：`openskp` 官方提示 V8 对象开销使内存显著放大（113 MB SKP 可达 8–16 GB 堆），首版 `fileSizeLimitBytes` 定为 **25 MB**，另设三角面数上限；超限直接回缩略图提示，避免 guest OOM。首版材质用纯色漫反射（取颜色），不做纹理 UV 链。
- **发布前门禁**：本机目前没有 `.skp` 真实样本，发布前必须取得 SketchUp 2021+ VFF 与旧版 2017 MFC 真实模型完成几何与缩略图验收；若拿不到真实样本，SKP 卡片不得直接标为正式可用（可先隐藏或标注实验状态，经用户确认后再上线）。

## 6. 其它常用“小众格式”后续扩展候选（首版不做）

| 格式 | 典型场景 | 解析方案 | 许可证 / 大小 | 建议 |
| --- | --- | --- | --- | --- |
| **GLB / glTF / OBJ + MTL** | 通用 3D 模型交换 | Three.js 官方 `GLTFLoader`、`OBJLoader`、`MTLLoader` | MIT / 复用 three | 第一批首选，可合并为“通用 3D 预览”扩展 |
| **STL / 3MF** | 3D 打印、切片预览 | Three.js `STLLoader`、`3MFLoader`（自带材质与纹理，无需手解 XML） | MIT / 极小 | 第一批并入“通用 3D 预览”；STL 非索引三角形内存放大明显，加三角面上限 |
| **FBX / DAE / 3DS** | 游戏美术、建筑动画 | Three.js `FBXLoader`（依赖 `fflate`）/ `ColladaLoader` / `TDSLoader` | MIT / 纯 JS | 第一批可并入“通用 3D 预览”，老版本 FBX 标 Beta |
| **STEP / STP / IGES** | 机械工程交换格式 | `occt-import-js`（OpenCascade WASM） | LGPL-2.1 / 解压约 11.6 MB | 第二批；**OCCT 静态链接进单个 WASM，LGPL-2.1 的用户可替换/重链接要求在 WASM 场景需专门评估**，不能简单按动态链接处理 |
| **IFC**（BIM） | 建筑信息模型审查 | `web-ifc` WASM 或 ThatOpen Components | MPL-2.0 / 解压约 25.9 MB | 第三批；文件大、实例化计算重，独立 BIM 扩展 |
| **PSD / PSB** | Photoshop 分层稿预览 | `ag-psd`（纯 JS，合成图 + 图层列表） | MIT / 解压约 4.9 MB | 第二批，价值高易实现 |
| **PDF 兼容 `.ai`** | Illustrator 文件快速看 | 复用现有 `WorkbenchPdfPreview` | 零新增依赖 | 低成本小任务；现代 PDF 兼容版开头为 `%PDF`，老式 EPS 外壳版需扫描前 1KB 是否含 `%PDF`，并需在 `WorkbenchFileSurface` 为 `.ai` 增加路由分支（当前归 `other`） |
| **EML / MSG** | 归档邮件查看 | `postal-mime`（EML，MIT-0，1.18 MB）；MSG 另评估 | 纯 JS | 第二批；邮件 HTML 必须严格净化沙箱展示并禁远程图片追踪 |
| **Parquet** | 数据分析、AI 数据集 | `hyparquet`（纯 JS） | MIT / 解压约 0.32 MB | 第二批极轻量，表格分页展示 |
| **SHP**（GIS） | 规划测绘矢量 | `shpjs`（MIT，0.68 MB） | 纯 JS | 第三批；需同时读取 `.dbf/.shx` 伴随文件 |
| **PLT / HPGL** | 老绘图仪矢量输出 | 文本指令自解析 | 自研 | 可做未来 DXF 扩展附带格式 |
| **DWF / DWFx、XCF/KRA** | 发布包 / GIMP 工程 | 生态差或专有 | 复杂 | 不建议优先 |

## 7. IPC、Preload 与主进程服务设计

### 7.1 文件清单

| 层 | 新增 | 修改 | 职责 |
| --- | --- | --- | --- |
| Shared | `src/shared/types/previewExtension.ts` | `src/shared/types/workbench.ts`（仅注释说明 `other` 可走扩展） | 类型、IPC 契约、扩展名路由映射常量 |
| Main | `src/main/services/previewExt/previewExtensionCatalog.ts`<br>`previewExtensionInstaller.ts`<br>`previewExtensionService.ts`<br>`dwgConvertService.ts`<br>`previewExtProtocol.ts`（预览专用 `workbench-file` handler） | `src/main/index.ts`（`preview-ext` 分区单独注册协议 handler；退出时终止转换进程）<br>`src/preload/guest.ts`（导入 `contextBridge`，仅 `preview-ext` 来源暴露 `__previewBridge`）<br>`src/main/webviewManager.ts`（`registerWebviewHandlers` 对 `preview-ext` 分区走独立严格守卫：deny 弹窗、拦截导航、权限全拒、不挂右键菜单/快捷键；不改 `attachGuestPreloadGuard` 的 preload 覆盖） | 下载验签、原子安装、状态机、文件读取授权与字节返回、DWG 转换与缓存、协议服务 |
| IPC | `src/main/ipc/previewExtension.ts` | `src/main/ipc/context.ts`（注入 `previewExtensionService`）<br>`src/main/ipcHandlers.ts`（实例化并注册） | 通道族 `preview-ext:*`，不跨域 import |
| Preload | `src/preload/domains/previewExtension.ts` | `src/preload/index.ts`（汇总 `api.previewExt`） | `index.d.ts` / `env.d.ts` 由 `API = typeof api` 自动派生，核对但不手写重复接口 |
| Renderer | `src/renderer/src/components/settings/PreviewExtensionsSettings.tsx`<br>`src/renderer/src/components/workbench/preview-ext/PreviewExtensionGate.tsx`<br>`src/renderer/src/components/workbench/preview-ext/PreviewExtensionSurface.tsx` | `WorkbenchFileSurface.tsx`（`other` 分支接 Gate）<br>`WorkbenchPreviewChrome.tsx`（`PreviewFallbackState` 增加可选次按钮）<br>`SettingsPage.tsx`（通用页插入 `<section><SectionHeader icon="extension" title="文件预览扩展" /></section>`） | 设置卡片、兜底安装卡片、`<webview>` 宿主与工具栏、事件订阅清理 |
| 扩展构建 | `extensions/preview-shared/`（内部共享 Three 渲染壳与几何纯函数）<br>`extensions/preview-{dxf,dwg,3dm,skp}/`<br>`scripts/build-preview-extensions.mjs`<br>`scripts/download-dwg-official.mjs`（发布时拉取官方 zip 计算/校验哈希，不重打包） | 根 `package.json`：新增 `build:preview-extensions`；将 `three`、`dxf-parser`、`rhino3dm@9.2.0`、`openskp@1.11.0` 放入 `devDependencies` | `electron-builder.yml` 的 `files` 只收 `out/` 等，扩展源码与 devDependencies 不会进主程序包；`extensions/*` 不是 pnpm workspace 子包（`pnpm-workspace.yaml` 无 `packages` 字段）。用独立 Vite/esbuild 构建单文件 IIFE 的 `renderer.js` 与 classic `parser.worker.js` |

### 7.2 主进程服务与生命周期

- `previewExtensionService` 维护安装记录、运行时状态（`not_installed / installing / installed(enabled) / error / needs_update`）、下载与转换任务表、事件广播（`preview-ext:event` 发给主窗口：安装进度、状态变化、卸载通知）。
- `dwgConvertService` 维护 `Map<fileHash, Promise<Buffer>>` 去重与 LRU 目录缓存，跟踪活动子进程；应用退出或卸载对应扩展时 kill 活动进程；启动时清理超过 24 小时的孤儿缓存与 `.tmp`。
- 不维护 guest `webContentsId → session` 表：文件字节由 `prepareFile` 返回给宿主受信窗口，宿主用 `<webview>.send` 发给自己的 guest；guest 上行仅 `sendToHost` 给它所属 `<webview>`。

### 7.3 IPC 通道（全部经 `previewExtension.ts` 注册，返回 `{ success, data?, error? }`）

| 通道 | 调用方校验 | 参数 → 返回 `data` | 用途 |
| --- | --- | --- | --- |
| `preview-ext:list` | 主窗口 | 无 → `{ items, catalog: { updatedAt, error? } }` | 设置页与 Gate 共用 |
| `preview-ext:refresh-catalog` | 主窗口 | 无 → `{ items, catalog }` | 刷新远端签名索引、检查新版本 |
| `preview-ext:install` | 主窗口 | `{ id }` → `{ id, version }` | 下载、验签哈希、解压安装；进度走事件 |
| `preview-ext:cancel-install` | 主窗口 | `{ id }` → `{ cancelled }` | 取消下载/校验并清临时目录 |
| `preview-ext:set-enabled` | 主窗口 | `{ id, enabled }` → `{ enabled }` | 启用/禁用；禁用时广播事件让宿主关闭对应预览 |
| `preview-ext:uninstall` | 主窗口 | `{ id }` → `{ uninstalled }` | 停协议服务→杀转换进程→广播关闭→删目录 |
| `preview-ext:download-dwg-converter` | 主窗口 | `{ id: 'preview-dwg' }` → `{ ready }` | 下载官方 LibreDWG zip、校验固定哈希、本地提取 5 文件到 `tools/`；进度走事件 |
| `preview-ext:prepare-file` | 主窗口 | `{ workspaceRoot, relativePath, extensionId }` → `{ bytes, fileName, extensionId, size, mtime, convertedFromDwg?, warnings?, needsConverter? }` | 工作区授权、路径安全、扩展/大小校验、DWG 转换、返回字节 |
| `preview-ext:open-in-system` | 主窗口 | `{ workspaceRoot, relativePath }` → `{ opened }` | `assertWorkspaceAccessible + assertSafePath` 后调 `shell.openPath`（或直接复用现有 store `openInSystem`，实现时二选一避免重复） |

事件订阅：`previewExt.onEvent(callback)` 返回取消函数；渲染层用于刷新列表、进度条、卸载即关闭对应 `<webview>`。工具栏与 guest 通信完全走 `<webview>.send` 与 `sendToHost`，不再设主进程转发通道。

## 8. 安全审查清单

1. **进程与 Session 隔离**：`<webview partition="preview-ext">` 非持久 Session；沿用 `attachGuestPreloadGuard`（sandbox/contextIsolation/preload=guest.js）；`registerWebviewHandlers` 排除该分区并走独立严格守卫；`previewSession` 单独注册只服务 `preview-ext` host 的协议 handler，不存在 local/epub 路由。
2. **最小桥接面**：`guest.ts` 仅对 `workbench-file://preview-ext` 暴露 `__previewBridge`（`onHostMessage` 带预加载缓冲 + `sendToHost`），不暴露通用 IPC invoke 或 `ipcRenderer`。
3. **CSP 与网络**：扩展响应 CSP `'self'` 限定同源脚本/Worker/WASM，`connect-src 'self'` 禁止外网，`object-src 'none'`；`previewSession.webRequest.onBeforeRequest` 取消任何非 `workbench-file://preview-ext/` 请求；`corsEnabled=false`、`bypassCSP=false` 不变。
4. **下载与解压**：签名索引（Ed25519）→ zip SHA-256 与大小校验 → 路径/符号链接检查 → 串行解压按真实字节数限制（单文件 ≤256MB、总 ≤200MB、数量 ≤200）。DWG 官方 zip 同样核对固定哈希。
5. **外部进程**：只运行 `tools/` 下固定 `dwg2dxf.exe`，`shell: false` 参数数组，30s 超时杀进程，输出只写 `<userData>` 缓存目录，不信任 stderr/退出码，检查 DXF 尾部 `EOF`。
6. **工作区读取授权**：`preview-ext:prepare-file` 必须用 `assertWorkspaceAccessible(workspaceRoot)`（**不是**仅 `assertSafePath`）+ `assertSafePath`，并校验 `event.sender === getMainWindow()?.webContents`、扩展已安装/启用、文件扩展名与扩展匹配、大小上限。
7. **消息防混淆**：宿主丢弃 `loadToken` 不匹配或字段不合法的上行消息；`warnings` 限条数和单条长度；宿主事件/状态全部按 `loadToken` 键控，切换文件后旧事件自动失效。
8. **渲染安全**：图层名/DXF 文字用 Canvas `fillText` 或 React 文本节点渲染，不拼 `innerHTML`；SKP 缩略图仅接受 `extractThumbnail` 返回的 PNG/JPEG 字节并以对应 MIME 的 Blob 展示，不接受 SVG/HTML。
9. **文件写保护**：全部只读；`workbenchService.writeFile` 对 `category === 'other'` 的拒写保持不变。

## 9. 测试、验证与发布计划

### 9.1 自动化测试（沿用 `vitest.config.markdown.ts`，其 include 已含 `src/main/services/**/*.test.ts`）

- `previewExtensionInstaller.test.ts`：mock electron `app.getPath` 与假下载器、测试 Ed25519 密钥对。覆盖签名篡改、zip SHA-256 不符、包内 id/version 与索引不符、zip slip、符号链接条目、真实解压字节超限、文件数超限、失败时 `.tmp` 清理与旧版本保留、卸载后 store 清理。
- `dwgConvertService.test.ts`：注入假 `spawn`：超时 kill、退出码非 0 但尾部含 `EOF` 判成功、缺 `EOF` 报错、缓存命中不重复 spawn、LRU 淘汰。
- `previewExtGeometry.test.ts`（纯函数放共享模块供 Worker 引用）：`$EXTMIN=1e20` 忽略并自算包围盒、`3DFACE` 空 `{}` 顶点过滤、`INSERT` 自引用深度截断、ACI 7 明暗映射、SKP 缩略图数据校验。

### 9.2 本机真实样本桌面验收（`pnpm run dev` 下触发）

| 样本 | 路径 | 预期 |
| --- | --- | --- |
| DXF 平面图 | `D:\Project\masters-thesis\deliverables\platform-dev\blocks\20例分块.dxf`（777 实体、140 TEXT、多图层） | 秒开，线稿/文字正常，图层开关有效，明暗背景自适应 |
| DXF 室内图 | `...\06_cad_prototype_v1\plans\LIVING-S.dxf`（含 `INSERT`） | 块引用矩阵正确，无递归错误 |
| DWG | `C:\Users\DMX\Desktop\共享文件\9#10#1220.dwg` 与 `9#10#1221.dwg`（1.6–1.78 MB，中文路径，天正 `TCH_*`） | 首次下载官方工具校验哈希通过、< 3 秒转换出图、无控制台窗口闪现；显示 `Beta` 与兼容性说明；第二次命中缓存秒开；预览期间主窗口关闭立即生效 |
| 3DM | `Hurva_1968.3dm`（1.79 MB 网格版）、`Hurva_1968_full.3dm`（65.31 MB NURBS Brep 版）、`小学改造渲染.3dm`（160.69 MB，17,780 对象）、`海边教堂.3dm`、合成的 136/204 MB 纯 Brep 复制件 | 1.79 MB 按材质着色（Concrete/Stone/Bronze）并正常旋转（48,162 三角面）；65.31 MB NURBS 版 48,056 三角面约 6 秒；160.69 MB 模型 2,350,672 三角面约 38 秒且取景居中；204 MB 模型 144,168 三角面正常打开；教堂 Brep 屋顶/墙体完整显示；全程显示解析百分比与耗时 |
| SKP | `场地.skp`（19.81 MB 真实样本，4,243,431 三角面、92 图层） | 约 3 秒完整渲染，不触发 800 万面截断；状态依次显示解析 SketchUp 模型、构建场景、整理几何百分比 |
| SKP | 需先取得 SketchUp 2021+ VFF 与旧版 2017 各一份真实 `.skp`（当前本机无样本） | 正常模型 3D 渲染；损坏/超限模型正确显示 `extractThumbnail` 内嵌图并标注；无样本不发布 SKP 正式卡 |
| 卡死压力 | 测试构建中分别注入 Worker `while(true){}` 与 guest 主线程 `while(true){}` | 两种场景主窗口切换文件、打开设置、关闭窗口均正常；切换文件卸载 `<webview>` 后可恢复，无残留 |
| 安全负向 | 未签名索引/篡改 zip/路径穿越包/预览内 `fetch('https://...')` 与访问 `workbench-file://local/...` | 安装拒绝且无残留；外网与 local 读取被 CSP/请求拦截/Session 路由阻断 |

### 9.3 实施里程碑

1. **M1 框架 + DXF**：签名索引、下载/安装/卸载、设置页 4 卡片、Gate 一键安装、`preview-ext` 独立 Session 协议与 CSP、`guest.ts` 窄桥、独立 guest 严格守卫、DXF Worker 解析与 2D/3D 渲染、明暗主题和文字标签。
2. **M2 3DM，随后 SKP**：先接 `rhino3dm@9.2.0`（官方 MIT、已有真实 1.79 MB 样本验证；修正 9.x API 与内存释放）；SKP 接入 `openskp@1.11.0`、`extractThumbnail` 与 `buildInstancedScene`，**拿到 VFF 2021+ 与 MFC 2017 真实样本并跑通后才允许标为正式可用**，否则经用户确认首版暂不上架 SKP 或标实验性。
3. **M3 DWG**：官方 LibreDWG zip 直链下载 + 固定哈希校验 + 本地提取 `tools/` + 用户许可确认弹窗 + `DwgConvertService` 缓存/超时/版本参数 `--as r2000` + Beta 标注；完成中文路径、天正实体与主窗口并行关闭验收。
4. **首版发布前回归**：旧版主程序升级到新版后行为不变（不安装任何扩展时所有原预览与兜底完全一致）→ 逐一点击安装/禁用/卸载 4 个扩展 → DWG 官方 zip 弱网（停滞超时+取消+重试）→ 主窗口关闭与进程清理。

## 10. 风险与决策汇总

| 风险/决策 | 结论 | 缓解 |
| --- | --- | --- |
| 进程隔离与窗口关闭 | 扩展在独立 Session `<webview>`；不使用 iframe 防同进程卡死 | 独立 `preview-ext` 协议 handler + CSP `'self'`；卸载 `<webview>` 节点释放预览进程；测试覆盖 guest 主线程与 Worker 死循环 |
| 跨 host 读取工作区文件 | preview Session handler 只服务 `preview-ext` host，local/epub 路由物理不存在 | 额外 CSP `connect-src 'self'` 与 `webRequest` 拦截非本扩展请求 |
| `workbench-file` 分区失效 | 协议 handler 是 per-Session，必须为 `preview-ext` 单独注册 | 在 `app.whenReady` 与 `persist:shared` 分开注册两个独立 handler |
| DWG 的 GPL-3.0 / libiconv | 主程序不链接、不重打包分发 GPL 二进制；直接从 GNU LibreDWG 官方 Release 下载原 zip 并校验钉死哈希 | `tools/` 仅主进程调用；下载前展示许可与官方链接；若未来自托管镜像须同步镜像对应源码并维护（不采用） |
| DWG 默认输出解析失败 | 实测 `THUMBNAILIMAGE` 空 `310` 触发 `dxf-parser` EOF | 固定 `--as r2000`，失败回退 `--as r12` |
| 天正 `TCH_WALL` 等自定义实体丢失 | LibreDWG 免费工具链还原有限 | 定位线稿预览、标 Beta、如实提示、保留系统程序打开 |
| `rhino3dm` API 变更 | 9.x 属性 API 与 8.x 方法不同，不存在 `Mesh.createFromBrep` | 锁定 `9.2.0`，按 `file.objects` 属性与 `getMesh(MeshType.Render)` 实现，及时 `.delete()` |
| SKP 兼容与内存放大 | 逆向解析器 + V8 大内存对象，首版本机无真实样本 | 用 `extractThumbnail(bytes)` 兜底（不裸扫 PNG）、`fileSizeLimitBytes = 25 MB`、真实样本验收门禁 |
| 后续 STEP/IFC 许可证 | OCCT 静态链接进单 WASM，LGPL-2.1 需专门评估；web-ifc 为 MPL-2.0 较清晰 | 放入后续路线，立项前单做许可证与体积评估 |
