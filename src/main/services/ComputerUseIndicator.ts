import { BrowserWindow, screen } from 'electron'

const HIDE_DELAY_MS = 900
const FADE_MS = 420

const OVERLAY_HTML = `<!doctype html>
<html>
<head>
<meta charset="utf-8">
<meta http-equiv="Content-Security-Policy" content="default-src 'none'; style-src 'unsafe-inline'">
<style>
  html, body {
    width: 100%;
    height: 100%;
    margin: 0;
    overflow: hidden;
    background: transparent;
  }
  body {
    opacity: 0;
    animation: cu-enter 420ms ease-out both;
  }
  body.leaving {
    animation: cu-leave 420ms ease-in both;
  }
  .glow {
    position: fixed;
    inset: 0;
    pointer-events: none;
    box-shadow:
      inset 0 0 30px 3px rgba(59, 130, 246, 0.44),
      inset 0 0 90px 16px rgba(219, 39, 119, 0.22),
      inset 0 0 2px 1px rgba(96, 165, 250, 0.82);
    animation: cu-breathe 2.8s ease-in-out infinite;
  }
  @keyframes cu-enter {
    from { opacity: 0; }
    to { opacity: 1; }
  }
  @keyframes cu-leave {
    from { opacity: 1; }
    to { opacity: 0; }
  }
  @keyframes cu-breathe {
    0%, 100% { opacity: 0.58; }
    50% { opacity: 1; }
  }
  @media (prefers-reduced-motion: reduce) {
    .glow { animation: none; opacity: 0.82; }
    body, body.leaving { animation-duration: 1ms; }
  }
</style>
</head>
<body><div class="glow"></div></body>
</html>`

/**
 * Computer Use 运行时的屏幕边缘提示层：点击穿透、不抢焦点、覆盖全部显示器。
 * 由 Agent 会话在 CUA 命令获准执行时点亮，会话结束或异常退出后渐隐并销毁窗口。
 */
export class ComputerUseIndicator {
  private readonly activeSessions = new Set<string>()
  private windows: BrowserWindow[] = []
  private creating = false
  private disposed = false
  private hideTimer: ReturnType<typeof setTimeout> | null = null
  private destroyTimer: ReturnType<typeof setTimeout> | null = null

  public begin(sessionId: string): void {
    if (this.disposed) return
    this.activeSessions.add(sessionId)
    this.clearTimers()
    this.windows = this.windows.filter((window) => !window.isDestroyed())
    if (this.windows.length > 0) {
      for (const window of this.windows) {
        void window.webContents
          .executeJavaScript("document.body.classList.remove('leaving')")
          .catch(() => undefined)
        window.showInactive()
      }
      return
    }
    void this.createOverlays()
  }

  public end(sessionId: string): void {
    const wasActive = this.activeSessions.delete(sessionId)
    if (!wasActive) return
    if (this.activeSessions.size > 0) return
    this.clearTimers()
    this.hideTimer = setTimeout(() => {
      this.hideTimer = null
      if (this.activeSessions.size === 0) this.hideWindows()
    }, HIDE_DELAY_MS)
  }

  public async dispose(): Promise<void> {
    this.disposed = true
    this.activeSessions.clear()
    this.clearTimers()
    for (const window of this.windows) {
      if (!window.isDestroyed()) window.destroy()
    }
    this.windows = []
  }

  private async createOverlays(): Promise<void> {
    if (this.creating || this.disposed) return
    this.creating = true
    try {
      const displays = screen.getAllDisplays()
      for (const display of displays) {
        if (this.disposed || this.activeSessions.size === 0) break
        let window: BrowserWindow | null = null
        try {
          window = new BrowserWindow({
            x: display.bounds.x,
            y: display.bounds.y,
            width: display.bounds.width,
            height: display.bounds.height,
            show: false,
            frame: false,
            transparent: true,
            backgroundColor: '#00000000',
            resizable: false,
            movable: false,
            minimizable: false,
            maximizable: false,
            fullscreenable: false,
            focusable: false,
            skipTaskbar: true,
            hasShadow: false,
            webPreferences: {
              sandbox: true,
              contextIsolation: true,
              nodeIntegration: false,
              backgroundThrottling: false,
              spellcheck: false
            }
          })
          this.windows.push(window)
          window.setIgnoreMouseEvents(true)
          window.setAlwaysOnTop(true, 'screen-saver')
          if (process.platform === 'darwin') {
            window.setVisibleOnAllWorkspaces(true, { visibleOnFullScreen: true })
          }
          window.once('closed', () => {
            this.windows = this.windows.filter((item) => item !== window)
          })
          await window.loadURL(`data:text/html;charset=utf-8,${encodeURIComponent(OVERLAY_HTML)}`)
          if (!this.disposed && this.activeSessions.size > 0 && !window.isDestroyed()) {
            window.showInactive()
          }
        } catch {
          if (window && !window.isDestroyed()) window.destroy()
        }
      }
    } catch {
      for (const window of this.windows) {
        if (!window.isDestroyed()) window.destroy()
      }
      this.windows = []
    } finally {
      this.creating = false
      if (this.disposed || this.activeSessions.size === 0) {
        for (const window of this.windows) {
          if (!window.isDestroyed()) window.destroy()
        }
        this.windows = []
      }
    }
  }

  private hideWindows(): void {
    if (this.windows.length === 0) return
    for (const window of this.windows) {
      if (window.isDestroyed()) continue
      void window.webContents
        .executeJavaScript("document.body.classList.add('leaving')")
        .catch(() => undefined)
    }
    this.destroyTimer = setTimeout(() => {
      this.destroyTimer = null
      for (const window of this.windows) {
        if (!window.isDestroyed()) window.destroy()
      }
      this.windows = []
    }, FADE_MS)
  }

  private clearTimers(): void {
    if (this.hideTimer) clearTimeout(this.hideTimer)
    if (this.destroyTimer) clearTimeout(this.destroyTimer)
    this.hideTimer = null
    this.destroyTimer = null
  }
}
