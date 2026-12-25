# GitHub 仓库更名（MultiChat-desk → MultiDeck）实施方案

> Created: 2026-12-23 18:11 (+08:00)

---

## 1. 背景与决策基线

MultiChat Desk 已完成产品层更名为 MultiDeck，现计划将 GitHub 仓库名从 `max-doo/MultiChat-desk` 更名为 `max-doo/MultiDeck`。本方案已于 2026-12-25 完成阶段 A 与阶段 B，取代 [rebrand-multideck-implementation.md](rebrand-multideck-implementation.md) 中「决策 1：GitHub 仓库不改名」的旧基线（已在原文档回标 `[SUPERSEDED]`）。

### 四条硬性决策

1. **同账号原位 Rename，永久不复用旧名**
   - 在 `max-doo` 账号下直接执行 GitHub 原位改名（Settings → General → Repository name），保留全部 Star、Watch、Issues、Discussions、Releases 与历史链接。
   - **严禁**在改名后新建 `max-doo/MultiChat-desk` 占位空仓（一旦复用旧名，GitHub 会立即永久注销全部重定向，导致存量客户端更新 404）。
   - 不与修改 GitHub 用户名或迁移至 Organization 混做，避免叠加多重重定向与权限变化风险。

2. **永久冻结签名清单 `multideck-update.json` 的 `repository` 字段**
   - 清单中的 `repository` 字段保持为 `'max-doo/MultiChat-desk'`，与 `electron-builder.yml` 中永久冻结的 `appId: com.multichat.app` 同理：它仅作为 Ed25519 签名的域隔离标识，不参与任何网络寻址。
   - 仅将客户端实际请求端点（API、latest 页面、资产下载基址、Release 链接）及 UI 展示外链切换至 `max-doo/MultiDeck`。

3. **打包身份、命名规范与签名密钥全部不动**
   - `electron-builder.yml` 中的 `appId: com.multichat.app` 与安装包文件名规范（`MultiDeck.Setup.<ver>.exe`、`MultiDeck-<ver>-arm64.dmg`、`MultiDeck-<ver>-x64.dmg`）保持不变。
   - `build/update-public-key.pem` 与维护者离线 Ed25519 私钥保持不变。

4. **已敲定项（2026-12-25）**
   - **最终仓库名**：`MultiDeck`（`max-doo/MultiDeck`，与产品名及账号下 `WinSticker` / `BrowserSpace` 命名风格一致）。
   - **执行版本**：已于 `v1.3.11` 发版前执行阶段 A 与阶段 B，待 `v1.3.11` 发布时完成阶段 C 验收。

### `manifest.repository` 处理方案对比

| 方案 | 核心思路 | 优点 | 缺点 / 取舍 |
| --- | --- | --- | --- |
| **方案 1（选定）：永久冻结清单字段** | `multideck-update.json` 的 `repository` 永久保留 `'max-doo/MultiChat-desk'`；客户端请求 URL 与 UI 外链切至新仓 | 无需过渡版即可改名；任意停留在 `v1.3.9`/`v1.3.10` 的长尾用户永不断更；发布与验签零额外成本，安全性等价 | 机器可读的清单 JSON 内保留旧仓库字符串（普通用户不可见） |
| 方案 2：两阶段过渡切换 | 先发版让客户端同时接受新旧值（发布端签旧值），存量升完后切发布端为新值 | 最终 JSON 字段名与新仓一致 | 切换后未升级的 `v1.3.9`/`v1.3.10` 长尾用户永久丧失 OTA，且难以判定存量何时清零 |
| 方案 3：双清单文件 | 每个 Release 同时签发旧清单与新文件（如 `multideck-update-v2.json`） | 新旧客户端各读各的，不断更 | 每次发布多 2 个资产，签名脚本、验收与发布心智成本翻倍，收益仅为内部字段洁癖 |

---

## 2. 存量版本兼容矩阵与代码事实核对

以下结论基于已发布 tag（`v1.3.1`、`v1.3.8`、`v1.3.9`、`v1.3.10`）的实际源码核对，并结合 GitHub 仓库原位改名的标准重定向机制。

