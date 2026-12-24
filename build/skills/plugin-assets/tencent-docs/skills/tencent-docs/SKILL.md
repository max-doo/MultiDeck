---
name: tencent-docs
description: 当用户需要检索、读取或编辑腾讯文档时使用 plugin-tencent-docs 的 MCP 工具；先定位文档，再按用户要求读取或修改。
---

# 腾讯文档

1. 先用 `tool_search` 找到 `plugin-tencent-docs` 的工具。
2. 不确定文档地址时先搜索；打开后先读取必要段落，避免整篇无差别回传。
3. 修改前确认文档标题与目标范围，涉及覆盖或删除时先向用户说明影响。
4. 遇到认证错误时提示用户更新腾讯文档个人 Token。
