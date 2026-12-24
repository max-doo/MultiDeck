// Agent 控制指针：browser-use「AI 正在操作浏览器面板」场景的光标演出图形。
//
// 设计要点：
// - 圆润经典箭头指针（computer use 风格，带尾部与内凹缺口）：主题蓝填充
//   （取 --color-primary-rgb）+ 白色描边 + 柔和外发光，深浅底都可辨；
// - 热点（指针尖端）固定于 SVG 坐标 (0,0)：叠加层按换算后的 CSS 像素坐标直接
//   translate(x, y) 定位即可，无需额外偏移（坐标换算契约见
//   docs/agent/browser-use-impl-contract.md 第三节）。
//
// 使用形态：React 组件（Overlay 直接渲染）。文件名保持 .ts（契约指定），
// 内部用 createElement 书写；若未来需要把光标注入 webview 内部，
// 可另行导出字符串结构，本期契约未要求。
import { createElement, type CSSProperties } from 'react'

export type AgentCursorKind = 'move' | 'click' | 'type'

export interface AgentCursorProps {
  /** 光标纵向基准尺寸（箭头高度，px） */
  size?: number
  /**
   * 动作语义：
   * - move：常态；
   * - click：涟漪反馈由 Overlay 在热点处另行播放，光标本体不变；
   * - type：输入态（与 move 同样式，保持指针位置可见）。
   */
  kind?: AgentCursorKind
  className?: string
  style?: CSSProperties
}

/** 坐标系 22×27；保持与路径等比，宽度按高度折算。 */
const VIEWBOX_WIDTH = 22
const VIEWBOX_HEIGHT = 27

// 圆润经典箭头轮廓（尖端、右翼、内凹缺口、左尾俱全），热点在 (0,0)；
// 左侧与底部少量负坐标越出视图框，由 svg overflow:visible 正常绘制。
const POINTER_PATH =
  'M0.8 0.6 L15.6 13.5 Q16.8 14.6 15.4 15.4 L8.8 15.9 Q6.4 16.4 5.2 17.8 L2.1 22.1 Q0.9 23.7 -0.8 23.5 L-1.5 23.2 L-2.7 2.2 Q-2.7 1.1 -1.5 0.7 Z'

// 主题色填充与外发光走 CSS 变量，随明暗主题联动。
const CURSOR_STYLE_CSS = `
.agent-cursor-svg {
  filter: drop-shadow(0 0 5px rgb(var(--color-primary-rgb) / 0.6));
}
.agent-cursor-fill {
  fill: rgb(var(--color-primary-rgb));
}
`

export function AgentCursor({ size = 32, className, style }: AgentCursorProps): JSX.Element {
  return createElement(
    'svg',
    {
      width: (size * VIEWBOX_WIDTH) / VIEWBOX_HEIGHT,
      height: size,
      viewBox: `0 0 ${VIEWBOX_WIDTH} ${VIEWBOX_HEIGHT}`,
      fill: 'none',
      className: `agent-cursor-svg${className ? ` ${className}` : ''}`,
      style: { overflow: 'visible', display: 'block', ...style },
      'aria-hidden': true
    },
    // 白色描边托底：深底剥出轮廓，并给指针圆润的白色边
    createElement('path', {
      d: POINTER_PATH,
      fill: '#ffffff',
      stroke: 'rgba(255, 255, 255, 0.96)',
      strokeWidth: 4.2,
      strokeLinejoin: 'round'
    }),
    // 主题色箭头本体
    createElement('path', {
      d: POINTER_PATH,
      className: 'agent-cursor-fill',
      strokeWidth: 2.4,
      strokeLinejoin: 'round'
    }),
    createElement('style', null, CURSOR_STYLE_CSS)
  )
}

export default AgentCursor