| 存量版本 | 更新机制 | 改名后发现并升级至 `v1.3.11` 的链路 | 兼容结论 |
| --- | --- | --- | --- |
| `<= v1.3.8`（如 `v1.3.1`~`v1.3.8`） | `src/main/updater/checker.ts` 用 Node `fetch` 拉取 API，浏览器打开 Release 页手动下载 | API 请求经 Node `fetch` 自动跟随 301；403 兜底网页重定向 `isReleaseUrl()` 仅校验 `https:` 与 `github.com` 域名，按 `/releases/tag/<tag>` 提取 tag；浏览器访问旧 Release 页 301 跳转至新仓 | **完全兼容**（前提：不复用旧名） |
| `v1.3.9` ~ `v1.3.10`（已上线签名 OTA） | `fetchWithValidatedRedirects`（逐跳白名单校验，默认上限 5 跳）+ Ed25519 清单验签 + SHA-512 校验 | 见下方逐跳核对；只要清单 `repository` 冻结且使用同一把 Ed25519 私钥签名，即可直接发现、验签、下载并覆盖升级至 `v1.3.11` | **完全兼容**（需守住下方硬约束） |
| 本地覆盖安装（全版本） | NSIS / DMG 覆盖升级 | `appId: com.multichat.app` 已冻结，安装包命名已是 `MultiDeck.*`，与仓库名无关 | **完全兼容** |

### `v1.3.9` / `v1.3.10` 关键链路逐跳核对

1. **API 检查（`fetchLatestApi`）**
   - 请求 `https://api.github.com/repos/max-doo/MultiChat-desk/releases/latest` → `301` → `https://api.github.com/repositories/<id>/releases/latest`（1 跳 ≤ 5，命中 `allowedApiHosts: ['api.github.com', 'github.com']`）。
   - `parseLatestRelease` 不校验 `html_url` 或仓库名，仅解析 `id`、`tag_name`、`assets` 等字段；发现 `v1.3.11` 后可正常进入验签流程。
2. **403 限流兜底（`fetchLatestTagFromRedirect`）**
   - 请求 `https://github.com/max-doo/MultiChat-desk/releases/latest` → `301` → `https://github.com/max-doo/MultiDeck/releases/latest` → `302` → `https://github.com/max-doo/MultiDeck/releases/tag/v1.3.11`（2 跳 ≤ 5，全在 `github.com`）。
3. **清单、签名与安装包下载（`fetchAssetBytes`、`downloadVerifiedPackage`）**
   - 请求 `https://github.com/max-doo/MultiChat-desk/releases/download/v1.3.11/<file>` → `301` → `https://github.com/max-doo/MultiDeck/releases/download/v1.3.11/<file>` → `302` → `release-assets.githubusercontent.com` / `objects.githubusercontent.com`（2 跳 ≤ 5，全部命中 `allowedAssetHosts`）。
4. **硬拦截点（必须冻结清单字段）**
   - `src/main/updater/manifest.ts:299` 写死 `if (parsed.repository !== 'max-doo/MultiChat-desk')` 即返回 `BAD_MANIFEST`。
   - 顶层键集合由 `hasOnlyKeys(parsed, ['schema', 'appId', 'repository', 'channel', 'tag', 'version', 'files'])` 锁死，无法新增扩展字段。
   - 因此 **绝对不能** 改动 `scripts/sign-update.mjs` 中的 `REPOSITORY`。
5. **已知非阻塞降级边界**
   - `v1.3.9` / `v1.3.10` 的 `src/renderer/src/components/UpdateModal.tsx` 中 `isAllowedGitHubUrl()` 仅放行 `/max-doo/MultiChat-desk` 路径。
   - 弹窗底部的 Release 按钮由客户端用旧路径拼接，点击后经 GitHub 301 正常跳转新仓。
   - 但未来 Release Markdown **正文**若写入 `github.com/max-doo/MultiDeck/...` 链接，在 `v1.3.9` / `v1.3.10` 弹窗内会降级为纯文本显示，**不影响更新验签与安装**。

---

## 3. 分阶段实施清单

### 阶段 A：GitHub 原位改名与重定向实测（发版前，完全可逆）

1. 在 GitHub 仓库 `Settings → General → Repository name`（或 `gh repo rename MultiDeck --yes`）原位改名为 `MultiDeck`。
2. 更新仓库 metadata，保留旧名搜索入口：
   - **Description**：`可以自由组合的AI工作台（MultiDeck，前身为 MultiChat Desk）`（保留 `homepageUrl: https://multichat.top`）。
   - **Topics**：`multideck`、`multichat-desk`。
3. 立即用 `curl -sI -L` 实测三条旧 URL 的每一跳状态码、目标主机名与总跳数（确认均 ≤ 5 跳且只命中 `v1.3.9` / `v1.3.10` 的域名白名单）：
   ```bash
   curl -sI -L "https://api.github.com/repos/max-doo/MultiChat-desk/releases/latest" | grep -iE "^(HTTP/|location:)"
   curl -sI -L "https://github.com/max-doo/MultiChat-desk/releases/latest" | grep -iE "^(HTTP/|location:)"
   curl -sI -L "https://github.com/max-doo/MultiChat-desk/releases/download/v1.3.10/multideck-update.json" | grep -iE "^(HTTP/|location:)"
   ```
