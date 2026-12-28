/**
 * 发布受管 CLI 插件的 Ed25519 签名远程索引到 GitHub Release（固定 tag：cli-plugin-index）。
 *
 * - 从 src/main/services/plugins/pluginRegistry.ts 读取静态基线（或通过 --flow-tag <tag> /
 *   --agent-reach-tag <tag> 拉取对应便携 CLI 仓库 Release 与 SHA256SUMS.txt 覆盖条目）；
 * - 使用 OTA 生产 Ed25519 私钥签名生成 cli-plugin-index.json.sig，并用仓库公钥自检；
 * - 用 gh CLI 创建非 Latest 的 cli-plugin-index Release，按「索引 → 签名」顺序上传并线上验签。
 *
 * 用法：
 *   node scripts/publish-cli-plugin-index.mjs [--dry-run] [--flow-tag <tag>] [--agent-reach-tag <tag>] [--key-file <pem>]
 */
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = 'max-doo/MultiDeck'
const TAG = 'cli-plugin-index'
const INDEX_FILE = 'cli-plugin-index.json'
const SIG_FILE = 'cli-plugin-index.json.sig'
const RELEASE_BASE = `https://github.com/${REPO}/releases/download/${TAG}`
const FLOW_REPO = 'max-doo/multideck-flow-cli'
const AGENT_REACH_REPO = 'max-doo/multideck-agent-reach-cli'

const argv = process.argv.slice(2)
const dryRun = argv.includes('--dry-run')
const flowTagIdx = argv.indexOf('--flow-tag')
const flowTag = flowTagIdx >= 0 ? argv[flowTagIdx + 1] : null
const agentReachTagIdx = argv.indexOf('--agent-reach-tag')
const agentReachTag = agentReachTagIdx >= 0 ? argv[agentReachTagIdx + 1] : null
const keyFileArg = argv.includes('--key-file') ? argv[argv.indexOf('--key-file') + 1] : null
const defaultKeyFile = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, 'MultiDeck-OTA-ReleaseKey', 'update-private-key.pem')
  : ''
const keyFile = keyFileArg || process.env.MULTIDECK_UPDATE_PRIVATE_KEY_FILE || defaultKeyFile

function fail(message) {
  console.error(`[publish-cli-plugin-index] ${message}`)
  process.exit(1)
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: repoRoot, encoding: 'utf8', ...options })
  if (result.error) fail(`无法运行 ${command}: ${result.error.message}`)
  return result
}

async function fetchText(url) {
  const res = await fetch(`${url}?t=${Date.now()}`)
  if (!res.ok) throw new Error(`HTTP ${res.status} for ${url}`)
  return Buffer.from(await res.arrayBuffer())
}

function parseSha256Sums(text) {
  const map = new Map()
  for (const rawLine of text.split(/\r?\n/)) {
    const line = rawLine.trim()
    if (!line) continue
    const match = /^([0-9a-fA-F]{64})\s+\*?(.+)$/.exec(line)
    if (!match) continue
    map.set(match[2].trim(), match[1].toLowerCase())
  }
  return map
}

async function loadPortableCliEntryFromRelease({ repo, tag, binaryWin, binaryPosix }) {
  const view = run('gh', ['release', 'view', tag, '-R', repo, '--json', 'tagName,assets'])
  if (view.status !== 0) fail(`读取 ${repo}@${tag} Release 失败: ${view.stderr || view.stdout}`)
  const release = JSON.parse(view.stdout)
  const version = String(release.tagName).replace(/^v/, '')
  const sumsAsset = (release.assets || []).find((a) => a.name === 'SHA256SUMS.txt')
  if (!sumsAsset) fail(`${repo}@${tag} 缺少 SHA256SUMS.txt`)
  const sumsText = (await fetchText(`https://github.com/${repo}/releases/download/${encodeURIComponent(release.tagName)}/SHA256SUMS.txt`)).toString('utf8')
  const sums = parseSha256Sums(sumsText)
  const specs = [
    { key: 'win32-x64', suffix: '-win32-x64.zip', archiveType: 'zip', binaryRelPath: binaryWin },
    { key: 'darwin-arm64', suffix: '-darwin-arm64.tar.gz', archiveType: 'tar.gz', binaryRelPath: binaryPosix },
    { key: 'darwin-x64', suffix: '-darwin-x64.tar.gz', archiveType: 'tar.gz', binaryRelPath: binaryPosix },
    { key: 'linux-x64', suffix: '-linux-x64.tar.gz', archiveType: 'tar.gz', binaryRelPath: binaryPosix }
  ]
  const assets = {}
  for (const spec of specs) {
    const asset = (release.assets || []).find((a) => a.name.endsWith(spec.suffix))
    if (!asset) {
      if (spec.key === 'win32-x64') fail(`${repo}@${tag} 缺少必备资产 *${spec.suffix}`)
      console.warn(`[publish-cli-plugin-index] 警告：${repo}@${tag} 暂缺 ${spec.key} 资产，先跳过`)
      continue
    }
    const sha256 = sums.get(asset.name)
    if (!sha256) fail(`SHA256SUMS.txt 中缺少 ${asset.name}`)
    assets[spec.key] = {
      url: `https://github.com/${repo}/releases/download/${encodeURIComponent(release.tagName)}/${encodeURIComponent(asset.name)}`,
      sha256,
      archiveType: spec.archiveType,
      binaryRelPath: spec.binaryRelPath,
      layout: 'directory',
      maxExtractedFiles: 12000
    }
  }
  return { pinnedVersion: version, assets }
}

