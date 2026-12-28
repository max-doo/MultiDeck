/**
 * 发布内置文件预览扩展的分发资产到 GitHub Release（固定 tag：preview-extensions）。
 *
 * - 先运行 scripts/build-preview-extensions.mjs 生成 zip（或 --skip-build 复用现有产物）；
 * - 生成 preview-ext-index.json（四平台包条目 + DWG 官方 LibreDWG 转换器钉死哈希）；
 * - 使用 OTA 生产 Ed25519 私钥签名生成 preview-ext-index.json.sig，并用仓库公钥自检；
 * - 用 gh CLI 创建非 Latest 的 preview-extensions Release 并上传索引、签名与 zip。
 *
 * 用法：node scripts/publish-preview-extensions.mjs [--dry-run] [--skip-build] [--key-file <pem>]
 */
import { createPrivateKey, createPublicKey, sign, verify } from 'node:crypto'
import { spawnSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { dirname, join, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const REPO = 'max-doo/MultiDeck'
const TAG = 'preview-extensions'
const INDEX_FILE = 'preview-ext-index.json'
const SIG_FILE = 'preview-ext-index.json.sig'
const RELEASE_BASE = `https://github.com/${REPO}/releases/download/${TAG}`

// GNU LibreDWG 0.15 官方原包（不重打包、不镜像）：大小与 SHA-256 在此钉死并随索引签名。
const OFFICIAL_DWG_CONVERTER = {
  id: 'libredwg-win64',
  version: '0.15',
  url: 'https://github.com/LibreDWG/libredwg/releases/download/0.15/libredwg-0.15-win64.zip',
  sizeBytes: 13193849,
  sha256: 'd1470a554df855d6adc6423e6e6dc564ff1ac64506d552c34816ce6b454e23da',
  homepage: 'https://www.gnu.org/software/libredwg/',
  licenseNote: 'GNU LibreDWG 以 GPL-3.0 发布，另含 libiconv（LGPL-2.1）组件'
}

// Blender 官方便携版原包（不镜像、不重打包）：Windows x64 ZIP，大小与 SHA-256 来自 Blender 官方 sha256 清单。
const OFFICIAL_BLENDER_PORTABLE = {
  id: 'blender-portable-win64',
  version: '5.2.6',
  url: 'https://download.blender.org/release/Blender5.2/blender-5.2.6-windows-x64.zip',
  sizeBytes: 405737032,
  sha256: '005457c5228eb777adadc3587a8d8eef864cac730b92001f6cffd1918c1f033e',
  homepage: 'https://download.blender.org/release/Blender5.2/',
  licenseNote: 'Blender 以 GPL-3.0 发布，将从 Blender 官方服务器下载原包并校验哈希'
}

const ALL_PLATFORMS = ['win32-x64', 'win32-arm64', 'darwin-x64', 'darwin-arm64', 'linux-x64', 'linux-arm64']

const argv = process.argv.slice(2)
const dryRun = argv.includes('--dry-run')
const skipBuild = argv.includes('--skip-build')
const keyFileArg = argv.includes('--key-file') ? argv[argv.indexOf('--key-file') + 1] : null
const defaultKeyFile = process.env.LOCALAPPDATA
  ? join(process.env.LOCALAPPDATA, 'MultiDeck-OTA-ReleaseKey', 'update-private-key.pem')
  : ''
const keyFile = keyFileArg || process.env.MULTIDECK_UPDATE_PRIVATE_KEY_FILE || defaultKeyFile

function fail(message) {
  console.error(`[publish-preview-ext] ${message}`)
  process.exit(1)
}

function run(command, args, options = {}) {
  const result = spawnSync(command, args, { cwd: repoRoot, encoding: 'utf8', ...options })
  if (result.error) fail(`无法运行 ${command}: ${result.error.message}`)
  return result
}

if (!skipBuild) {
  const build = run(process.execPath, [join(repoRoot, 'scripts', 'build-preview-extensions.mjs')], { stdio: 'inherit' })
  if (build.status !== 0) fail('扩展构建失败')
}

const reportPath = join(repoRoot, 'dist', 'preview-extensions', 'build-report.json')
if (!existsSync(reportPath)) fail(`缺少构建报告: ${reportPath}，请先运行 build:preview-extensions`)
const report = JSON.parse(readFileSync(reportPath, 'utf8'))
const SEMVER_RE = /^\d+\.\d+\.\d+$/
const EXPECTED_EXTENSION_IDS = [
  'preview-dxf',
  'preview-dwg',
  'preview-3dm',
  'preview-skp',
  'preview-psd',
  'preview-tiff',
  'preview-blend'
]
const reportIds = new Set((report.extensions || []).map((entry) => entry.id))
const missingIds = EXPECTED_EXTENSION_IDS.filter((id) => !reportIds.has(id))
if (missingIds.length > 0 || report.extensions.length !== EXPECTED_EXTENSION_IDS.length) {
  fail(
    `构建报告应包含 ${EXPECTED_EXTENSION_IDS.length} 个扩展（${EXPECTED_EXTENSION_IDS.join(', ')}），实际为 ${report.extensions.length} 个` +
      (missingIds.length > 0 ? `，缺少: ${missingIds.join(', ')}` : '')
  )
}
for (const entry of report.extensions) {
  if (typeof entry.minAppVersion !== 'string' || !SEMVER_RE.test(entry.minAppVersion)) {
    fail(`扩展 ${entry.id} 缺少有效的 minAppVersion，请重新运行 pnpm run build:preview-extensions`)
  }
  if (!Number.isSafeInteger(entry.bridgeVersion) || entry.bridgeVersion < 1) {
    fail(`扩展 ${entry.id} 缺少有效的 bridgeVersion，请重新运行 pnpm run build:preview-extensions`)
  }
}

function platformEntries(platform) {
  return report.extensions
    .filter((entry) => platform === 'win32-x64' || (entry.id !== 'preview-dwg' && entry.id !== 'preview-blend'))
    .map((entry) => ({
      id: entry.id,
      version: entry.version,
      minAppVersion: entry.minAppVersion,
      bridgeVersion: entry.bridgeVersion,
      url: `${RELEASE_BASE}/${entry.fileName}`,
      sizeBytes: entry.sizeBytes,
      sha256: entry.sha256
    }))
}

const index = {
  schemaVersion: 1,
  generatedAt: new Date().toISOString(),
  packages: Object.fromEntries(ALL_PLATFORMS.map((platform) => [platform, platformEntries(platform)])),
  externalTools: { dwgConverter: OFFICIAL_DWG_CONVERTER, blenderPortable: OFFICIAL_BLENDER_PORTABLE }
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

const releaseDir = join(repoRoot, 'dist', 'preview-extensions', 'release')
mkdirSync(releaseDir, { recursive: true })
writeFileSync(join(releaseDir, INDEX_FILE), rawIndex)
writeFileSync(join(releaseDir, SIG_FILE), signature)
const zipFiles = []
for (const entry of report.extensions) {
  const zipPath = join(repoRoot, 'dist', 'preview-extensions', 'zips', entry.fileName)
  if (!existsSync(zipPath)) fail(`缺少扩展包: ${zipPath}`)
  copyFileSync(zipPath, join(releaseDir, entry.fileName))
  zipFiles.push(join(releaseDir, entry.fileName))
}
// 上传顺序必须为 zip → 索引 → 签名：客户端可能随时拉到旧索引或新索引，
// 先保证所有 zip 可下载，再切换索引，最后更新签名，避免出现短暂的 404/版本错配窗口。
const uploadFiles = [...zipFiles, join(releaseDir, INDEX_FILE), join(releaseDir, SIG_FILE)]

console.log(`[publish-preview-ext] 索引已签名（${rawIndex.length} 字节），待上传资产：`)
for (const file of uploadFiles) console.log(`  - ${file}`)

if (dryRun) {
  console.log('[publish-preview-ext] --dry-run：仅生成签名索引与暂存资产，不上传')
  process.exit(0)
}

const ghVersion = run('gh', ['--version'])
if (ghVersion.status !== 0) fail('未找到 gh CLI，无法发布 Release')

// GitHub API 偶发 EOF/超时：元数据查询与创建做有限重试，避免误判为“Release 不存在”。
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
    `MultiDeck 文件预览扩展资源：Ed25519 签名索引（preview-ext-index.json / .sig）与 ${report.extensions.length} 个内置扩展包。`,
    '',
    '- 由 scripts/publish-preview-extensions.mjs 生成并发布',
    '- 验签公钥见仓库 build/update-public-key.pem',
    '- 该 Release 为资源分发用，不参与应用内更新检查（latest=false）'
  ].join('\n')
  const create = await ghRetry([
    'release', 'create', TAG, '-R', REPO,
    '--title', 'MultiDeck 预览扩展资源',
    '--notes', notes,
    '--latest=false'
  ])
  if (create.status !== 0) {
    const output = `${create.stderr || ''}${create.stdout || ''}`
    if (/already exists/i.test(output)) {
      console.log(`[publish-preview-ext] Release 已存在（并发/重试），继续上传`)
    } else {
      fail(`创建 Release 失败: ${create.stderr || create.stdout}`)
    }
  } else {
    console.log(`[publish-preview-ext] 已创建 Release tag=${TAG}`)
  }
} else {
  try {
    const info = JSON.parse(view.stdout)
    if (info.isLatest) {
      const edit = run('gh', ['release', 'edit', TAG, '-R', REPO, '--latest=false'])
      if (edit.status !== 0) fail(`取消 Latest 标记失败: ${edit.stderr}`)
    }
    console.log(`[publish-preview-ext] Release 已存在: ${info.url || TAG}`)
  } catch {
    console.log(`[publish-preview-ext] Release 已存在: ${TAG}`)
  }
}

const zipUpload = await ghRetry(['release', 'upload', TAG, '-R', REPO, '--clobber', ...zipFiles])
if (zipUpload.status !== 0) fail(`上传扩展包失败: ${zipUpload.stderr || zipUpload.stdout}`)
const indexUpload = await ghRetry(['release', 'upload', TAG, '-R', REPO, '--clobber', join(releaseDir, INDEX_FILE)])
if (indexUpload.status !== 0) fail(`上传索引失败: ${indexUpload.stderr || indexUpload.stdout}`)
const sigUpload = await ghRetry(['release', 'upload', TAG, '-R', REPO, '--clobber', join(releaseDir, SIG_FILE)])
if (sigUpload.status !== 0) fail(`上传签名失败: ${sigUpload.stderr || sigUpload.stdout}`)
console.log(`[publish-preview-ext] 上传完成：${RELEASE_BASE}/${INDEX_FILE}`)

// 上传后校验线上可见版本：CDN 缓存可能导致短时间拉到旧索引/旧签名，失败时轮询等待。
async function fetchText(url) {
  const res = await fetch(`${url}?t=${Date.now()}`)
  if (!res.ok) throw new Error(`HTTP ${res.status}`)
  return Buffer.from(await res.arrayBuffer())
}

let verified = false
let lastError = ''
for (let attempt = 0; attempt < 12; attempt += 1) {
  try {
    const [onlineIndex, onlineSig] = await Promise.all([
      fetchText(`${RELEASE_BASE}/${INDEX_FILE}`),
      fetchText(`${RELEASE_BASE}/${SIG_FILE}`)
    ])
    const parsed = JSON.parse(onlineIndex.toString('utf8'))
    const entries = Object.values(parsed.packages || {}).flat()
    const versions = new Set(entries.map((entry) => `${entry.id}@${entry.version}`))
    const allVersionsMatch = report.extensions.every((entry) => versions.has(`${entry.id}@${entry.version}`))
    const sigValid = verify(null, onlineIndex, repoPublicKey, Buffer.from(onlineSig.toString('utf8').trim(), 'base64'))
    if (sigValid && allVersionsMatch) {
      verified = true
      break
    }
    lastError = `sigValid=${sigValid}, allVersionsMatch=${allVersionsMatch}`
  } catch (error) {
    lastError = String(error?.message || error)
  }
  await new Promise((r) => setTimeout(r, 5000))
}
if (!verified) fail(`线上校验未通过（CDN 尚未同步？）：${lastError}`)

for (const entry of report.extensions) {
  let ok = false
  for (let attempt = 0; attempt < 6; attempt += 1) {
    try {
      const res = await fetch(`${RELEASE_BASE}/${entry.fileName}?t=${Date.now()}`, { method: 'HEAD' })
      const length = Number(res.headers.get('content-length'))
      if (res.ok && length === entry.sizeBytes) {
        ok = true
        break
      }
      lastError = `HTTP ${res.status}, content-length=${length}, expected=${entry.sizeBytes}`
    } catch (error) {
      lastError = String(error?.message || error)
    }
    await new Promise((r) => setTimeout(r, 5000))
  }
  if (!ok) fail(`线上扩展包校验失败 ${entry.fileName}: ${lastError}`)
}
console.log(`[publish-preview-ext] 线上索引签名与 ${report.extensions.length} 个扩展包均已校验通过`)
