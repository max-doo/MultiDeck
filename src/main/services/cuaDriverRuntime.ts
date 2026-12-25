import { existsSync } from 'fs'
import { join } from 'path'
import { addManagedRuntimePath, removeManagedRuntimePath } from './agentRuntimeEnv'

const CUA_DRIVER_PLUGIN_ID = 'computer-use'

let activeInstallDir: string | null = null

export function getCuaDriverInstallDir(agentDir: string, version: string): string {
  return join(agentDir, 'plugins', CUA_DRIVER_PLUGIN_ID, version)
}

export function getCuaDriverExecutableName(platform: NodeJS.Platform = process.platform): string {
  return platform === 'win32' ? 'cua-driver.exe' : 'cua-driver'
}

/**
 * 安装或启用 Computer Use 插件后激活受管运行时：记录当前版本目录并热前置 PATH。
 * 切换版本目录时先从 PATH 移除旧目录。
 */
export function activateCuaDriverRuntime(installDir: string): void {
  if (activeInstallDir && activeInstallDir !== installDir) {
    removeManagedRuntimePath(activeInstallDir)
  }
  activeInstallDir = installDir
  addManagedRuntimePath(installDir)
}

/** 停用或卸载时反向清理 PATH 与活动目录；调用前应先停掉私有 daemon。 */
export function deactivateCuaDriverRuntime(): void {
  if (activeInstallDir) removeManagedRuntimePath(activeInstallDir)
  activeInstallDir = null
}

export function getActiveCuaDriverInstallDir(): string | null {
  return activeInstallDir
}

/** 动态解析当前受管 cua-driver；未安装、已停用或文件缺失时返回 null。 */
export function resolveCuaDriverBinary(): string | null {
  if (!activeInstallDir) return null
  const candidate = join(activeInstallDir, getCuaDriverExecutableName())
  return existsSync(candidate) ? candidate : null
}
