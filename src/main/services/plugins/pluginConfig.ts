import type {
  AuthFieldSpec,
  AuthSpec,
  PluginManifest
} from '../../../shared/types/plugin'
import type { KernelMcpServerConfig } from '../mcpKernelBridge'

export interface CompilePluginServerOptions {
  templateIndex: number
  authMode: string
  draftUrl?: string
  values?: Record<string, string | undefined>
  existing?: KernelMcpServerConfig
}

export function resolvePluginAuthSpec(
  manifest: PluginManifest,
  modeId?: string
): AuthSpec | undefined {
  const modes = [manifest.auth, ...(manifest.dualAuth ?? [])]
  return modeId ? modes.find((mode) => mode.modeId === modeId) : modes[0]
}

function findHeaderKey(headers: Record<string, string> | undefined, target: string): string | undefined {
  if (!headers) return undefined
  return Object.keys(headers).find((key) => key.toLowerCase() === target.toLowerCase())
}

function removeHeader(headers: Record<string, string>, target: string): void {
  const key = findHeaderKey(headers, target)
  if (key) delete headers[key]
}

function cleanHeaders(headers: Record<string, string>): Record<string, string> | undefined {
  const entries = Object.entries(headers).filter(([, value]) => value.trim().length > 0)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function cleanEnv(env: Record<string, string>): Record<string, string> | undefined {
  const entries = Object.entries(env).filter(([, value]) => value.trim().length > 0)
  return entries.length > 0 ? Object.fromEntries(entries) : undefined
}

function rawHeaderValue(config: KernelMcpServerConfig | undefined, target: string): string | undefined {
  const key = findHeaderKey(config?.headers, target)
  return key ? config?.headers?.[key] : undefined
}

function rawQueryValue(url: string | undefined, target: string): string | undefined {
  if (!url) return undefined
  try {
    return new URL(url).searchParams.get(target) ?? undefined
  } catch {
    return undefined
  }
}

function rawEnvValue(config: KernelMcpServerConfig | undefined, target: string): string | undefined {
  return config?.env?.[target]
}

function existingRawValue(
  config: KernelMcpServerConfig | undefined,
  field: AuthFieldSpec
): string | undefined {
  if (field.target === 'header') return rawHeaderValue(config, field.targetName)
  if (field.target === 'query') return rawQueryValue(config?.url, field.targetName)
  return rawEnvValue(config, field.targetName)
}

function isBlankCredential(value: string | undefined): boolean {
  const trimmed = value?.trim() ?? ''
  return trimmed.length === 0 || /^bearer$/i.test(trimmed) || /^bearer\s+$/i.test(trimmed)
}

function formatFieldValue(field: AuthFieldSpec, value: string): string {
  return field.valueTemplate
    ? field.valueTemplate.replaceAll('{{value}}', value)
    : value
}

function requireHttpUrl(value: string | undefined, label: string): string {
  const url = value?.trim()
  if (!url) throw new Error(`请填写${label}`)
  try {
    const parsed = new URL(url)
    if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') throw new Error('invalid')
  } catch {
    throw new Error(`${label}必须是有效的 http(s) 地址`)
  }
  return url
}

function stripOtherModeCredentials(
  manifest: PluginManifest,
  activeModeId: string,
  headers: Record<string, string>,
  env: Record<string, string>,
  baseUrl: string
): string {
  const queryTargets: string[] = []
  for (const mode of [manifest.auth, ...(manifest.dualAuth ?? [])]) {
    if (mode.modeId === activeModeId || !('fields' in mode)) continue
    for (const field of mode.fields) {
      if (field.target === 'header') removeHeader(headers, field.targetName)
      else if (field.target === 'env') delete env[field.targetName]
      else queryTargets.push(field.targetName)
    }
  }
  if (queryTargets.length === 0) return baseUrl
  const parsed = new URL(baseUrl)
  for (const target of queryTargets) parsed.searchParams.delete(target)
  return parsed.toString()
}

export function compilePluginServerConfig(
  manifest: PluginManifest,
  options: CompilePluginServerOptions
): KernelMcpServerConfig {
  const template = manifest.mcpServers?.[options.templateIndex]
  if (!template) throw new Error('插件未定义对应的 MCP 服务')
  const auth = resolvePluginAuthSpec(manifest, options.authMode)
  if (!auth) throw new Error(`不支持的鉴权方式：${options.authMode}`)
  if (auth.kind === 'cli-interactive') throw new Error('CLI 插件不写入 MCP 配置')

  const existing = options.existing
  const baseUrl = auth.kind === 'paste-url'
    ? options.draftUrl?.trim() || existing?.url
    : auth.urlOverride ?? template.url ?? existing?.url
  const url = requireHttpUrl(baseUrl, auth.kind === 'paste-url' ? '接入链接' : 'MCP 地址')
  const headers = { ...(existing?.headers ?? {}) }
  const env = { ...(existing?.env ?? {}) }
  let finalUrl = stripOtherModeCredentials(manifest, auth.modeId, headers, env, url)

  const base: KernelMcpServerConfig = {
    type: 'streamable-http',
    url: finalUrl,
    exposure: template.exposure,
    description: manifest.description,
    enabled: true
  }

  if (auth.kind === 'oauth') {
    removeHeader(headers, 'Authorization')
    const oauth: Record<string, unknown> = { ...(existing?.oauth ?? {}) }
    if (auth.oauth?.clientRegistration) oauth.clientRegistration = auth.oauth.clientRegistration
    if (auth.oauth?.scope) oauth.scope = auth.oauth.scope
    if (auth.oauth?.clientName) oauth.clientName = auth.oauth.clientName
    return {
      ...base,
      ...(cleanHeaders(headers) ? { headers: cleanHeaders(headers) } : {}),
      ...(Object.keys(oauth).length > 0 ? { oauth } : {})
    }
  }

  if (auth.kind === 'paste-url') {
    removeHeader(headers, 'Authorization')
    delete base.oauth
    return {
      ...base,
      ...(cleanHeaders(headers) ? { headers: cleanHeaders(headers) } : {})
    }
  }

  if (auth.kind === 'none') {
    removeHeader(headers, 'Authorization')
    return {
      ...base,
      ...(cleanHeaders(headers) ? { headers: cleanHeaders(headers) } : {})
    }
  }

  delete base.oauth
  const parsedUrl = new URL(finalUrl)
  for (const field of auth.fields) {
    const incoming = options.values?.[field.key]
    const existingValue = existingRawValue(existing, field)

    if (incoming === undefined) {
      if (!isBlankCredential(existingValue)) continue
      if (field.optional) {
        if (field.target === 'header') removeHeader(headers, field.targetName)
        if (field.target === 'query') parsedUrl.searchParams.delete(field.targetName)
        if (field.target === 'env') delete env[field.targetName]
        continue
      }
      throw new Error(`请填写${field.label}`)
    }

    if (incoming === '') {
      if (field.target === 'header') removeHeader(headers, field.targetName)
      if (field.target === 'query') parsedUrl.searchParams.delete(field.targetName)
      if (field.target === 'env') delete env[field.targetName]
      if (!field.optional) throw new Error(`${field.label}不能清除`)
      continue
    }

    const formatted = formatFieldValue(field, incoming.trim())
    if (field.target === 'header') {
      removeHeader(headers, field.targetName)
      headers[field.targetName] = formatted
    } else if (field.target === 'query') {
      parsedUrl.searchParams.set(field.targetName, incoming.trim())
    } else {
      env[field.targetName] = incoming.trim()
    }
  }
  finalUrl = parsedUrl.toString()

  return {
    ...base,
    url: finalUrl,
    ...(cleanHeaders(headers) ? { headers: cleanHeaders(headers) } : {}),
    ...(cleanEnv(env) ? { env: cleanEnv(env) } : {})
  }
}

export function isPluginAuthConfigured(
  config: KernelMcpServerConfig | undefined,
  auth: AuthSpec | undefined
): boolean {
  if (!config || !auth) return false
  if (auth.kind === 'none' || auth.kind === 'oauth') return true
  if (auth.kind === 'paste-url') return Boolean(config.url)
  if (auth.kind === 'cli-interactive') return false
  return auth.fields.every((field) => {
    if (field.optional) return true
    return !isBlankCredential(existingRawValue(config, field))
  })
}

export function getPluginAuthFieldConfigured(
  config: KernelMcpServerConfig | undefined,
  field: AuthFieldSpec
): boolean {
  return !isBlankCredential(existingRawValue(config, field))
}

export function hasAnyPluginCredential(
  config: KernelMcpServerConfig | undefined,
  auth: AuthSpec | undefined
): boolean {
  if (!config || !auth || auth.kind !== 'api-key') return false
  return auth.fields.some((field) => !isBlankCredential(existingRawValue(config, field)))
}
