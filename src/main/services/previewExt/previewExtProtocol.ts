import { readFile, stat } from 'node:fs/promises'
import { extname, resolve, sep } from 'node:path'
import {
  PREVIEW_EXTENSION_HOST,
  isPreviewExtensionId
} from '../../../shared/types/previewExtension'
import { WORKBENCH_FILE_SCHEME } from '../workbenchService'
import type { PreviewExtensionService } from './previewExtensionService'

export const PREVIEW_EXTENSION_CSP = [
  "default-src 'none'",
  "script-src 'self' 'wasm-unsafe-eval'",
  "worker-src 'self'",
  "style-src 'self' 'unsafe-inline'",
  "img-src 'self' data: blob:",
  "font-src 'self' data:",
  "connect-src 'self'",
  "object-src 'none'",
  "base-uri 'none'",
  "form-action 'none'"
].join('; ')

const MIME_TYPES: Record<string, string> = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.wasm': 'application/wasm',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.gif': 'image/gif',
  '.webp': 'image/webp',
  '.svg': 'image/svg+xml',
  '.woff': 'font/woff',
  '.woff2': 'font/woff2',
  '.ttf': 'font/ttf',
  '.txt': 'text/plain; charset=utf-8',
  '.map': 'application/json; charset=utf-8'
}

export function getPreviewExtAssetMimeType(filePath: string): string {
  return MIME_TYPES[extname(filePath).toLowerCase()] ?? 'application/octet-stream'
}

function forbidden(): Response {
  return new Response('Forbidden', { status: 403, headers: { 'cache-control': 'no-store' } })
}

function notFound(): Response {
  return new Response('Not Found', { status: 404, headers: { 'cache-control': 'no-store' } })
}

/**
 * preview-ext 独立 Session 的 workbench-file handler：
 * 只服务 workbench-file://preview-ext/<id>/<version>/<file>，其他 host 一律 403；
 * 只有已安装且启用的扩展版本目录可读，且仅放行 extension.json.files 白名单、tools/ 一律 403。
 */
export async function handlePreviewExtProtocolRequest(
  request: Request,
  service: PreviewExtensionService | null
): Promise<Response> {
  let url: URL
  try {
    url = new URL(request.url)
  } catch {
    return forbidden()
  }
  if (url.protocol !== `${WORKBENCH_FILE_SCHEME}:` || url.hostname !== PREVIEW_EXTENSION_HOST) {
    return forbidden()
  }
  if (!service) return forbidden()
  let segments: string[]
  try {
    segments = url.pathname
      .split('/')
      .filter((segment) => segment !== '')
      .map((segment) => decodeURIComponent(segment))
  } catch {
    return forbidden()
  }
  if (segments.length < 3) return forbidden()
  const [idRaw, version, ...rest] = segments
  if (!isPreviewExtensionId(idRaw)) return forbidden()
  if (!/^\d+\.\d+\.\d+$/.test(version)) return forbidden()
  if (rest.some((segment) => !segment || segment === '.' || segment === '..' || /[\\/\0]/.test(segment))) {
    return forbidden()
  }
  const relativePath = rest.join('/')
  if (relativePath === 'tools' || relativePath.startsWith('tools/')) return forbidden()

  const extension = await service.getEnabledExtension(idRaw, version)
  if (!extension) return forbidden()
  const declared = extension.manifest.files[relativePath]
  if (!declared) return forbidden()

  const absolutePath = resolve(extension.dir, ...relativePath.split('/'))
  const root = resolve(extension.dir)
  if (!absolutePath.startsWith(root + sep)) return forbidden()
  try {
    const info = await stat(absolutePath)
    if (!info.isFile() || info.size !== declared.size) return notFound()
    const bytes = await readFile(absolutePath)
    const headers: Record<string, string> = {
      'content-type': getPreviewExtAssetMimeType(relativePath),
      'content-length': String(bytes.byteLength),
      'cache-control': 'no-store',
      'x-content-type-options': 'nosniff'
    }
    if (relativePath === extension.manifest.entry || relativePath.endsWith('.html')) {
      headers['content-security-policy'] = PREVIEW_EXTENSION_CSP
    }
    return new Response(new Uint8Array(bytes), { status: 200, headers })
  } catch {
    return notFound()
  }
}

export function isPreviewExtRequestUrl(rawUrl: string): boolean {
  try {
    const url = new URL(rawUrl)
    return url.protocol === `${WORKBENCH_FILE_SCHEME}:` && url.hostname === PREVIEW_EXTENSION_HOST
  } catch {
    return false
  }
}

export function isPreviewExtPermissionAllowed(permission: string, rawUrl: string): boolean {
  return permission === 'pointerLock' && isPreviewExtRequestUrl(rawUrl)
}

let activePreviewExtensionService: PreviewExtensionService | null = null

export function setPreviewExtensionProtocolService(service: PreviewExtensionService | null): void {
  activePreviewExtensionService = service
}

/** 供 index.ts 注册预览 Session handler 使用的入口（按当前服务动态解析）。 */
export function handlePreviewExtProtocolRequestWithActiveService(request: Request): Promise<Response> {
  return handlePreviewExtProtocolRequest(request, activePreviewExtensionService)
}