async function loadPluginsFromRegistry() {
  const registryPath = join(repoRoot, 'src', 'main', 'services', 'plugins', 'pluginRegistry.ts')
  const tsxCli = join(repoRoot, 'node_modules', 'tsx', 'dist', 'cli.mjs')
  const code = `import { listPluginManifests } from ${JSON.stringify(registryPath)}; const out = {}; for (const m of listPluginManifests()) { if (m.carrier === 'cli' && m.cliRuntime) { out[m.id] = { pinnedVersion: m.cliRuntime.pinnedVersion, assets: m.cliRuntime.assets }; } } console.log(JSON.stringify(out));`
  const result = run(process.execPath, [tsxCli, '-e', code])
  if (result.status !== 0) fail(`读取 pluginRegistry.ts 失败: ${result.stderr || result.stdout}`)
  return JSON.parse(result.stdout.trim())
}

const plugins = await loadPluginsFromRegistry()
if (flowTag) {
  plugins.flow = await loadPortableCliEntryFromRelease({
    repo: FLOW_REPO,
    tag: flowTag,
    binaryWin: 'gflow.cmd',
    binaryPosix: 'gflow'
  })
}
if (agentReachTag) {
  plugins['agent-reach'] = await loadPortableCliEntryFromRelease({
    repo: AGENT_REACH_REPO,
    tag: agentReachTag,
    binaryWin: 'agent-reach.cmd',
    binaryPosix: 'agent-reach'
  })
}
if (!plugins.flow || Object.keys(plugins.flow.assets || {}).length === 0) {
  fail('索引中缺少有效的 flow 插件资产条目')
}
if (!plugins['agent-reach'] || Object.keys(plugins['agent-reach'].assets || {}).length === 0) {
  fail('索引中缺少有效的 agent-reach 插件资产条目')
}

const index = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  plugins
}

if (!keyFile || !existsSync(keyFile)) {
  fail(`找不到 OTA 生产私钥: ${keyFile || '(未配置)'}；可用 --key-file 或 MULTIDECK_UPDATE_PRIVATE_KEY_FILE 指定`)
}
let privateKey
try {
  privateKey = createPrivateKey(readFileSync(keyFile, 'utf8'))
} catch {
  fail('私钥文件无效')
}
if (privateKey.asymmetricKeyType !== 'ed25519') fail('私钥必须是 Ed25519')

const rawIndex = Buffer.from(JSON.stringify(index, null, 2))
const signature = sign(null, rawIndex, privateKey).toString('base64')
const repoPublicKey = createPublicKey(readFileSync(join(repoRoot, 'build', 'update-public-key.pem'), 'utf8'))
if (!verify(null, rawIndex, repoPublicKey, Buffer.from(signature, 'base64'))) {
  fail('签名与仓库 build/update-public-key.pem 不匹配，拒绝发布')
}

const releaseDir = join(repoRoot, 'dist', 'cli-plugin-index')
mkdirSync(releaseDir, { recursive: true })
const indexPath = join(releaseDir, INDEX_FILE)
const sigPath = join(releaseDir, SIG_FILE)
writeFileSync(indexPath, rawIndex)
writeFileSync(sigPath, signature)

