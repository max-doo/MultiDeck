---
name: figma
description: 当用户需要读取 Figma 设计稿、组件、变量或设计上下文时使用 plugin-figma 的 MCP 工具；先定位文件与节点。
---

# Figma

1. 先用 `tool_search` 找到 `plugin-figma` 的工具。
2. 从用户给出的文件链接或节点 ID 开始；缺少目标时先请求文件或节点。
3. 读取设计结构后按需提取尺寸、颜色、文字和组件关系，不要把视觉推断当成确定值。
4. 授权失败时提示用户重新登录或检查 Personal Access Token。
