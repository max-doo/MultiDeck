import { nativeImage } from 'electron'
import { writeClipboardData } from '../../utils/clipboardCompat'
import { execFile } from 'child_process'
import { promisify } from 'util'
import path from 'path'
import { writeFile as fsWriteFile, mkdtemp, rm } from 'fs/promises'
import { tmpdir } from 'os'
import { assertSafePath } from './workspacePaths'

const execFileAsync = promisify(execFile)

const WINDOWS_CLIPBOARD_SCRIPT = `
param(
  [Parameter(Mandatory=$true)][string]$PathsJson,
  [string]$ImagePath = '',
  [switch]$Move
)
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
# PowerShell 5.1 的 ConvertFrom-Json 会把 JSON 数组作为单个 Object[] 元素返回，
# 直接 @() 包一层会得到 space-join 的整串，必须显式转 [string[]] 逐元素展开
$paths = [string[]]($PathsJson | ConvertFrom-Json)
if ($paths.Count -eq 0) { exit 0 }
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing
$data = New-Object System.Windows.Forms.DataObject
$data.SetFileDropList([string[]]$paths)
if ($Move) {
  # Preferred DropEffect = DROPEFFECT_MOVE(2)：资源管理器/目标应用按"剪切"处理这批文件
  $ms = New-Object System.IO.MemoryStream
  $bw = New-Object System.IO.BinaryWriter($ms)
  $bw.Write([int]2)
  $bw.Flush()
  $data.SetData('Preferred DropEffect', $false, $ms)
}
if ($ImagePath -ne '' -and (Test-Path -LiteralPath $ImagePath -PathType Leaf)) {
  try {
    $bmp = New-Object System.Drawing.Bitmap($ImagePath)
    $data.SetImage($bmp)
  } catch {}
}
[System.Windows.Forms.Clipboard]::SetDataObject($data, $true)
`

