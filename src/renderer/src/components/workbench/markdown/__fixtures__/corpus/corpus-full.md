---
title: 全语法综合语料
tags:
  - markdown
  - fixture
---

# 标题一 Heading One

这是一个普通段落，包含**粗体**、*斜体*、~~删除线~~、`行内代码`、==高亮== 和<u>下划线</u>。
同段第二行硬换行测试，包含上标 H<sup>2</sup>O 和下标 x<sub>1</sub>。

## 标题二

- 无序列表项一
- 无序列表项二
  - 嵌套子项
  - 嵌套子项二
- 无序列表项三

1. 有序列表第一
2. 有序列表第二
3. 有序列表第三

- [ ] 待办未完成
- [x] 待办已完成

> 引用块第一行
> 引用块第二行
>
> 引用块第二段

```typescript
function hello(name: string): string {
  return `hello ${name}`
}
```

```plain
无语言代码块
```

| 列一 | 列二 | 列三 |
| --- | --- | --- |
| a1 | b1 | c1 |
| a2 | b2 | c2 |

行内公式 $E = mc^2$ 与行间公式：

$$
\int_0^1 x^2 dx = \frac{1}{3}
$$

脚注引用示例[^1]与另一个[^note]。

[^1]: 第一条脚注定义内容

[^note]: 第二条脚注 *含斜体* 内容

双链测试 [[另一个文档]] 与 [[docs/说明.md|自定义显示名]]。

引文测试 [@smith2020] 与 [see @smith2020, p. 3]。

HTML 注释 <!-- 这是一条注释 --> 测试。

裸链接测试 https://example.com/path?q=1 与 [文本链接](https://example.com/link)。

本地文件链接 [下载附件](assets/report%20final.pdf)。

<table>
<thead>
<tr><th>HTML表头一</th><th>HTML表头二</th></tr>
</thead>
<tbody>
<tr><td>x</td><td>y</td></tr>
</tbody>
</table>

***

![图片alt](assets/pasted%20image%20one.png "图片标题")

![无标题图](assets/plain.png){#fig-sample width=50%}

---

结尾段落。
