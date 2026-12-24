// Agent 控制遮罩（browser-use 演出层，纯展示组件）
//
// ── 挂载说明（供 W3 集成）──
// 1. 父容器需 `relative` 定位。web 面板内容区（FreeWebPaneContent 的 flex-1 relative
//    容器）已满足；若挂到 WebTabView 内部（absolute inset-0 容器）同样满足。
// 2. 组件须放在 <webview> 元素之后（DOM 顺序后者居上），叠加 z-20 稳压 webview 与
//    起始页（z-10）；不覆盖面板的标签条/地址栏 chrome。
// 3. 事件订阅由集成方负责：监听 `browseruse:overlay-state`（wcId 匹配 → active/blocking）、
//    `browseruse:cursor-move`（wcId 匹配 → 按契约换算坐标）后驱动 props。
//    坐标换算契约：scale = webview 元素 CSS 宽度 / vw，元素内偏移 (x*scale, y*scale)。
// 4. onRelease 语义：仅退出「接管演出」遮罩（用户重新获得页面操作权），
//    不中止 Agent 任务本身——中止走既有 agent abort 通道。
//
// ── 两层状态 ──
// - active：控制会话级常亮颜色提示。从 Agent 开始操作该面板起持续点亮（跨动作间隔与
//   等待保持）：只有边缘一圈渐变、向内渐隐（中间完全可见），pointer-events-none，不拦截输入。
// - blocking：动作后的输入拦截窗口。拦截全部鼠标/触摸/滚轮/contextmenu 事件与按键
//   （Esc 例外，用于退出接管），叠加边缘深色渐晕、Agent 指针与右上角「接管」按钮。
//   思考间隔与 browser_wait_for 等待期间 blocking=false，用户可直接操作页面。
// - 指针平滑移动（CSS transition），click 播放扩散涟漪 + 徽章收紧脉冲，
//   type 时机器人眨眼 + 徽章呼吸（动画注入于 agentCursorSvg.ts）。
import { memo, useEffect, useRef, useState } from 'react'
import { AppIcon } from '../../icons/AppIcon'
import { AgentCursor, type AgentCursorKind } from './agentCursorSvg'

export interface AgentControlCursorState {
  /** 已换算好的元素内 CSS 像素坐标（换算由集成方完成） */
  x: number
  y: number
  kind: AgentCursorKind
}

export interface AgentControlOverlayProps {
  /** 控制会话常亮发光（跨动作间隔保持点亮） */
  active: boolean
  /** 动作后的输入拦截窗口：拦截键鼠、显示接管控件与 Agent 指针 */
  blocking: boolean
  cursor?: AgentControlCursorState | null
  onRelease: () => void
}

// 涟漪扩散 + 点击收紧动画（注入一次；光标自身的眨眼/呼吸样式在 agentCursorSvg.ts）。
const OVERLAY_STYLE_ID = 'agent-control-overlay-style'
const OVERLAY_STYLE_CSS = `
.agent-cursor-click-pulse .agent-cursor-badge {
  animation: agent-cursor-press-kf 0.3s ease-out;
}
@keyframes agent-cursor-press-kf {
  0% { transform: scale(0.8); }
  100% { transform: scale(1); }
}
@keyframes agent-control-ripple-kf {
  0% { transform: scale(0.22); opacity: 0.9; }
  100% { transform: scale(1); opacity: 0; }
}
.agent-control-ripple {
  animation: agent-control-ripple-kf 0.5s ease-out forwards;
}
/* 常亮颜色提示：边缘一圈紫粉蓝流色，向内渐隐为透明，中间大部分保持可见 */
.agent-control-glow {
  position: absolute;
  inset: 0;
  pointer-events: none;
  overflow: hidden;
}
.agent-control-glow-ring {
  position: absolute;
  inset: 0;
  pointer-events: none;
  background: conic-gradient(
    from var(--angle),
    rgb(var(--color-accent-violet-rgb)),
    rgb(var(--color-accent-pink-rgb)),
    rgb(var(--color-primary-fill-rgb)),
    rgb(var(--color-accent-sky-rgb)),
    rgb(var(--color-accent-violet-rgb))
  );
  opacity: 0.26;
  filter: blur(0.5px);
  -webkit-mask:
    linear-gradient(to bottom, #000 0, transparent 30px),
    linear-gradient(to top, #000 0, transparent 30px),
    linear-gradient(to right, #000 0, transparent 30px),
    linear-gradient(to left, #000 0, transparent 30px);
  -webkit-mask-composite: source-over;
  mask:
    linear-gradient(to bottom, #000 0, transparent 30px),
    linear-gradient(to top, #000 0, transparent 30px),
    linear-gradient(to right, #000 0, transparent 30px),
    linear-gradient(to left, #000 0, transparent 30px);
  mask-composite: add;
  animation: rotate-border 10s linear infinite;
}
@media (prefers-reduced-motion: reduce) {
  .agent-control-glow-ring {
    animation: none;
    --angle: 120deg;
  }
}
`