const WINDOWS_READ_CLIPBOARD_SCRIPT = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [System.Text.Encoding]::UTF8
Add-Type -AssemblyName System.Windows.Forms
$move = $false
$paths = @()
try {
  if ([System.Windows.Forms.Clipboard]::ContainsFileDropList()) {
    $drop = [System.Windows.Forms.Clipboard]::GetFileDropList()
    foreach ($p in $drop) { $paths += $p }
    $data = [System.Windows.Forms.Clipboard]::GetDataObject()
    if ($data -ne $null -and $data.GetDataPresent('Preferred DropEffect')) {
      $stream = $data.GetData('Preferred DropEffect')
      if ($stream -ne $null) {
        $br = New-Object System.IO.BinaryReader($stream)
        try { $move = ($br.ReadInt32() -band 2) -eq 2 } catch {}
      }
    }
  }
} catch {}
@{ paths = @($paths); move = $move } | ConvertTo-Json -Compress
`

const WINDOWS_CLEAR_CLIPBOARD_SCRIPT = `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Windows.Forms
[System.Windows.Forms.Clipboard]::Clear()
`

/**
 * 把工作台文件写入系统剪贴板：
 * - Windows 走 PowerShell `SetFileDropList`（资源管理器语义：Ctrl+V 粘贴文件本体）
 * - 单张图片额外写 `SetImage`，让聊天输入框/画图等直接得到图片内容
 * - 其他平台退回 `clipboard.write`（写入文本路径 + 图片位图）
 */
export async function copyNodesToClipboard(
  workspaceRoot: string,
  relativePaths: string[],
  options?: { move?: boolean }
): Promise<{ copied: number; imageCopied: boolean }> {
  const safeRoot = await assertSafePath(workspaceRoot, '')
  const absPaths: string[] = []
  for (const rel of relativePaths) {
    const safe = await assertSafePath(safeRoot, rel)
    absPaths.push(safe)
  }
  if (!absPaths.length) return { copied: 0, imageCopied: false }

  const imageExts = new Set(['.png', '.jpg', '.jpeg', '.gif', '.bmp', '.webp', '.ico'])
  const single = absPaths.length === 1 ? absPaths[0] : ''
  const isImage = single !== '' && imageExts.has(path.extname(single).toLowerCase())

  if (process.platform === 'win32') {
    const tmpDir = await mkdtemp(path.join(tmpdir(), 'multideck-clip-'))
    const scriptPath = path.join(tmpDir, 'copy-files.ps1')
    try {
      await fsWriteFile(scriptPath, WINDOWS_CLIPBOARD_SCRIPT, 'utf8')
      const args = ['-Sta', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath,
        '-PathsJson', JSON.stringify(absPaths),
        '-ImagePath', isImage && !options?.move ? single : '']
      if (options?.move) args.push('-Move')
      await execFileAsync(
        'powershell',
        args,
        { windowsHide: true, timeout: 15000 }
      )
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
    return { copied: absPaths.length, imageCopied: isImage }
  }

  const text = absPaths.join('\n')
  const image = isImage ? nativeImage.createFromPath(single) : null
  await writeClipboardData({
    text,
    image: image && !image.isEmpty() ? image : undefined
  })
  return { copied: absPaths.length, imageCopied: isImage && image !== null && !image.isEmpty() }
}

/**
 * 读取系统剪贴板中的文件列表与"剪切"标记（Windows）。
 * 粘贴语义与资源管理器一致：Preferred DropEffect 带 DROPEFFECT_MOVE 时按移动处理。
 * 非 Windows 平台返回空列表，由渲染层按复制兜底。
 */
export async function readClipboardFileDrop(): Promise<{ paths: string[]; move: boolean }> {
  if (process.platform !== 'win32') return { paths: [], move: false }
  const tmpDir = await mkdtemp(path.join(tmpdir(), 'multideck-clip-'))
  const scriptPath = path.join(tmpDir, 'read-clipboard.ps1')
  try {
    await fsWriteFile(scriptPath, WINDOWS_READ_CLIPBOARD_SCRIPT, 'utf8')
    const { stdout } = await execFileAsync(
      'powershell',
      ['-Sta', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
      { windowsHide: true, timeout: 10000 }
    )
    const parsed = JSON.parse(stdout.trim() || '{}') as { paths?: unknown; move?: unknown }
    const paths = Array.isArray(parsed.paths)
      ? parsed.paths.filter((p): p is string => typeof p === 'string' && p.length > 0)
      : typeof parsed.paths === 'string' && parsed.paths.length > 0
      ? [parsed.paths]
      : []
    return { paths, move: parsed.move === true }
  } catch {
    return { paths: [], move: false }
  } finally {
    await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
  }
}

/**
 * 清空系统剪贴板中的文件列表（剪切粘贴完成后调用，防止对失效路径重复执行移动）。
 * 仅当当前文件列表与期望路径完全一致时才清，避免误清用户之后复制的内容。
 */
export async function clearClipboardFileDropIfMatches(expectedAbsPaths: string[]): Promise<void> {
  if (process.platform !== 'win32') return
  try {
    const { paths } = await readClipboardFileDrop()
    if (!paths.length || paths.length !== expectedAbsPaths.length) return
    const normalize = (p: string) => path.resolve(p).toLowerCase()
    const current = new Set(paths.map(normalize))
    if (!expectedAbsPaths.every((p) => current.has(normalize(p)))) return
    const tmpDir = await mkdtemp(path.join(tmpdir(), 'multideck-clip-'))
    const scriptPath = path.join(tmpDir, 'clear-clipboard.ps1')
    try {
      await fsWriteFile(scriptPath, WINDOWS_CLEAR_CLIPBOARD_SCRIPT, 'utf8')
      await execFileAsync(
        'powershell',
        ['-Sta', '-NoProfile', '-ExecutionPolicy', 'Bypass', '-File', scriptPath],
        { windowsHide: true, timeout: 10000 }
      )
    } finally {
      await rm(tmpDir, { recursive: true, force: true }).catch(() => undefined)
    }
  } catch {
    // 清空失败不影响移动结果
  }
}