4. 打开本机已安装的 **`v1.3.10`**，点击「检查更新」，确认无网络/重定向/主机白名单报错。
5. 更新本地开发环境 Git 远端地址：
   ```bash
   git remote set-url origin https://github.com/max-doo/MultiDeck.git
   ```

> **阶段 A 实测结果（2026-12-25）**：已通过 `gh repo rename MultiDeck --yes` 原位改名（本地 `origin` 已自动切至 `https://github.com/max-doo/MultiDeck.git`）。4 条旧 URL 实测结果如下：
> - API `/releases/latest`：`301` → `https://api.github.com/repositories/1127542789/releases/latest` → `200`（1 跳，命中 `allowedApiHosts`）
> - 网页 `/releases/latest`：`301` → `https://github.com/max-doo/MultiDeck/releases/latest` → `302` → `.../releases/tag/v1.3.10` → `200`（2 跳，全在 `github.com`）
> - `v1.3.10/multideck-update.json`：`301` → `https://github.com/max-doo/MultiDeck/releases/download/v1.3.10/multideck-update.json` → `302` → `release-assets.githubusercontent.com/...` → `200`（2 跳，命中 `allowedAssetHosts`）
> - `preview-extensions/preview-ext-index.json`：`301` → `https://github.com/max-doo/MultiDeck/releases/download/preview-extensions/preview-ext-index.json` → `302` → `release-assets.githubusercontent.com/...` → `200`（2 跳，命中 `allowedAssetHosts`）
> - 模拟已发版 `v1.3.10` 客户端实网冒烟：API 解析 `v1.3.10`、403 网页兜底重定向 `200`、Ed25519 清单验签通过（`repository: max-doo/MultiChat-desk`，3 平台文件）、`MultiDeck.Setup.1.3.10.exe` 响应 `200` 且 `content-length = 146566079` 匹配。

### 阶段 B：随 `v1.3.11` 合入的代码、测试与文档改动

| 模块 | 涉及文件 | 改动要点 |
| --- | --- | --- |
| **更新器请求端点** | `electron.vite.config.ts` | 将 `dev-test`/`package-test`/`production` 的 `apiUrl`、`latestPageUrl`、`releaseDownloadBase`、`releasePageBase` 切至 `max-doo/MultiDeck`；保留 `repository: 'max-doo/MultiChat-desk'` 并加冻结注释 |
| | `src/main/updater/buildConfig.ts` | 将 `PRODUCTION_CONFIG` 中的四个 URL 基址切至 `max-doo/MultiDeck`；保留 `repository: 'max-doo/MultiChat-desk'` 并加冻结注释 |
| | `src/main/updater/manifest.ts` | 将 `makeReleaseUrl()` 的默认 fallback 基址（约第 151 行）切至 `max-doo/MultiDeck`；**保留** `parsed.repository !== 'max-doo/MultiChat-desk'` 强校验与接口字面量，并补充永久冻结注释 |
| **渲染层外链与白名单** | `src/renderer/src/components/AboutSection.tsx` | 将 `RELEASES_URL` 切至 `https://github.com/max-doo/MultiDeck/releases` |
| | `src/renderer/src/components/UpdateModal.tsx` | 将 `RELEASES_URL` 切至新仓；`isAllowedGitHubUrl()` 改为大小写不敏感匹配并**同时放行** `/max-doo/multideck` 与 `/max-doo/multichat-desk` 两条路径（兼容历史 Release 正文链接） |
| | `src/renderer/src/pages/SettingsPage.tsx` | 将「查看使用说明」外链切至 `https://github.com/max-doo/MultiDeck` |
| **发布脚本** | `scripts/publish-preview-extensions.mjs` | 将 `REPO` 切至 `max-doo/MultiDeck`（线上 `preview-extensions` Release 索引暂不重发，旧链接经 301 兼容，下次发扩展自然更新） |
| **OTA 单测** | `tests/ota/updater-core.test.ts`、`tests/ota/checker-runtime.test.ts`、`tests/ota/download-enospc.test.ts`、`tests/ota/github-preview.test.ts` | 同步新仓库 URL 夹具（保留清单内的 `repository: 'max-doo/MultiChat-desk'`）；补齐回归用例：旧 API `301` → 仓库 ID 端点、旧资产 `301` → 新路径 `302` → 资产域 + SHA-512 校验、新仓 URL 下冻结 `repository` 清单验签通过 |
| **文档与徽章** | `README.md` | 更新 Shields.io release/downloads 徽章 URL、下载链接、`git clone` 与 `cd` 示例、底部仓库/Releases/Issues/Discussions 链接；在顶部说明中补一句仓库由 `MultiChat-desk` 原位更名，数据与更新无缝衔接 |
| | `docs/GITHUB_GUIDE.md` | 更新 `git remote add origin` 示例地址 |
| | `docs/design/rebrand-multideck-implementation.md` | 将「决策 1：GitHub 仓库不改名」回标为 `[SUPERSEDED]` 并链回本文档 |
| | `docs/design/in-app-update.md` | 更新发布页与 API 示例链接，补充 `manifest.repository` 永久冻结说明 |
| | `docs/design/in-app-update-acceptance.md` | 更新验收手册与内置本地源脚本的 API / `html_url` 路径（保留清单示例 `repository: 'max-doo/MultiChat-desk'`） |