function ensureOverlayStyle(): void {
  if (document.getElementById(OVERLAY_STYLE_ID)) return
  const styleEl = document.createElement('style')
  styleEl.id = OVERLAY_STYLE_ID
  styleEl.textContent = OVERLAY_STYLE_CSS
  document.head.appendChild(styleEl)
}

function AgentControlGlow(): JSX.Element {
  return (
    <div
      aria-hidden="true"
      data-agent-control-glow="true"
      className="agent-control-glow"
    >
      <div className="agent-control-glow-ring" />
    </div>
  )
}

interface AgentPointerProps {
  cursor: AgentControlCursorState
  ripple?: { key: number; x: number; y: number } | null
}

function AgentPointer({ cursor, ripple }: AgentPointerProps): JSX.Element {
  const transitionDuration = cursor.kind === 'click' ? 110 : 200
  return (
    <div
      aria-hidden="true"
      className={`absolute left-0 top-0 pointer-events-none${
        cursor.kind === 'click' ? ' agent-cursor-click-pulse' : ''
      }`}
      style={{
        transform: `translate(${cursor.x}px, ${cursor.y}px)`,
        transitionProperty: 'transform',
        transitionDuration: `${transitionDuration}ms`,
        transitionTimingFunction: 'ease-out',
        willChange: 'transform'
      }}
    >
      {/* 点击涟漪：以热点为中心向外扩散 */}
      {cursor.kind === 'click' && ripple && (
        <span
          key={ripple.key}
          className="agent-control-ripple absolute rounded-full"
          style={{
            left: ripple.x - cursor.x - 14,
            top: ripple.y - cursor.y - 14,
            width: 28,
            height: 28,
            border: '2px solid rgb(var(--color-primary-rgb) / 0.85)',
            boxShadow: '0 0 6px rgb(var(--color-primary-rgb) / 0.35)'
          }}
        />
      )}
      <AgentCursor kind={cursor.kind} />
    </div>
  )
}

