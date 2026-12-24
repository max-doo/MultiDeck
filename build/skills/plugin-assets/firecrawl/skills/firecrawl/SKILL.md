---
name: firecrawl
description: 当用户需要抓取网页、搜索网页内容、提取结构化信息或批量遍历站点时使用 Firecrawl；需要实时检索或页面正文时优先调用 plugin-firecrawl 的 MCP 工具。
---

# Firecrawl

通过 `plugin-firecrawl` 提供的 MCP 工具完成网页搜索、抓取、解析与站点遍历。

1. 先用 `tool_search` 找到当前可用的 Firecrawl 工具。
2. 单页阅读优先抓取目标 URL；需要发现来源时先搜索，再对高价值结果抓取正文。
3. 需要稳定字段时明确给出字段结构，不要把整页原文当成结构化结果。
4. 免费试用受 IP 限流；遇到额度或认证错误时提示用户在插件配置中填写 API Key。
