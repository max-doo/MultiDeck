# 开发计划

- [ ] 开发插件系统首期（飞书）：先按 2026-12-16 官方核验修正 `docs/agent/agent-plugin-system-design.md`——个人 MCP Token 链路不作为正式方案，飞书商店应用正式发布要求企业 ISV 资质（成立 1 年以上、B 端商业化 6 个月以上且客户超 50 家、至少 3 人对接、企业租户认证、营业执照/法人/公章材料等），公开付费应用还需 2 万元/应用保证金；当前为个人开发者、无企业主体，因此正式商店发布不可承诺，首期改为“飞书租户自建应用 OAuth 验证 + 官方 CLI `@larksuite/cli`（一键创建应用/浏览器授权/系统密钥链）过渡方案评估”，同时完成插件注册表、`plugin:*` IPC、设置页“Skill和插件”、子能力管理与 MCP resume/worker/退出场景验收。前置事项：注册飞书租户用于自建应用验证；企业主体/ISV 资质作为正式发布的需决策阻塞项。
- [ ] 下一版发版（v1.3.11 / v1.4.0）仓库更名收口（阶段 A/B 与落地页 `max-doo/MultiChat-LP` 链接已同步，红线见 `.memory/KNOWLEDGE.md`）：① 先推代码再打 Windows + macOS（同 commit、无 `MULTIDECK_OTA_BUILD`）；② 沿用原 Ed25519 私钥与冻结 `REPOSITORY` 签名，5 资产齐备后发正式版 Latest，正文顶部加一句更名提示；③ 用已装 v1.3.10 实测完整 OTA 升级到新版。
