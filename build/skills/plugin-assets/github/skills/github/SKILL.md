---
name: github
description: 当用户需要检索 GitHub 仓库、Issue、Pull Request、代码或工作流信息时使用 plugin-github 的 MCP 工具；先确定仓库与对象编号。
---

# GitHub

1. 先用 `tool_search` 找到 `plugin-github` 的工具。
2. 从用户给出的链接、仓库名或 Issue/PR 编号开始，缺少仓库时先澄清。
3. 读取后区分事实与推断；提交评论、创建 Issue、修改状态等写操作前确认目标仓库和内容。
4. 权限不足时提示用户检查 Token 范围或重新授权。
