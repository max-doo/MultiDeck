# 开发计划

- [ ] 修复 Gemini 平台 AI 面板（WorkbenchAiSidebar）回复操作栏按钮重复注入的问题：同一条回复下方出现两组重复的注入图标（见 2026-12-27 截图，两组“插入/保存”样式按钮并排）。排查 `src/shared/utils/webviewScripts.ts`（约 3334 行起的按钮注入脚本，幂等标记 / MutationObserver 重复执行 / SPA 重渲染后重新附着）与 `src/shared/config/selectors.ts` 中 Gemini 的注入配置（约 970 行起），确保单按钮组幂等。
- [ ] 插件系统首期剩余验收与阻塞项（代码部分已落地，详见 2026-12-24 SESSION_LOG）：① 桌面端飞书 `lark-cli` 全流程实测（下载校验 → 初始化应用 → 浏览器 OAuth 登录 → Agent 命中薄路由 Skill 执行真实任务 → 取消/`will-quit` 子进程清理与卸载无残留）及其他真实 OAuth 插件验收；② MCP 一期三项遗留验收（resume 挂载、worker 专项、退出破坏式实测，见 `docs/agent/agent-plugin-system-design.md` Step 0）；③ 阻塞决策项：飞书商店应用公开发布受企业 ISV 资质与 2 万元保证金门槛限制（需成立 1 年以上企业主体等），个人开发者当前走官方 CLI 路线，是否注册企业主体待用户决策。
- [ ] 下一版发版（v1.3.11 / v1.4.0）仓库更名收口（阶段 A/B 与落地页 `max-doo/MultiChat-LP` 链接已同步，红线见 `.memory/KNOWLEDGE.md`）：① 先推代码再打 Windows + macOS（同 commit、无 `MULTIDECK_OTA_BUILD`）；② 沿用原 Ed25519 私钥与冻结 `REPOSITORY` 签名，5 资产齐备后发正式版 Latest，正文顶部加一句更名提示；③ 用已装 v1.3.10 实测完整 OTA 升级到新版。
