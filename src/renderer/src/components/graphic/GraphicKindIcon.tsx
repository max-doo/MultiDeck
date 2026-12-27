import { AppIcon, type AppIconName } from '../icons/AppIcon'
import type { GraphicKind } from '../../../../shared/utils/graphicTarget'

export const GRAPHIC_KIND_ICON_META: Record<GraphicKind, { icon: AppIconName; colorClass: string }> = {
  mindmap: { icon: 'diagram_flow_horizontal', colorClass: 'text-accent-indigo' },
  canvas: { icon: 'layers', colorClass: 'text-accent-purple' },
  drawio: { icon: 'diagram_flow_vertical', colorClass: 'text-accent-orange' }
}

export default function GraphicKindIcon({
  kind,
  size = 18,
  className
}: {
  kind: GraphicKind
  size?: number
  className?: string
}): JSX.Element {
  const meta = GRAPHIC_KIND_ICON_META[kind]
  return <AppIcon name={meta.icon} size={size} className={`shrink-0 ${meta.colorClass} ${className || ''}`} />
}
