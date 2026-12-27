/**
 * 共享图片解析渲染组件（供 htmlBlock / inlineHtml / inlineImage 复用）。
 * - 本地相对路径经 `resolveWorkbenchImageSource` 转为 `workbench-file://`；
 * - 远端 `https://` 与安全位图 `data:` URI 直出；不安全 URL 直接拒绝渲染；
 * - 保留 width / height 并按单边自适应避免小徽章被 CSS `height: auto` 压扁或拉变形；
 * - 大尺寸内容图片（高 > 64 且宽 >= 120）自动复用 `customImage` 的卡片边框/圆角/阴影样式，
 *   并在开启 `enableImageInteractions` 时挂上 `data-mc-image-*` 包装器复用灯箱/悬停工具条/右键菜单。
 */
import { useEffect, useState, type CSSProperties, type HTMLAttributeReferrerPolicy } from 'react'
import { useWorkbenchStore } from '../../../../store/workbenchStore'
import { AppIcon } from '../../../icons/AppIcon'
import { isSafeHtmlUrl } from './htmlBlockUtils'
import { classifyImageSource, resolveWorkbenchImageSource } from './imageSourceUtils'

export interface HtmlResolvedImageProps {
  src?: string
  alt?: string
  title?: string
  width?: string | number
  height?: string | number
  className?: string
  inline?: boolean
  style?: CSSProperties
  loading?: 'lazy' | 'eager'
  decoding?: 'async' | 'sync' | 'auto'
  referrerPolicy?: HTMLAttributeReferrerPolicy
  srcSet?: string
  /** 卡片样式策略：'auto' 仅对内容大图应用（排除小徽章），'always' 始终应用，'never' 关闭 */
  cardStyle?: 'auto' | 'always' | 'never'
  /** 为内容大图启用统一的悬停工具条/灯箱/右键菜单包装器 */
  enableImageInteractions?: boolean
  /** 若图片被外层链接包裹，透传给交互层（打开/复制目标链接） */
  linkUrl?: string
}

function normalizeDimAttr(value: string | number | undefined): string | number | undefined {
  if (value === undefined || value === null) return undefined
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : undefined
  const trimmed = value.trim()
  return trimmed ? trimmed : undefined
}

function parseNumericPx(value: string | number | undefined): number | null {
  if (typeof value === 'number') return Number.isFinite(value) && value > 0 ? value : null
  if (typeof value !== 'string') return null
  const m = /^\s*(\d+(?:\.\d+)?)\s*(?:px)?\s*$/i.exec(value)
  if (!m) return null
  const n = Number(m[1])
  return Number.isFinite(n) && n > 0 ? n : null
}

function isContentImageSize(width: number | null, height: number | null): boolean {
  if (width === null || height === null) return false
  return height > 64 && width >= 120
}