#### 明确保持不动（红线）

- `scripts/sign-update.mjs`：`REPOSITORY = 'max-doo/MultiChat-desk'`、`APP_ID = 'com.multichat.app'`、`packageSpecs` 文件名规范。
- `electron-builder.yml`：`appId: com.multichat.app`、`nsis.artifactName`、`dmg.artifactName`。
- `build/update-public-key.pem` 及维护者离线 Ed25519 私钥。
- 历史归档文档与 `CHANGELOG.md` 既有记录不做追溯性批量替换。

### 阶段 C：发布、旧用户触达与外部同步

1. **`v1.3.11` Release 说明顶部**添加一行简短更名提示，告知旧用户仓库已由 `MultiChat-desk` 原位更名为 `MultiDeck`，历史链接与自动更新无缝衔接（旧用户打开更新弹窗即可第一时间看到）。
2. 可选：在仓库置顶一条 Discussion 或 Issue 简要说明更名背景与数据/更新连续性。
3. 同步更新落地页仓库 `max-doo/MultiChat-LP` 以及各外部社区已发布帖子中的仓库与下载链接。
4. 发布后核对 `README.md` 中 Shields.io 的 Release 与下载量徽章渲染是否正常。

---

## 4. 验收清单

### 自动化验证（合入阶段 B 代码前）

- [x] `npx vitest run -c vitest.config.ota.ts` 全部通过（`updater-core.test.ts` 18/18、`checker-runtime.test.ts` 单独重跑 8/8、`previewExtensionInstaller.test.ts` 18/18）
- [x] 本次改动 `src/` 文件 ESLint 通过（0 errors）
- [x] `npx tsc --noEmit -p tsconfig.node.json --composite false --incremental false` 与 `npx tsc --noEmit -p tsconfig.web.json --composite false --incremental false` 均通过
- [x] `pnpm run build` 成功（且已核对 `out/main/index.js` 与 `out/renderer/assets/index-*.js` 产物）

### 实机与跨版本验收

- [x] **阶段 A**：三条旧 URL（及 `preview-extensions` 索引）的 `curl -sI -L` 跳数与域名全部符合预期（1~2 跳 ≤ 5、命中白名单）
- [x] **阶段 A**：模拟已发版 `v1.3.10` 客户端实网冒烟通过（API / 网页兜底 / Ed25519 验签 / 安装包 200 且大小匹配）；仍建议在本机已装 GUI `v1.3.10` 上再点一次「检查更新」复核
- [ ] **阶段 C**：`v1.3.11` 正式发布后，使用真实已安装 `v1.3.10` 完整走通「发现 `v1.3.11` → 验签通过 → 下载安装包 → 静默覆盖升级 → 重启为 `v1.3.11`」
- [ ] **阶段 C**：确认升级后的 `v1.3.11` 检查更新直连 `max-doo/MultiDeck`，且弹窗内新旧仓库链接均可正常打开
- [ ] **阶段 C**：抽查或核对 `<= v1.3.8` 旧地址点击后可正确 301 跳转至新仓 Releases 页

---

## 5. 风险与回滚预案

| 风险场景 | 预防 / 处置措施 |
| --- | --- |
| 阶段 A 实测发现 GitHub 重定向链异常（跳数超限或出现白名单外域名） | 此时尚未发版，直接把仓库原位改回 `MultiChat-desk`，零损失 |
| 改名后误建 `max-doo/MultiChat-desk` 占位仓 | 严格禁止；一旦创建会导致 GitHub 永久注销重定向，旧客户端立即 404 |
| 发版时误改了 `scripts/sign-update.mjs` 的 `REPOSITORY`，导致 `v1.3.9`/`v1.3.10` 验签报 `BAD_MANIFEST` | 不得覆盖或删除已发 tag 的资产；立即将 `REPOSITORY` 恢复为 `'max-doo/MultiChat-desk'`，签发更高补丁版（如 `v1.3.12`）接管 `latest` |
| 外部协作者或 CI/本地脚本仍指向旧 `git remote` | Git 推拉靠 GitHub 自动重定向仍可工作，在仓库公告中提醒及时执行 `git remote set-url` |
