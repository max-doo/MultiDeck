# 工作台模块文档索引

> Created: 2026-12-28 19:33 (+0800)
> [返回文档总索引](../DOCS_INDEX.md)

先看 [工作台产品规格](workbench_product_spec.md)，具体开发只查所属功能小节。

## 工作区与架构

- [自由组合/自由工作台](free-workbench-design-and-dev-plan.md) · [主/副栏与面板实例](kb-sidebar-primary-secondary-dev-plan.md)（取代早期槽位模型）
- [AI/工作台代码治理](ai-workbench-code-governance-plan.md) · [共享 Surface 治理](free-pane-shared-surface-governance-plan.md) · [Store 模块化验收](ai-workbench-store-modularization-acceptance.md)
- [性能和内存](workbench-performance-memory-optimization-plan.md) · [文件切换性能](workbench-file-switch-perf-impl-plan.md)

## Markdown、笔记与标注

- [编辑内核迁移架构](markdown-tiptap-migration-architecture.md) · [编辑能力清单与验收](markdown-editing-inventory.md) · [Markdown 源码保真](workbench-markdown-source-fidelity-fix.md)
- [统一笔记与标注](workbench-unified-notes-annotation-design.md) · [注释锚点生命周期](workbench-annotation-anchor-lifecycle-design.md) · [TipTap 标注迁移](markdown-annotation-tiptap-design.md) · [标签](workbench-tags-obsidian-parity-plan.md)
- [AI 回复插入](reply-insert-into-workbench-design.md) · [Agent 变更审阅](agent-diff-review-design.md) · [统一 Diff 实施](workbench-diff-unified-impl-plan.md) · [版本对比](workbench-version-compare-design.md)
- [Git 变更标记](workbench-git-gutter-design.md) · [Git 同步](workbench-git-sync.md)

## 画布与思维导图

- [无限画布实施计划](infinite-canvas-implementation-plan.md) · [V3 原型](../prototypes/infinite-canvas-v3.html)（一期知识画布/文字 AI/Canvas Skill，后续多模态）
- [Canvas / Flow 审查](canvas-flow-review.md) · [Flow 发版验收](flow-release-acceptance-20261228.md)
- [导图面板解耦](mindmap-decoupled-panel-design.md) · [文件绑定](workbench-mindmap-file-binding-design.md) · [开发验收](mindmap-dev-acceptance-report.md) · [选区范围专项](../mindmap/mindmap-selection-scope-design.md)

## 文件编辑与预览

- [Office 现行编辑实施（GenOffice）](workbench-office-editing-impl-plan.md) · [Word 移植](workbench-word-editing-genoffice-port.md) · [Excel v1](workbench-xlsx-editing-impl.md) / [v2](workbench-xlsx-editing-v2-impl.md) / [v3](workbench-xlsx-editing-v3-impl.md)
- [Office 预览](workbench-office-preview-plan.md) · [HTML 可视化编辑](workbench-html-visual-edit-plan.md)
- [压缩包浏览与解压](workbench-archive-support-plan.md) · [媒体预览](workbench-media-preview-plan.md) · [按需预览扩展](workbench-preview-extension-design.md)
- [PPTX 预览保真分析](pptx-preview-fidelity-analysis.md)

## 浏览器

- [浏览器面板体验](browser-chrome-parity-dev-plan.md) · [文档工作台网页标签](workbench-editor-browser-tab-impl-plan.md) · [浏览器历史保留](browser-history-retention-plan.md)

## 评审、前期方案与原型参考

以下用于回溯设计演变、测试依据或交互对比；实施时优先阅读上方现行方案。

- 工作区：[自由工作台评审](free-workbench-design-review.md) · [主/副栏评审](kb-sidebar-primary-secondary-dev-plan-review.md) · [早期槽位方案](kb-sidebar-slots-redesign-impl-plan.md)
- 编辑器：[BlockNote 实证](blocknote-spike-report.md) · [Lexical 旧能力对照](workbench-lexical-playground-parity.md) · [Office 前期设计](workbench-office-editing-plan.md)
- 导图：[初审](mindmap-spec-audit-report.md) · [复审](mindmap-spec-audit-round2.md) · [第三轮](mindmap-spec-audit-round3.md)
- 画布：[V1](../prototypes/infinite-canvas.html) · [V2](../prototypes/infinite-canvas-v2.html)（均为模拟交互原型）
- 其它原型：[面板清单](../prototypes/kb-panel-inventory-prototype.html) · [知识库侧栏](../prototypes/kb-sidebar-redesign.html) · [笔记工作区](../prototypes/notes-workspace.html) · [统一笔记](../prototypes/workbench-notes-unified.html) · [批注](../prototypes/document-margin-comments.html) · [目录](../prototypes/minimalist-toc-showcase.html) · [Agent Diff](../prototypes/agent-diff-review-prototype.html) · [Markdown Diff](../prototypes/markdown-diff-review.html)