export function HtmlResolvedImage({
  src = '',
  alt = '',
  title,
  width,
  height,
  className,
  inline = true,
  style,
  loading,
  decoding,
  referrerPolicy,
  srcSet,
  cardStyle = 'auto',
  enableImageInteractions = false,
  linkUrl
}: HtmlResolvedImageProps): JSX.Element | null {
  const workspacePath = useWorkbenchStore((s) => s.workspacePath)
  const activeFilePath = useWorkbenchStore((s) => s.activeFilePath)
  const safeSrc = src && isSafeHtmlUrl(src, 'src') ? src.trim() : ''
  const sourceKind = safeSrc ? classifyImageSource(safeSrc) : 'local'

  const normWidth = normalizeDimAttr(width)
  const normHeight = normalizeDimAttr(height)
  const explicitWidth = parseNumericPx(normWidth)
  const explicitHeight = parseNumericPx(normHeight)

  const [resolvedUrl, setResolvedUrl] = useState<string | null>(() =>
    safeSrc && (sourceKind === 'remote' || sourceKind === 'data') ? safeSrc : null
  )
  const [loadError, setLoadError] = useState(false)
  const [loadedSize, setLoadedSize] = useState<{ width: number; height: number } | null>(null)

  useEffect(() => {
    setLoadedSize(null)
  }, [resolvedUrl])

  useEffect(() => {
    let cancelled = false
    if (!safeSrc) {
      setResolvedUrl(null)
      setLoadError(Boolean(src))
      return
    }
    if (sourceKind === 'remote' || sourceKind === 'data') {
      setResolvedUrl(safeSrc)
      setLoadError(false)
      return
    }
    if (!workspacePath) {
      setResolvedUrl(null)
      setLoadError(false)
      return
    }
    setLoadError(false)
    void resolveWorkbenchImageSource(workspacePath, activeFilePath, safeSrc).then((res) => {
      if (cancelled) return
      setResolvedUrl(res.url)
      setLoadError(res.error)
    })
    return () => {
      cancelled = true
    }
  }, [safeSrc, src, sourceKind, workspacePath, activeFilePath])

  if (!src) return null

  const hasWidth = normWidth !== undefined
  const hasHeight = normHeight !== undefined

  if (loadError) {
    return (
      <span
        className={`inline-flex max-w-full items-center gap-1 rounded border border-dashed border-danger/40 bg-danger/10 px-1.5 py-0.5 align-middle text-caption text-danger ${className ?? ''}`}
        title={safeSrc || src}
      >
        <AppIcon name="broken_image" size={14} className="shrink-0" />
        <span className="truncate">{alt || safeSrc || src}</span>
      </span>
    )
  }

  if (!resolvedUrl) {
    return (
      <span
        className={`inline-flex items-center gap-1 rounded border border-border-subtle bg-surface-subtle px-1.5 py-0.5 align-middle text-caption text-fg-muted ${className ?? ''}`}
        style={
          hasWidth || hasHeight
            ? { width: hasWidth ? normWidth : undefined, height: hasHeight ? normHeight : undefined }
            : undefined
        }
        title={safeSrc}
      >
        <AppIcon name="image" size={14} className="shrink-0 animate-pulse" />
        {alt ? <span className="truncate">{alt}</span> : null}
      </span>
    )
  }

  const effectiveWidth = explicitWidth ?? loadedSize?.width ?? null
  const effectiveHeight = explicitHeight ?? loadedSize?.height ?? null
  const isContentImage = isContentImageSize(effectiveWidth, effectiveHeight)
  const applyCardStyle = cardStyle === 'always' || (cardStyle === 'auto' && isContentImage)
  const wrapForInteractions = enableImageInteractions && isContentImage

  const sizeStyle: CSSProperties =
    hasWidth && !hasHeight
      ? { height: 'auto' }
      : hasHeight && !hasWidth
        ? { width: 'auto' }
        : { height: 'auto' }

  const mergedStyle: CSSProperties = {
    display: inline ? 'inline-block' : undefined,
    maxWidth: '100%',
    verticalAlign: 'middle',
    ...sizeStyle,
    ...style
  }

  const imgClassName = [
    applyCardStyle ? 'rounded-lg border border-border-subtle shadow-sm' : '',
    className ?? ''
  ]
    .filter(Boolean)
    .join(' ') || undefined

  const imgElement = (
    <img
      src={resolvedUrl}
      srcSet={sourceKind === 'remote' ? srcSet : undefined}
      alt={alt}
      title={title}
      width={normWidth}
      height={normHeight}
      loading={loading}
      decoding={decoding}
      referrerPolicy={referrerPolicy}
      className={imgClassName}
      style={mergedStyle}
      draggable={false}
      onLoad={(event) => {
        const el = event.currentTarget
        const w = el.clientWidth > 0 ? el.clientWidth : el.naturalWidth
        const h = el.clientHeight > 0 ? el.clientHeight : el.naturalHeight
        if (w > 0 && h > 0) {
          setLoadedSize((prev) => (prev && prev.width === w && prev.height === h ? prev : { width: w, height: h }))
        }
      }}
      onError={() => setLoadError(true)}
    />
  )

  if (!wrapForInteractions) {
    return imgElement
  }

  return (
    <span
      className="relative inline-block max-w-full align-middle"
      data-mc-image-src={safeSrc}
      data-mc-image-alt={alt}
      data-mc-image-title={title}
      data-mc-image-embedded="true"
      data-mc-image-link-url={linkUrl}
    >
      {imgElement}
    </span>
  )
}
