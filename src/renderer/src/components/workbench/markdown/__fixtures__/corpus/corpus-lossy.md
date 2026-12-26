# 有损项对照语料

**粗体_嵌套斜体_混合**

Setext 标题一
=============

Setext 标题二
-------------

> 外层引用
> > 内层引用
> 回到外层

松散列表（空行分隔）：

- 第一项

- 第三项

行内 HTML <span style="color:red">红色</span> 混排

<div class="custom">
块级 HTML 内容
</div>

多行段内含\*跨行星号
未闭合斜体标记\*

_下划线斜体_

> ## 引用内标题

<https://example.com/autolink>

空链接 []() 与空图片 ![]()

[参考式链接][ref1] 与 [折叠参考][] 与 [快捷参考]

[ref1]: https://example.com/ref1
[折叠参考]: https://example.com/collapsed
[快捷参考]: https://example.com/shortcut

极端缩进：

    四空格缩进代码块
    第二行

- 列表内缩进代码块

    ```
    fenced in list
    ```

混合列表标记：

- 星号项
+ 加号项
* 乘号项

两空格嵌套：

- 一级
  - 二级两空格

制表符嵌套：

- 一级
	- 制表符二级

- [X] 大写待办
- [] 伪待办

波浪线围栏：

~~~js
const x = 1
~~~

列数不齐表格：

| a | b |
| --- | --- |
| 1 |
| 1 | 2 | 3 |

连续空行：

段落一



段落二

脚注多行定义：

[^a]: 第一行

    延续行内容

图片尖括号 ![alt](<./my img.png>)

多行 HTML 注释：

<!--
注释内容
-->
