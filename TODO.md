# 开发计划

- [ ] 开发插件系统首期（飞书）：先按 2026-12-16 官方核验修正 `docs/agent/agent-plugin-system-design.md`——个人 MCP Token 链路不作为正式方案，飞书商店应用正式发布要求企业 ISV 资质（成立 1 年以上、B 端商业化 6 个月以上且客户超 50 家、至少 3 人对接、企业租户认证、营业执照/法人/公章材料等），公开付费应用还需 2 万元/应用保证金；当前为个人开发者、无企业主体，因此正式商店发布不可承诺，首期改为“飞书租户自建应用 OAuth 验证 + 官方 CLI `@larksuite/cli`（一键创建应用/浏览器授权/系统密钥链）过渡方案评估”，同时完成插件注册表、`plugin:*` IPC、设置页“Skill和插件”、子能力管理与 MCP resume/worker/退出场景验收。前置事项：注册飞书租户用于自建应用验证；企业主体/ISV 资质作为正式发布的需决策阻塞项。
- [ ] 下个版本（建议 v1.3.11）完成 GitHub 仓库更名（MultiChat-desk → 新仓库名，方案见 `docs/design/repo-rename-implementation.md`）：前置敲定最终仓库名；按“同账号原位 Rename、永不复用旧名占位仓、永久冻结 `multideck-update.json` 的 `repository` 为 `max-doo/MultiChat-desk`”执行；改名后先用 curl 与已装 v1.3.10 实测重定向链，再切换客户端更新端点/UI 外链/OTA 单测与文档并随新版发版验收，同步更新落地页 `max-doo/MultiChat-LP`。