console.log(`[publish-cli-plugin-index] 索引已签名（${rawIndex.length} 字节，插件: ${Object.keys(plugins).join(', ')}）`)
console.log(rawIndex.toString('utf8'))

if (dryRun) {
  console.log('[publish-cli-plugin-index] --dry-run：仅生成签名索引，不上传')
  process.exit(0)
}

const ghVersion = run('gh', ['--version'])
if (ghVersion.status !== 0) fail('未找到 gh CLI，无法发布 Release')

async function ghRetry(args, attempts = 3) {
  let result = null
  for (let attempt = 0; attempt < attempts; attempt += 1) {
    result = run('gh', args)
    if (result.status === 0) return result
    if (attempt + 1 < attempts) await new Promise((r) => setTimeout(r, 1500 * (attempt + 1)))
  }
  return result
}

const view = await ghRetry(['release', 'view', TAG, '-R', REPO, '--json', 'isDraft,isLatest,url'])
if (view.status !== 0) {
  const notes = [
    'MultiDeck 受管 CLI 插件远程索引：Ed25519 签名清单（cli-plugin-index.json / .sig）。',
    '',
    '- 由 scripts/publish-cli-plugin-index.mjs 生成并发布',
    '- 验签公钥见仓库 build/update-public-key.pem',
    '- 该 Release 仅用于 CLI 插件版本热更新，不参与应用内更新检查（latest=false）'
  ].join('\n')
  const create = await ghRetry([
    'release', 'create', TAG, '-R', REPO,
    '--title', 'MultiDeck CLI 插件远程索引',
    '--notes', notes,
    '--latest=false'
  ])
  if (create.status !== 0) {
    const output = `${create.stderr || ''}${create.stdout || ''}`
    if (!/already exists/i.test(output)) {
      fail(`创建 Release 失败: ${create.stderr || create.stdout}`)
    }
  } else {
    console.log(`[publish-cli-plugin-index] 已创建 Release tag=${TAG}`)
  }
} else {
  try {
    const info = JSON.parse(view.stdout)
    if (info.isLatest) {
      const edit = run('gh', ['release', 'edit', TAG, '-R', REPO, '--latest=false'])
      if (edit.status !== 0) fail(`取消 Latest 标记失败: ${edit.stderr}`)
    }
  } catch {
    // 忽略解析异常，继续上传
  }
}

const indexUpload = await ghRetry(['release', 'upload', TAG, '-R', REPO, '--clobber', indexPath])
if (indexUpload.status !== 0) fail(`上传索引失败: ${indexUpload.stderr || indexUpload.stdout}`)
const sigUpload = await ghRetry(['release', 'upload', TAG, '-R', REPO, '--clobber', sigPath])
if (sigUpload.status !== 0) fail(`上传签名失败: ${sigUpload.stderr || sigUpload.stdout}`)
console.log(`[publish-cli-plugin-index] 上传完成：${RELEASE_BASE}/${INDEX_FILE}`)

let verified = false
let lastError = ''
const expectedEntries = Object.entries(plugins)
for (let attempt = 0; attempt < 12; attempt += 1) {
  try {
    const [onlineIndex, onlineSig] = await Promise.all([
      fetchText(`${RELEASE_BASE}/${INDEX_FILE}`),
      fetchText(`${RELEASE_BASE}/${SIG_FILE}`)
    ])
    const parsed = JSON.parse(onlineIndex.toString('utf8'))
    const sigValid = verify(null, onlineIndex, repoPublicKey, Buffer.from(onlineSig.toString('utf8').trim(), 'base64'))
    const mismatched = expectedEntries
      .filter(([id, entry]) => parsed.plugins?.[id]?.pinnedVersion !== entry.pinnedVersion)
      .map(([id, entry]) => `${id}=${parsed.plugins?.[id]?.pinnedVersion}(expected ${entry.pinnedVersion})`)
    if (sigValid && mismatched.length === 0) {
      verified = true
      break
    }
    lastError = `sigValid=${sigValid}, mismatched=[${mismatched.join(', ')}]`
  } catch (error) {
    lastError = String(error?.message || error)
  }
  await new Promise((r) => setTimeout(r, 5000))
}
if (!verified) fail(`线上校验未通过: ${lastError}`)
const summary = expectedEntries.map(([id, entry]) => `${id}=${entry.pinnedVersion}`).join(', ')
console.log(`[publish-cli-plugin-index] 线上索引与签名校验通过（${summary}）`)
