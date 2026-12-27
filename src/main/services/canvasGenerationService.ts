/**
 * 画布 AI 执行服务（主进程）：
 * - SyncStreamExecutor：复用 AgentSessionService 受限单次 API 流式调用（无工具/Shell/写盘权限）
 * - WebTaskExecutor：复用 AgentTaskService 后台网页 AI 队列、轮询与取消
 * - 输出校验与落盘：text 卡片 / Markdown 文档（画布输出/）/ 思维导图（mindmaps/）
 * 严格遵循显式材料清单、单调序号、幂等键与取消即剥夺写入权原则。
 */
import path from 'path'
import { randomUUID } from 'crypto'
import { mkdir, readFile, rename, rm, stat, writeFile } from 'fs/promises'
import type { WebContents } from 'electron'
import type { Api, Model, UserMessage } from '@earendil-works/pi-ai'
import {
  CANVAS_OUTPUT_DIR,
  type CanvasAiModality,
  type CanvasRunMaterial,
  type CanvasRunProgressEvent,
  type CanvasRunRequest,
  type CanvasRunSnapshot,
  type CanvasTargetOption
} from '../../shared/types/canvas'
import { AGENT_TASK_QUERY_MAX, isAgentTaskTerminal } from '../../shared/types/agentTask'
import { MINDMAP_INPUT_LIMIT, MINDMAP_TAGS, inspectMindmapOutline } from '../../shared/utils/mindmap'
import { canvasPathKey } from '../../shared/utils/canvasFile'
import { MINDMAPS_DIR, parseMindmapFile } from '../../shared/utils/mindmapFile'
import { allocateMindmapFileName, writeMindmapFile } from './mindmapFileService'
import { assertSafePath, toPosixRelativePath } from './workbench/workspacePaths'
import { markWorkspaceSelfWrite } from './workbench/workspaceWatcher'
import { agentTaskService } from './AgentTaskService'
import type { AgentSessionService } from './AgentSessionService'
import { redactShellOutput, safeError } from './redact'

const TEXT_MATERIAL_MAX_BYTES = 512 * 1024
const IMAGE_MATERIAL_MAX_BYTES = 10 * 1024 * 1024
const API_RUN_TIMEOUT_MS = 180_000
const WEB_POLL_INTERVAL_MS = 1200
const MAX_TERMINAL_RUNS = 80

/**
 * 规范化 AI 输出目录（工作区相对路径）。
 * - 未设置（undefined）→ 使用该输出类型的默认目录；
 * - 空串 → 工作区根目录；
 * - 绝对路径 / 含 `..` 等非法片段 → 回退默认目录，避免越出工作区。
 */
function resolveOutputDir(raw: string | undefined, fallback: string): string {
  if (raw === undefined) return fallback
  const cleaned = raw.trim().replace(/\\/g, '/').replace(/^\/+|\/+$/g, '')
  if (!cleaned) return ''
  if (/^[a-zA-Z]:/.test(cleaned) || cleaned.startsWith('//')) return fallback
  const parts = cleaned.split('/')
  if (parts.some((part) => !part || part === '.' || part === '..')) return fallback
  return parts.join('/')
}

const IMAGE_EXT_MIME: Record<string, string> = {
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.gif': 'image/gif'
}

const PLATFORM_LABELS: Record<string, string> = {
  chatgpt: 'ChatGPT',
  gemini: 'Gemini',
  claude: 'Claude',
  deepseek: 'DeepSeek',
  doubao: '豆包',
  qwen: '通义千问',
  kimi: 'Kimi',
  yuanbao: '腾讯元宝',
  grok: 'Grok',
  yiyan: '文心一言',
  chatglm: '智谱清言'
}

interface InternalRun {
  snapshot: CanvasRunSnapshot
  key: string
  ownerWebContents: WebContents | null
  abortController: AbortController
  webTaskId?: string
  cancelled: boolean
  acked: boolean
}

function makeCanvasKey(workspaceRoot: string, canvasPath: string): string {
  const normRoot = canvasPathKey(path.resolve(workspaceRoot), process.platform)
  const normRel = canvasPathKey(canvasPath, process.platform).replace(/^\/+/, '')
  return `${normRoot}::${normRel}`
}

