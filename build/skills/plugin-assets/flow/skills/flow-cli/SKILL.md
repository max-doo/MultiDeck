---
name: flow-cli
description: 当用户需要调用 Google Flow 生成或编辑视频（Veo 3.1 / Omni）、制作多镜头影片、语音/音效合成、拆分图片图层/分层 SVG 或明确要求使用 Flow 模型与工作流时使用 gflow；常规配图优先使用内置 image_gen。
---

# Google Flow CLI (`gflow`)

本机已通过 Flow 插件安装便携版 `gflow` CLI（独立目录包，免 Python / Playwright 环境配置），可直接从 Agent shell 调用。

## 工具分工

- **常规文生图 / 图生图配图**：优先用内置 `image_gen`（已登录 Gemini / ChatGPT / Grok 等平台）。
- **使用 `gflow` 的场景**：Veo 3.1 / Omni 视频生成与延长、多镜头 `movie`、音频/语音合成、角色一致性（`character`）、场景编排（`scene`）、图片拆图层（`layers`）/ 分层 SVG（`svg`）、2K/4K/8K 放大，或用户明确指定 Google Flow。

## 必须遵守的操作规范

1. **先确认登录态与余额**：首次调用前先运行 `gflow credits user --json`（只读、约 5 秒，返回 `authenticated` 与 `credits` 余额）。未登录时提醒用户在「设置 → Agent → 插件 → Google Flow」完成 Chrome 登录，**不要**在对话中索取 Google 密码或 Cookie。
2. **强制结构化输出**：业务命令一律加 `--json`，解析 JSON 结果与退出码。
3. **文件落盘工作区**：生图/生视频尽量传 `--out "<workspace>/.multideck/flow"` 或 `--out-file`，避免散落到系统下载目录。
4. **严格防扣费与禁重试**：
   - 生图（`image t2i` / `i2i`）通常不扣 Flow 积分（占用每日图片配额）；
   - **视频（`video t2v/i2v/r2v/extend/edit/upscale`）、影片（`movie run`）、音频/语音（`audio` / `voice`）、场景（`scene create`）可能消耗账号积分**，执行前先确认用户意图与积分余额；
   - 失败时检查 JSON 中 `charged` 与 `next_action` 字段：**若 `charged` 为 `"maybe"` 或 `"yes"`，严禁自动重试**，先执行 `gflow reconcile` 或向用户说明风险。
5. **非官方服务条款**：Flow CLI 操作用户个人 Google 账号，受 Google Labs 服务条款约束；遇 403 / CAPTCHA / 地区限制立即停止并如实报告，不做绕过重试。
6. 常用命令速查见 [references/commands.md](references/commands.md)。
