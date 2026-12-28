# MultiDeck 文档索引

> Created: 2026-11-26 18:48 (+08:00)
>
> 这是导航页，不是详细设计集。先定位模块，再阅读对应文档；设计稿不代表全部已实现。

## 常用指南

| 目的 | 文档 |
| --- | --- |
| 使用、配置模型 | [用户手册](USER_GUIDE.md) · [API 配置](API_CONFIG_GUIDE.md) |
| 本地开发、构建、发布 | [构建发布](BUILD_GUIDE.md) · [命令速查](QUICK_BUILD_REFERENCE.md) · [Git 工作流](GITHUB_GUIDE.md) |
| 平台适配 | [Windows 命令](WINDOWS_COMMANDS.md) · [macOS 构建与适配](MACOS_DEVELOPMENT_PLAN.md) |

## 按功能进入

| 模块 | 内容 |
| --- | --- |
| [Agent](agent/INDEX.md) | 会话与上下文、模型、权限、工具、Skill、插件与 Worker |
| [工作台](workbench/INDEX.md) | 文档/自由组合、文件与编辑器、笔记、画布/导图、浏览器、预览与性能 |
| [桌面应用与发布](design/INDEX.md) | 外观、设置、备份、应用内更新、品牌与仓库迁移 |
| [思维导图专项](mindmap/) | [选区范围设计](mindmap/mindmap-selection-scope-design.md) · [原型](mindmap/mindmap-selection-scope-prototype.html) · [早期 MVP](mindmap/mindmap-mvp-prototype.html) |

## 参考与归档

- [站点选择器维护](selectors/)：[方法论](selectors/选择器维护方法论.md)、[深度研究 DOM](selectors/deep-research-dom/)、[图片下载 DOM](selectors/image-download-dom/)、[回复操作 DOM](selectors/reply-action-dom/)、[Gemini Canvas](selectors/Gemini%20canvas%20dom.md)、[Gemini 推理](selectors/gemin开启推理.md)。
- [交互原型与验收截图](prototypes/) · [README 截图](readme/) · [技术调研](research/) · [宣传片制作](video/promo-production-knowledge.md)。
- [历史归档](archive/)：按落地或取代年月保存旧方案，仅供追溯，不作为现行规范。

## 维护约定

- 总索引只登记稳定入口；新增功能文档更新对应模块 `INDEX.md`，不逐条堆到这里。
- 设计、实施、验收分别记录在原文档；采用现行实施方案，旧评审与原型仅作参考。开发进度看 [TODO](../TODO.md)、[变更日志](../CHANGELOG.md) 与实际代码，避免维护重复状态。
- 已被取代、不再维护的文档按需归档并修正模块链接。原型与截图通过模块索引或目录查找。