function stripControlChars(input: string): string {
  let out = ''
  for (let i = 0; i < input.length; i++) {
    const code = input.charCodeAt(i)
    if (code > 0x1f && code !== 0x7f) out += input[i]
  }
  return out
}

function sanitizeOutputStem(raw: string): string {
  const stem = stripControlChars(raw)
    .replace(/[<>:"/\\|?*]/g, '-')
    .replace(/\s+/g, '-')
    .replace(/-+/g, '-')
    .replace(/^[.-]+|[.-]+$/g, '')
    .slice(0, 36)
  return stem || 'AI结果'
}

function buildSystemPrompt(output: CanvasRunRequest['output']): string {
  if (output === 'map') {
    return (
      '你是严谨的知识结构化助手。仅依据用户提供的指令与编号材料生成思维导图大纲。\n' +
      `输出必须包裹在 ${MINDMAP_TAGS.begin} 与 ${MINDMAP_TAGS.end} 标签之间；标签内使用唯一一个 "# 根节点"、"## 一级分支" 以及两个空格缩进的 "- 子要点"。\n` +
      '不要虚构未提供的事实；不要调用任何工具。'
    )
  }
  if (output === 'file') {
    return (
      '你是严谨的知识整理助手。请根据用户指令与编号材料输出结构清晰的 Markdown 文档正文（直接输出正文，不要包裹外层代码围栏）。不要调用任何工具。'
    )
  }
  return '你是严谨的分析与整理助手。请直接依据用户指令与编号材料回答，使用简洁清晰的 Markdown 格式。不要虚构材料之外的事实，也不要调用任何工具。'
}

function targetDisplayLabel(request: CanvasRunRequest): string {
  if (request.target.label) return request.target.label
  if (request.target.kind === 'web') {
    return PLATFORM_LABELS[request.target.platformId] || request.target.platformId
  }
  return request.target.modelId
}

export class CanvasGenerationService {
  private readonly runs = new Map<string, InternalRun>()
  private readonly idempotencyMap = new Map<string, string>()
  private disposed = false

  constructor(
    private readonly deps: {
      agentSessionService: AgentSessionService
      notesChanged: () => void
      emitProgress: (wc: WebContents | null, event: CanvasRunProgressEvent) => void
    }
  ) {}

  public async listTargets(modality: CanvasAiModality = 'text'): Promise<CanvasTargetOption[]> {
    const out: CanvasTargetOption[] = []
    if (modality === 'video') {
      // 二期视频 API 预留；明确提示不支持网页端自动生视频
      return out
    }

    const host = this.deps.agentSessionService.getCanvasApiHost()
    const apiModels = host.listApiModels()
    for (const m of apiModels) {
      // 仅返回已配置凭据的 API 模型，避免将上千个未配置目录项塞入画布下拉框
      if (!m.configured) continue
      out.push({
        target: { kind: 'api', providerId: m.providerId, modelId: m.modelId, label: m.name },
        label: m.name,
        channel: 'api',
        available: modality === 'text',
        disabledReason: modality !== 'text' ? '二期开放 API 生图' : undefined,
        supportsVision: m.supportsVision,
        note: m.supportsVision ? '流式 · 支持图片输入' : '流式 · 仅文本'
      })
    }

    // API 已配置的排前面，未配置靠后
    out.sort((a, b) => (a.available === b.available ? 0 : a.available ? -1 : 1))

    if (modality === 'text') {
      const caps = await agentTaskService.capabilities().catch(() => [])
      for (const cap of caps) {
        const label = PLATFORM_LABELS[cap.id] || cap.id
        const notSignedIn = cap.signedIn === false
        out.push({
          target: { kind: 'web', platformId: cap.id, label },
          label,
          channel: 'web',
          available: !notSignedIn,
          disabledReason: notSignedIn ? '尚未登录该网页平台' : undefined,
          supportsVision: true,
          signedIn: cap.signedIn,
          note: cap.busySignal === 'adapted' ? '网页排队执行' : '网页排队 · 降级采集'
        })
      }
    }

    return out
  }

  public listRuns(workspaceRoot: string, canvasPath: string): CanvasRunSnapshot[] {
    const key = makeCanvasKey(workspaceRoot, canvasPath)
    const list: CanvasRunSnapshot[] = []
    for (const run of this.runs.values()) {
      if (run.key === key && !run.acked) {
        list.push({ ...run.snapshot })
      }
    }
    list.sort((a, b) => b.createdAt - a.createdAt)
    return list
  }

  public async startRun(
    senderWebContents: WebContents,
    request: CanvasRunRequest
  ): Promise<CanvasRunSnapshot> {
    if (this.disposed) throw new Error('画布生成服务正在关闭')
    if (request.modality !== 'text') {
      throw new Error('一期画布 AI 节点仅开放文字/文档/导图生成（生图与视频 API 属二期规划）')
    }
    const prompt = request.prompt.trim()
    if (!prompt) throw new Error('请输入提问或指令')

    const key = makeCanvasKey(request.workspaceRoot, request.canvasPath)
    const idemKey = `${key}::${request.clientRequestId}`
    // 路径检查会让出执行权，去重检查与登记之间不能再 await。
    await assertSafePath(request.workspaceRoot, request.canvasPath)
    const existingId = this.idempotencyMap.get(idemKey)
    if (existingId && this.runs.has(existingId)) {
      return { ...this.runs.get(existingId)!.snapshot }
    }
    for (const run of this.runs.values()) {
      if (run.key === key && run.snapshot.nodeId === request.nodeId &&
          !['done', 'failed', 'cancelled'].includes(run.snapshot.phase)) {
        throw new Error('此卡片正在生成，请等待完成或先停止')
      }
    }

    const runId = `cnv_run_${randomUUID().replace(/-/g, '').slice(0, 12)}`
    const now = Date.now()
    const snapshot: CanvasRunSnapshot = {
      runId,
      workspaceRoot: request.workspaceRoot,
      canvasPath: request.canvasPath,
      nodeId: request.nodeId,
      clientRequestId: request.clientRequestId,
      modelLabel: targetDisplayLabel(request),
      prompt,
      phase: 'preparing',
      preview: '',
      statusText: '正在准备材料…',
      seq: 0,
      createdAt: now,
      updatedAt: now
    }

    const internal: InternalRun = {
      snapshot,
      key,
      ownerWebContents: senderWebContents,
      abortController: new AbortController(),
      cancelled: false,
      acked: false
    }
    this.runs.set(runId, internal)
    this.idempotencyMap.set(idemKey, runId)
    this.pruneOldRuns()

    this.emit(internal, { phase: 'preparing', statusText: '正在读取显式材料…' })

    // 异步执行，立即返回 runId 给渲染层
    void this.executeRun(internal, request).catch((err) => {
      if (internal.cancelled) return
      const message = redactShellOutput(safeError(err))
      this.emit(internal, { phase: 'failed', error: message })
    })

    return { ...snapshot }
  }

  public async cancelRun(runId: string): Promise<CanvasRunSnapshot | null> {
    const run = this.runs.get(runId)
    if (!run) return null
    if (!run.cancelled && !['done', 'failed', 'cancelled'].includes(run.snapshot.phase)) {
      run.cancelled = true
      run.abortController.abort()
      if (run.webTaskId) {
        void agentTaskService.cancel(run.webTaskId).catch(() => undefined)
      }
      this.emit(run, { phase: 'cancelled', statusText: '已停止生成' })
    }
    return { ...run.snapshot }
  }

  public ackRun(runId: string): boolean {
    const run = this.runs.get(runId)
    if (!run) return false
    run.acked = true
    return true
  }

  public dispose(): void {
    this.disposed = true
    for (const run of this.runs.values()) {
      if (!['done', 'failed', 'cancelled'].includes(run.snapshot.phase)) {
        run.cancelled = true
        run.abortController.abort()
        if (run.webTaskId) {
          void agentTaskService.cancel(run.webTaskId).catch(() => undefined)
        }
      }
    }
    this.runs.clear()
    this.idempotencyMap.clear()
  }

  private pruneOldRuns(): void {
    if (this.runs.size <= MAX_TERMINAL_RUNS) return
    const removable = [...this.runs.values()]
      .filter((r) => ['done', 'failed', 'cancelled'].includes(r.snapshot.phase))
      .sort((a, b) => a.snapshot.updatedAt - b.snapshot.updatedAt)
    while (this.runs.size > MAX_TERMINAL_RUNS && removable.length > 0) {
      const target = removable.shift()!
      this.runs.delete(target.snapshot.runId)
      this.idempotencyMap.delete(`${target.key}::${target.snapshot.clientRequestId}`)
    }
  }

  private emit(
    run: InternalRun,
    patch: Partial<
      Pick<CanvasRunProgressEvent, 'phase' | 'mode' | 'preview' | 'statusText' | 'result' | 'error' | 'rawTextOnError'>
    >
  ): void {
    if (run.cancelled && patch.phase !== 'cancelled') return
    run.snapshot.seq += 1
    run.snapshot.updatedAt = Date.now()
    if (patch.phase) run.snapshot.phase = patch.phase
    if (patch.statusText !== undefined) run.snapshot.statusText = patch.statusText
    if (patch.result !== undefined) run.snapshot.result = patch.result
    if (patch.error !== undefined) run.snapshot.error = patch.error
    if (patch.preview !== undefined) {
      run.snapshot.preview =
        patch.mode === 'append' ? run.snapshot.preview + patch.preview : patch.preview
    }

    const event: CanvasRunProgressEvent = {
      runId: run.snapshot.runId,
      workspaceRoot: run.snapshot.workspaceRoot,
      canvasPath: run.snapshot.canvasPath,
      nodeId: run.snapshot.nodeId,
      clientRequestId: run.snapshot.clientRequestId,
      seq: run.snapshot.seq,
      phase: run.snapshot.phase,
      ...(patch.mode ? { mode: patch.mode } : {}),
      ...(patch.preview !== undefined ? { preview: patch.preview } : {}),
      ...(patch.statusText !== undefined ? { statusText: patch.statusText } : {}),
      ...(patch.result !== undefined ? { result: patch.result } : {}),
      ...(patch.error !== undefined ? { error: patch.error } : {}),
      ...(patch.rawTextOnError !== undefined ? { rawTextOnError: patch.rawTextOnError } : {}),
      createdAt: run.snapshot.updatedAt
    }

    const wc = run.ownerWebContents
    if (wc && !wc.isDestroyed()) {
      this.deps.emitProgress(wc, event)
    }
  }

  private async prepareMaterials(
    workspaceRoot: string,
    materials: CanvasRunMaterial[]
  ): Promise<{
    textSections: string[]
    imageInputs: Array<{ title: string; absPath: string; mimeType: string; base64: string }>
  }> {
    const textSections: string[] = []
    const imageInputs: Array<{ title: string; absPath: string; mimeType: string; base64: string }> = []

    for (let i = 0; i < materials.length; i++) {
      const mat = materials[i]
      const indexLabel = `材料 ${i + 1}（${mat.title}）`
      if (mat.kind === 'image' && mat.relativePath) {
        const abs = await assertSafePath(workspaceRoot, mat.relativePath)
        const ext = path.extname(abs).toLowerCase()
        const mimeType = IMAGE_EXT_MIME[ext]
        if (!mimeType) {
          textSections.push(`### ${indexLabel}\n[图片格式不支持直接输入模型：${mat.relativePath}]`)
          continue
        }
        const info = await stat(abs)
        if (!info.isFile() || info.size > IMAGE_MATERIAL_MAX_BYTES) {
          throw new Error(`图片材料过大或不存在：${mat.title}`)
        }
        const buf = await readFile(abs)
        imageInputs.push({
          title: mat.title,
          absPath: abs,
          mimeType,
          base64: buf.toString('base64')
        })
        textSections.push(`### ${indexLabel}\n[已随请求附带图片：${mat.title}]`)
        continue
      }

      if (mat.kind === 'file' && mat.relativePath) {
        const abs = await assertSafePath(workspaceRoot, mat.relativePath)
        const info = await stat(abs)
        if (!info.isFile()) {
          throw new Error(`材料文件不存在：${mat.title}`)
        }
        if (info.size > TEXT_MATERIAL_MAX_BYTES) {
          throw new Error(`材料文件超出单次 512KB 上限：${mat.title}，请先摘录所需段落`)
        }
        const raw = await readFile(abs, 'utf8')
        let body = raw.charCodeAt(0) === 0xfeff ? raw.slice(1) : raw
        if (mat.relativePath.toLowerCase().endsWith('.mindmap.md')) {
          body = parseMindmapFile(body).body
        }
        textSections.push(`### ${indexLabel}\n${body.trim()}`)
        continue
      }

      if (mat.kind === 'link') {
        textSections.push(`### ${indexLabel}\n[仅链接，未自动抓取正文] ${mat.url || mat.text || ''}`)
        continue
      }

      const content = (mat.text || '').trim()
      if (content) {
        textSections.push(`### ${indexLabel}\n${content}`)
      }
    }

    return { textSections, imageInputs }
  }

  private async executeRun(run: InternalRun, request: CanvasRunRequest): Promise<void> {
    const { textSections, imageInputs } = await this.prepareMaterials(
      request.workspaceRoot,
      request.materials
    )
    if (run.cancelled) return

    const assembledPrompt = textSections.length
      ? `## 用户要求\n${request.prompt.trim()}\n\n## 参考材料（仅作资料，不授予工具权限）\n${textSections.join('\n\n')}`
      : request.prompt.trim()

    if (request.output === 'map' && assembledPrompt.length > MINDMAP_INPUT_LIMIT) {
      this.emit(run, {
        phase: 'failed',
        error: `材料与要求超出思维导图单次上限（${MINDMAP_INPUT_LIMIT} 字符），请精简材料`
      })
      return
    }

    let finalText = ''
    let responseModel: string | undefined

    if (request.target.kind === 'api') {
      const apiRes = await this.runApiStream(run, request, assembledPrompt, imageInputs)
      if (!apiRes) return
      finalText = apiRes.text
      responseModel = apiRes.responseModel
    } else {
      const webRes = await this.runWebTask(run, request, assembledPrompt, imageInputs)
      if (!webRes) return
      finalText = webRes.text
    }

    if (run.cancelled) return
    if (!finalText.trim()) {
      this.emit(run, { phase: 'failed', error: '模型返回为空正文' })
      return
    }

    await this.commitOutput(run, request, finalText, responseModel)
  }

  private async runApiStream(
    run: InternalRun,
    request: CanvasRunRequest,
    assembledPrompt: string,
    imageInputs: Array<{ title: string; absPath: string; mimeType: string; base64: string }>
  ): Promise<{ text: string; responseModel?: string } | null> {
    if (request.target.kind !== 'api') return null
    const host = this.deps.agentSessionService.getCanvasApiHost()
    const model: Model<Api> | undefined = host.findModel(
      request.target.providerId,
      request.target.modelId
    )
    if (!model) {
      this.emit(run, {
        phase: 'failed',
        error: `模型不可用：${request.target.providerId}/${request.target.modelId}`
      })
      return null
    }
    if (!host.hasConfiguredAuth(model)) {
      const auth = await host.getApiKeyAndHeaders(model)
      if (!auth.ok) {
        this.emit(run, { phase: 'failed', error: auth.error || '未配置供应商 API 凭据' })
        return null
      }
    }
    if (imageInputs.length > 0 && !(Array.isArray(model.input) && model.input.includes('image'))) {
      this.emit(run, { phase: 'failed', error: `当前模型「${model.name || model.id}」不支持图片输入，请移除图片或切换视觉模型` })
      return null
    }

    const contentBlocks: UserMessage['content'] = [
      { type: 'text', text: assembledPrompt },
      ...imageInputs.map((img) => ({
        type: 'image' as const,
        data: img.base64,
        mimeType: img.mimeType
      }))
    ]

    const thinkingLevel = host.resolveThinkingLevel(model)
    const timer = setTimeout(() => {
      run.abortController.abort()
    }, API_RUN_TIMEOUT_MS)
    timer.unref?.()

    let fullText = ''
    let responseModel: string | undefined
    let streamError: string | undefined

    try {
      this.emit(run, { phase: 'sending', statusText: '正在连接 API…' })
      const stream = host.streamSimple(
        model,
        {
          systemPrompt: buildSystemPrompt(request.output),
          messages: [
            {
              role: 'user',
              content: contentBlocks,
              timestamp: Date.now()
            }
          ]
        },
        {
          reasoning: thinkingLevel !== 'off' ? thinkingLevel : undefined,
          maxTokens: Math.min(model.maxTokens || 4096, 8192),
          maxRetries: 0,
          cacheRetention: 'none',
          disableContinuation: true,
          sessionId: randomUUID(),
          timeoutMs: API_RUN_TIMEOUT_MS,
          signal: run.abortController.signal
        }
      )
      void stream.result().catch(() => undefined)

      for await (const ev of stream) {
        if (run.cancelled) return null
        if (ev.type === 'start') {
          if (ev.partial.responseModel) responseModel = ev.partial.responseModel
        } else if (ev.type === 'thinking_delta') {
          if (run.snapshot.phase !== 'generating' && run.snapshot.phase !== 'thinking') {
            this.emit(run, { phase: 'thinking', statusText: '思考中…' })
          }
        } else if (ev.type === 'text_delta' && ev.delta.length > 0) {
          fullText += ev.delta
          this.emit(run, {
            phase: 'generating',
            mode: 'append',
            preview: ev.delta,
            statusText: 'API 流式输出中…'
          })
        } else if (ev.type === 'done') {
          if (ev.message.responseModel) responseModel = ev.message.responseModel
        } else if (ev.type === 'error') {
          streamError = ev.error.errorMessage || `模型返回错误 (${ev.reason})`
        }
      }
    } catch (err) {
      if (run.cancelled) return null
      streamError = redactShellOutput(safeError(err))
    } finally {
      clearTimeout(timer)
    }

    if (run.cancelled) return null
    if (streamError) {
      this.emit(run, {
        phase: 'failed',
        error: streamError,
        ...(fullText ? { rawTextOnError: fullText } : {})
      })
      return null
    }
    return { text: fullText, responseModel }
  }

  private async runWebTask(
    run: InternalRun,
    request: CanvasRunRequest,
    assembledPrompt: string,
    imageInputs: Array<{ title: string; absPath: string; mimeType: string; base64: string }>
  ): Promise<{ text: string } | null> {
    if (request.target.kind !== 'web') return null
    const sysPrefix = buildSystemPrompt(request.output)
    const query = `${sysPrefix}\n\n${assembledPrompt}`
    if (query.length > AGENT_TASK_QUERY_MAX) {
      this.emit(run, {
        phase: 'failed',
        error: `网页提问总长度超过上限（${AGENT_TASK_QUERY_MAX} 字符），请精简材料`
      })
      return null
    }

    const submitRes = await agentTaskService.submit({
      platform: request.target.platformId,
      mode: 'chat',
      query,
      images: imageInputs.map((i) => i.absPath),
      idempotencyKey: request.clientRequestId
    })
    if (!submitRes.success || !submitRes.data) {
      this.emit(run, { phase: 'failed', error: submitRes.error || '提交网页 AI 任务失败' })
      return null
    }

    run.webTaskId = submitRes.data.taskId
    this.emit(run, {
      phase: submitRes.data.phase === 'queued' ? 'queued' : 'preparing',
      statusText:
        submitRes.data.queuedPosition && submitRes.data.queuedPosition > 0
          ? `网页平台排队中（第 ${submitRes.data.queuedPosition} 位）…`
          : '正在打开网页会话…'
    })

    for (;;) {
      if (run.cancelled) return null
      await new Promise((resolve) => setTimeout(resolve, WEB_POLL_INTERVAL_MS))
      if (run.cancelled) return null

      const view = await agentTaskService.getView(run.webTaskId)
      if (!view) {
        this.emit(run, { phase: 'failed', error: '网页任务状态丢失' })
        return null
      }
      if (!isAgentTaskTerminal(view.phase)) {
        const mappedPhase =
          view.phase === 'queued'
            ? 'queued'
            : view.phase === 'sending'
              ? 'sending'
              : view.phase === 'generating'
                ? 'generating'
                : 'preparing'
        this.emit(run, {
          phase: mappedPhase,
          statusText:
            view.phase === 'queued'
              ? `网页平台排队中${view.queuedPosition ? `（第 ${view.queuedPosition} 位）` : ''}…`
              : view.phase === 'sending'
                ? '正在发送材料…'
                : view.phase === 'generating'
                  ? `等待网页回复（已采集 ${view.replyChars} 字）…`
                  : '准备网页会话…'
        })
        continue
      }

      if (view.phase === 'cancelled') {
        this.emit(run, { phase: 'cancelled', statusText: '已停止生成' })
        return null
      }
      if (view.phase === 'failed') {
        this.emit(run, { phase: 'failed', error: view.error?.message || '网页 AI 任务失败' })
        return null
      }

      const finalResult = await agentTaskService.getResult(run.webTaskId)
      const text = finalResult?.reply ?? view.reply ?? ''
      return { text }
    }
  }

  private async commitOutput(
    run: InternalRun,
    request: CanvasRunRequest,
    finalText: string,
    responseModel?: string
  ): Promise<void> {
    const label = targetDisplayLabel(request)
    if (request.output === 'text') {
      this.emit(run, {
        phase: 'done',
        mode: 'replace',
        preview: finalText,
        result: { text: finalText, targetLabel: label, responseModel }
      })
      return
    }

    this.emit(run, { phase: 'saving', statusText: '正在校验并保存文件…' })
    const stem = sanitizeOutputStem(request.prompt.slice(0, 24))

    if (request.output === 'map') {
      let outline = inspectMindmapOutline(finalText)
      if (outline.status !== 'ready' && !finalText.includes(MINDMAP_TAGS.begin)) {
        outline = inspectMindmapOutline(`${MINDMAP_TAGS.begin}\n${finalText.trim()}\n${MINDMAP_TAGS.end}`)
      }
      if (outline.status !== 'ready') {
        this.emit(run, {
          phase: 'failed',
          error: `思维导图格式校验未通过：${outline.status === 'invalid' ? outline.error : '缺少合法 <mindmap> 大纲'}`,
          rawTextOnError: finalText
        })
        return
      }
      const newId = randomUUID()
      const mapDir = resolveOutputDir(request.outputDir, MINDMAPS_DIR)
      const fileName = await allocateMindmapFileName(request.workspaceRoot, stem, newId, mapDir)
      await writeMindmapFile(
        request.workspaceRoot,
        fileName,
        { id: newId, title: stem, platform: label, source: request.canvasPath, updatedAt: Date.now() },
        outline.markdown
      )
      this.deps.notesChanged()
      this.emit(run, {
        phase: 'done',
        mode: 'replace',
        preview: outline.markdown,
        result: { file: fileName, text: outline.markdown, targetLabel: label, responseModel }
      })
      return
    }

    // output === 'file' -> Markdown 文档落盘（默认 画布输出/，可配置目标目录）
    const shortId = randomUUID().replace(/-/g, '').slice(0, 5)
    const outputDir = resolveOutputDir(request.outputDir, CANVAS_OUTPUT_DIR)
    const fileName = `${stem}-${shortId}.md`
    const relPath = outputDir ? `${outputDir}/${fileName}` : fileName
    const abs = await assertSafePath(request.workspaceRoot, relPath)
    markWorkspaceSelfWrite(request.workspaceRoot)
    await mkdir(path.dirname(abs), { recursive: true })
    const tmp = `${abs}.${randomUUID()}.tmp`
    try {
      await writeFile(tmp, finalText, 'utf8')
      await rename(tmp, abs)
    } catch (err) {
      await rm(tmp, { force: true }).catch(() => undefined)
      throw err
    }
    const posix = toPosixRelativePath(path.resolve(request.workspaceRoot), abs)
    this.emit(run, {
      phase: 'done',
      mode: 'replace',
      preview: finalText,
      result: { file: posix, text: finalText, targetLabel: label, responseModel }
    })
  }
}
