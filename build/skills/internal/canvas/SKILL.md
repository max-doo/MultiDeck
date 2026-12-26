---
name: canvas
description: "在工作区中生成或整理 MultiDeck 无限画布（.canvas，JSON Canvas 1.0 + MultiDeck v3）。当用户要求把资料整理成白板框架、知识地图、项目看板或新建 .canvas 时使用；通过随包排版脚本计算无重叠坐标，禁止手写二维像素坐标。"
---

# 无限画布（.canvas）生成与排版

MultiDeck 的 `.canvas` 文件兼容 [JSON Canvas 1.0](https://jsoncanvas.org/spec/1.0/)，扩展位于 `multideck`（`version: 3`）。

## 核心铁律

1. **绝不手写像素坐标**：超过 6–8 张卡片时，LLM 直接算 `x/y/width/height` 极易重叠或越出分组。必须编写逻辑结构 JSON，再调用随包确定性脚本 `scripts/layout_canvas.mjs` 生成最终 `.canvas`。
2. **工作区相对 POSIX 路径**：所有 `file` 节点引用必须相对于工作区根目录，使用 `/`，禁止绝对路径和 `..` 路径逃逸。
3. **AI 节点保持草稿态**：脚本会将所有 `ai-node` 强制写入 `editing: true`、`current: null`（草稿），绝不替用户发起外部模型计费调用。

## 工作流

1. 先浏览用户指定目录或文档，提炼核心资料路径、主题分组、要点文本卡片与关系连线。
2. 写入临时逻辑图 JSON（如 `<workspace>/.multideck/tmp-canvas-spec.json`），结构如下：

```json
{
  "layout": "left-to-right",
  "groups": [
    { "id": "g1", "label": "1. 输入资料", "color": "5", "nodeIds": ["d1", "d2"] },
    { "id": "g2", "label": "2. 核心归纳", "color": "4", "nodeIds": ["t1"] },
    { "id": "g3", "label": "3. AI 草稿", "color": "6", "nodeIds": ["ai1"] }
  ],
  "nodes": [
    { "id": "d1", "type": "file", "file": "项目资料/设计任务书.md" },
    { "id": "d2", "type": "file", "file": "参考图/方案草图.png" },
    { "id": "t1", "type": "text", "text": "## 核心矛盾\n提炼的关键约束与目标。" },
    {
      "id": "ai1",
      "type": "ai",
      "output": "map",
      "prompt": "根据左侧资料与核心矛盾生成三级大纲导图。",
      "inputs": ["d1", "t1"]
    }
  ],
  "edges": [
    { "from": "d1", "to": "t1", "label": "约束依据" }
  ]
}
```

支持的 `layout` 模板：
- `left-to-right`（默认）：按分组顺序横向分列（输入 → 归纳 → 产出）。
- `section-grid`：多分组 2 列网格排布，适合知识框架与学习地图。
- `hub-and-spoke`：第一个分组居左/中，其余分组环绕或右列展开。

3. 运行排版脚本（无需 Python 或 npm，直接复用宿主 `node`）：

```powershell
node "<本技能目录>/scripts/layout_canvas.mjs" --workspace "<工作区绝对路径>" --output "<相对路径.canvas>" --input "<spec.json>"
```

4. 删除临时 `spec.json`，并在回复中简要告知生成的分组数、节点数与文件路径。若目标 `.canvas` 正处于打开且未修改状态，工作台会自动重载刷新。