function AgentControlOverlayInner({ active, blocking, cursor, onRelease }: AgentControlOverlayProps): JSX.Element | null {
  const rootRef = useRef<HTMLDivElement | null>(null)
  // 点击涟漪的递增 key：kind='click' 期间同一坐标连击也要重播动画
  const [ripple, setRipple] = useState<{ key: number; x: number; y: number } | null>(null)
  const lastRippleRef = useRef<{ x: number; y: number } | null>(null)
  const showGlow = active || blocking

  useEffect(() => {
    if (!showGlow) return
    ensureOverlayStyle()
  }, [showGlow])

  // 输入拦截窗口内把焦点收进遮罩根节点，保证按键拦截（含 Esc）可靠触发；
  // 窗口结束（含等待期间与接管后）恢复先前焦点，不打断用户原有上下文。
  useEffect(() => {
    if (!blocking) return
    const previous = document.activeElement instanceof HTMLElement ? document.activeElement : null
    rootRef.current?.focus({ preventScroll: true })
    return () => {
      previous?.focus({ preventScroll: true })
    }
  }, [blocking])

  useEffect(() => {
    if (!blocking || !cursor || cursor.kind !== 'click') {
      // 离开 click 态即复位去重基准：下一次点击即使在同一坐标也要重播涟漪
      lastRippleRef.current = null
      return
    }
    const last = lastRippleRef.current
    if (last && Math.hypot(cursor.x - last.x, cursor.y - last.y) < 2) return
    lastRippleRef.current = { x: cursor.x, y: cursor.y }
    setRipple({ key: Date.now() + Math.random(), x: cursor.x, y: cursor.y })
  }, [blocking, cursor])

  // 键盘全量拦截（Esc 例外）：输入拦截窗口内用户输入不得落入页面，
  // Esc 作为明确的退出接管通道放行并触发释放。修饰键组合（Ctrl+C 等）一并吞掉，
  // 避免误触发页面/宿主快捷键。
  useEffect(() => {
    if (!blocking) return
    const onKey = (event: KeyboardEvent): void => {
      if (event.key === 'Escape') {
        event.preventDefault()
        event.stopPropagation()
        onRelease()
        return
      }
      event.preventDefault()
      event.stopPropagation()
    }
    window.addEventListener('keydown', onKey, true)
    window.addEventListener('keyup', onKey, true)
    return () => {
      window.removeEventListener('keydown', onKey, true)
      window.removeEventListener('keyup', onKey, true)
    }
  }, [blocking, onRelease])

  if (!showGlow) return null

  // 仅常亮发光：纯装饰层，不拦截输入也不显示接管控件
  if (!blocking) {
    return (
      <div
        aria-hidden="true"
        data-agent-control-overlay="true"
        className="absolute inset-0 z-20 pointer-events-none select-none"
      >
        <AgentControlGlow />
        {cursor && <AgentPointer cursor={cursor} />}
      </div>
    )
  }

  // 指针/滚轮/触摸/右键全量拦截：swallow 冒泡阶段统一吞掉，接管按钮在自身
  // onClick 中先 stopPropagation，不会误伤控件可用性。
  const swallow = (event: React.SyntheticEvent): void => {
    event.preventDefault()
    event.stopPropagation()
  }

  return (
    <div
      ref={rootRef}
      tabIndex={-1}
      role="presentation"
      data-agent-control-overlay="true"
      aria-label="AI 正在操作此页面"
      className="absolute inset-0 z-20 select-none outline-none"
      style={{ cursor: 'none' }}
      onClick={swallow}
      onDoubleClick={swallow}
      onMouseDown={swallow}
      onMouseUp={swallow}
      onMouseMove={swallow}
      onMouseEnter={swallow}
      onMouseLeave={swallow}
      onWheel={swallow}
      onContextMenu={swallow}
      onPointerDown={swallow}
      onPointerUp={swallow}
      onPointerMove={swallow}
      onTouchStart={swallow}
      onTouchMove={swallow}
      onTouchEnd={swallow}
      onDragStart={swallow}
      onDrop={swallow}
    >
      <AgentControlGlow />
      {/* ── 四边缘深色渐晕：边缘半透明压边，中间完全透明不遮挡观察 ── */}
      <div aria-hidden="true" className="absolute inset-0 pointer-events-none">
        <div
          className="absolute inset-x-0 top-0 h-14"
          style={{ background: 'linear-gradient(to bottom, color-mix(in srgb, var(--overlay-scrim) 22%, transparent), transparent)' }}
        />
        <div
          className="absolute inset-x-0 bottom-0 h-14"
          style={{ background: 'linear-gradient(to top, color-mix(in srgb, var(--overlay-scrim) 22%, transparent), transparent)' }}
        />
        <div
          className="absolute inset-y-0 left-0 w-12"
          style={{ background: 'linear-gradient(to right, color-mix(in srgb, var(--overlay-scrim) 18%, transparent), transparent)' }}
        />
        <div
          className="absolute inset-y-0 right-0 w-12"
          style={{ background: 'linear-gradient(to left, color-mix(in srgb, var(--overlay-scrim) 18%, transparent), transparent)' }}
        />
      </div>

      {/* ── 接管控件（右上角）：唯一可点出口，Esc 等价 ── */}
      <button
        type="button"
        title="接管页面（Esc）——退出 AI 操作演出，Agent 任务继续在后台运行"
        onClick={(event) => {
          event.stopPropagation()
          onRelease()
        }}
        className="absolute top-2.5 right-2.5 z-10 h-7 pl-2 pr-2.5 rounded-full flex items-center gap-1 bg-surface-panel backdrop-blur-sm border border-border-subtle shadow-md text-caption font-medium text-fg-muted hover:bg-surface-solid hover:text-fg-primary hover:border-border-strong transition-colors"
      >
        <AppIcon name="smart_toy" size={14} className="text-primary" />
        接管
        <kbd className="ml-0.5 px-1 rounded border border-border-subtle bg-surface-hover text-tiny font-normal text-fg-muted">
          Esc
        </kbd>
      </button>

      {/* ── Agent 指针演出 ── */}
      {cursor && <AgentPointer cursor={cursor} ripple={ripple} />}
    </div>
  )
}

const AgentControlOverlay = memo(AgentControlOverlayInner)
export default AgentControlOverlay
