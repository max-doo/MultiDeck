/**
 * 预置插件官方品牌图标。
 * - Firecrawl / Exa / Figma / GitHub / Notion：lobehub/lobe-icons（MIT）静态品牌 SVG
 * - Atlassian：Simple Icons 官方品牌路径
 * - 飞书 / 钉钉：官网品牌资源
 * - 腾讯文档 / Context7：官网 favicon
 * - Google Flow：官网 https://www.gstatic.com/aitestkitchen/website/flow/favicon/flow_icon_192.png
 * - Agent Reach：Panniantong/Agent-Reach（MIT）官方 logo-1.svg（微调圆角背景）
 */
import firecrawlSvg from './firecrawl.svg?raw'
import exaSvg from './exa.svg?raw'
import figmaSvg from './figma.svg?raw'
import githubSvg from './github.svg?raw'
import notionSvg from './notion.svg?raw'
import atlassianSvg from './atlassian.svg?raw'
import agentReachSvg from './agent-reach.svg?raw'
import flowIcon from './flow.png?url'
import feishuIcon from './feishu.png?url'
import dingtalkIcon from './dingtalk.png?url'
import tencentDocsIcon from './tencent-docs.ico?url'
import context7Icon from './context7.ico?url'

export type PluginBrandAsset =
  | { kind: 'svg'; markup: string }
  | { kind: 'img'; src: string }

function normalizeSvg(raw: string, monochrome: boolean): string {
  let svg = raw
    .replace(/\s(?:height|width|style)="[^"]*"/g, '')
    .replace(/<title>[\s\S]*?<\/title>/g, '')
  if (monochrome && !/\sfill="currentColor"/.test(svg)) {
    svg = svg.replace('<svg', '<svg fill="currentColor"')
  }
  return svg
}

const PLUGIN_BRAND_ASSETS: Record<string, PluginBrandAsset> = {
  firecrawl: { kind: 'svg', markup: normalizeSvg(firecrawlSvg, false) },
  exa: { kind: 'svg', markup: normalizeSvg(exaSvg, false) },
  figma: { kind: 'svg', markup: normalizeSvg(figmaSvg, false) },
  github: { kind: 'svg', markup: normalizeSvg(githubSvg, true) },
  notion: { kind: 'svg', markup: normalizeSvg(notionSvg, true) },
  atlassian: { kind: 'svg', markup: normalizeSvg(atlassianSvg, true) },
  agent_reach: { kind: 'svg', markup: normalizeSvg(agentReachSvg, false) },
  flow: { kind: 'img', src: flowIcon },
  feishu: { kind: 'img', src: feishuIcon },
  dingtalk: { kind: 'img', src: dingtalkIcon },
  tencent_docs: { kind: 'img', src: tencentDocsIcon },
  context7: { kind: 'img', src: context7Icon }
}

export function pluginBrandAsset(icon: string): PluginBrandAsset | undefined {
  return PLUGIN_BRAND_ASSETS[icon]
}
