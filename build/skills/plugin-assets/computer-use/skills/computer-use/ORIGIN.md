> Created: 2026-12-24 18:01 (+08:00)

# computer-use 来源记录

- 上游项目：`trycua/cua`（Cua Driver）
- 上游仓库：https://github.com/trycua/cua
- 文档版本：`0.85.0`，对应 release `cua-driver-rs-v0.85.0`
- 文档资产：`cua-driver-rs-v0.85.0-skills.tar.gz`
- 许可证：MIT（见同目录 `LICENSE`）

## 本地化改动

- `SKILL.md` 的 skill 名改为 `computer-use`，description 改为面向 MultiDeck 的中文路由说明。
- 增加 MultiDeck 运行契约：只通过 Agent shell 调用由内置 Computer Use 插件安装的 `cua-driver` CLI，不把底层动作注册为默认工具，不启动共享 daemon，也不由模型安装或升级运行时。
- 移除只适用于上游 MCP 包装工具的入口说明；工作流、目标选择、观察与验证规则保留。
- 其余平台与主题文档按上游 0.85.0 原样保留，供模型按需读取。
