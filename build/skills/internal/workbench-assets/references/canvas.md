> Created: 2026-12-27 15:42 (+08:00)

# 无限画布（.canvas）

画布使用 JSON Canvas 1.0 和 MultiDeck v3 扩展。先整理内容与关系，再由排版脚本计算坐标和尺寸。不要手写像素坐标。

## 准备逻辑图

浏览用户指定的资料。需要打开原文时用 `file`，突出关键结论时用 `text`，需要用户后续发起生成时用 `ai`。AI 节点保持草稿态（`editing: true`、`current: null`），不要自动发起模型调用。

输出文件和 `file` 节点都使用相对于工作区根目录的路径，用 `/` 分隔，禁止绝对路径和 `..`。节点 ID 须唯一，分组成员、连线和 AI 输入均引用已有节点 ID。

把逻辑图写入本次任务专用的临时 JSON 文件，替换示例中的文件路径和内容。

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

按内容选择 `layout`。

- `left-to-right`（默认）按分组顺序从左到右排列，适合展示流程。
- `section-grid` 按两列排列分组，适合知识地图或看板。
- `hub-and-spoke` 将首组置于左侧，其余分组在右侧纵向排列。

## 生成画布

脚本会写入整个文件。整理已有画布时先读取原文件，避免丢失既有内容和 AI 历史。无法完整保留时另存新文件。

从本技能根目录（`SKILL.md` 所在目录）定位脚本，使用绝对路径运行。

```powershell
node "<技能根目录>/scripts/layout_canvas.mjs" --workspace "<工作区绝对路径>" --output "<相对路径.canvas>" --input "<临时 JSON 绝对路径>"
```

检查脚本返回的 `ok`、`output`、`groupCount` 和 `nodeCount`。成功后清理本次创建的临时文件，告知画布相对路径、分组数和节点数。
