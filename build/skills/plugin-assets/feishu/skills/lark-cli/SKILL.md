---
name: lark-cli
description: 当用户需要读写飞书文档、表格、消息、日历、任务或知识库时使用官方 lark-cli；先查登录态，再用对应业务域命令完成操作。
---

# 飞书 CLI

本机已通过插件安装官方 `lark-cli`。命令可直接从 Agent shell 调用。

1. 首次使用先运行 `lark-cli auth status` 确认登录态。
2. 根据任务查看 `lark-cli <业务域> --help`，优先使用短命令层。
3. 发送消息、删除内容、修改共享文档或退出登录前，先确认目标对象与用户意图。
4. 需要命令示例或权限边界时读取 [references/commands.md](references/commands.md)。
5. 登录失败时让用户在插件设置中完成配置与浏览器授权，不要在对话中索取应用密钥。
