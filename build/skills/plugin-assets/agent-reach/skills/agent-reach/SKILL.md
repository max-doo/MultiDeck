---
name: agent-reach
description: 当用户需要搜索或读取小红书、B 站、YouTube（含字幕/转写）、Reddit、X/Twitter、Instagram、Facebook、LinkedIn、BOSS 直聘、V2EX、雪球、小宇宙等垂直与社交平台内容时使用 agent-reach；泛网页搜索与普通文章抓取优先使用内置 web_search / web_fetch。
---

# Agent Reach CLI (`agent-reach`)

本机已通过 Agent Reach 插件安装便携版 `agent-reach` CLI（免系统 Python / `uv` 配置），所有命令在 stdout 输出单个 JSON 对象，可直接从 Agent shell 调用。

## 工具分工

- **泛网页搜索 / 普通文章正文**：优先使用内置 `web_search` / `web_fetch`。
- **代码仓库 / Issue / PR**：若已启用 GitHub MCP 优先使用它，否则可用 `agent-reach github`。
- **复杂网页交互**：使用 `browser_*` 工具。
- **使用 `agent-reach` 的场景**：小红书、B 站、YouTube 字幕/视频信息、Reddit、X/Twitter、V2EX、雪球、BOSS 直聘、LinkedIn、Instagram、Facebook、小宇宙播客，或需要统一 JSON 输出的 `agent-reach read <url>`。各渠道能力边界见 [references/capabilities.md](references/capabilities.md)。

## 常用命令（stdout 均为单 JSON）

- `agent-reach channels` — 列出所有渠道、动作与参数说明（支持指定渠道名，如 `agent-reach channels xiaohongshu`）。
- `agent-reach doctor` — 离线查看各渠道就绪状态与已安装工具版本。
- `agent-reach read <url>` — 自动匹配渠道读取链接正文/详情。
- `agent-reach <channel> <action> [args]` — 如 `agent-reach bilibili search python`、`agent-reach youtube subtitle <url>`、`agent-reach v2ex hot`。
- 加 `--backend public-web` 可强制仅走匿名公开路径，不回退到浏览器。

## 按需开通渠道与登录引导

1. **基础渠道开箱即用**（`web`、`github`、`v2ex`、`xueqiu`、`youtube` 等）；部分社交平台（小红书、X、Reddit、B 站、BOSS 等）首次使用时需按需安装渠道依赖。
2. **遇 `NEED_SETUP`**：先向用户说明该渠道会在 `~/.agent-reach/` 下载附加工具（如 `opencli` / `bili-cli` / 私有 Node 或专用浏览器），**获得用户同意后**再运行 `agent-reach add <channel>`；若需要密钥（如小宇宙转录所需的 Groq Key），请用户本人提供后再运行 `agent-reach configure <key>`。
3. **遇 `NEED_LOGIN`**：保留已获取的公开结果，向用户说明需要登录；确认后运行 `agent-reach login <channel>` 打开浏览器窗口由用户本人登录，**绝不代登、不索要或输出密码/Cookie**。
4. **遇 `PLATFORM_BLOCKED` / `RATE_LIMITED` / `BUSY` / `TIMEOUT` / `UPSTREAM_BROKEN`**：
   - 遇到 `PLATFORM_BLOCKED`（验证码/风控）、`RATE_LIMITED`、`NEED_LOGIN`、`BUSY` 立即停止本次尝试，不循环重试、不换账号或后端、不绕过 CAPTCHA。
   - 遇到 `TIMEOUT` / `UPSTREAM_BROKEN` 如实向用户报告出错阶段与原因，必要时运行 `agent-reach doctor` 核查状态。
5. **平台数据注意**：
   - 小红书 `read` 只返回文字描述与已加载评论，不声称看懂了图片或视频。
   - BOSS 直聘若返回 `salary_encoded=true`，绝不猜测薪资数字。

## MultiDeck 生命周期与安全红线

- **禁止运行以下命令**（由 MultiDeck「设置 → Agent → 插件 → Agent Reach」统一托管，避免重复安装或污染其他 AI 工具的 Skill 目录）：
  - `agent-reach setup`
  - `agent-reach update`
  - `agent-reach uninstall`
  - `agent-reach skill link` / `agent-reach skill unlink`
- **只读原则**：发帖、评论、点赞、私信一律不做。
- **凭据隔离**：禁止读取、打印或复制 `~/.agent-reach/` 下的 `config.yaml`、`state.json` 及浏览器 Profile / Cookie 文件。
- **付费转录确认**：调用 `agent-reach xiaoyuzhou transcribe` 等消耗外部 API 额度的动作前先向用户确认。
