/**
 * 构建内置文件预览扩展（preview-dxf / preview-dwg / preview-3dm / preview-skp / preview-psd / preview-tiff）：
 * - esbuild 打包单文件 IIFE renderer.js 与 classic parser.worker.js；
 * - 生成 extension.json（资源白名单按实际文件大小计算）；
 * - 输出可直接发布的分发目录与 zip（dist/preview-extensions/），以及 build-report.json。
 *
 * 用法：node scripts/build-preview-extensions.mjs [--id preview-dxf]
 */
import { createHash } from 'node:crypto'
import { cpSync, existsSync, mkdirSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from 'node:fs'
import { dirname, join, relative, resolve, sep } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'
import JSZip from 'jszip'

const repoRoot = resolve(dirname(fileURLToPath(import.meta.url)), '..')
const outRoot = join(repoRoot, 'dist', 'preview-extensions')
const zipDir = join(outRoot, 'zips')

const EXTENSION_VERSION = '1.0.0'
const DEFAULT_BRIDGE_VERSION = 1
const SEMVER_RE = /^\d+\.\d+\.\d+$/
// 固定 zip 条目时间戳：相同源码/依赖重复构建得到一致的 zip 字节与 SHA-256，便于签名索引稳定复用。
const FIXED_ZIP_DATE = new Date(Date.UTC(2026, 0, 1, 0, 0, 0))

// minAppVersion 声明各扩展所需的最低宿主版本，禁止从根 package.json 读取；
// 仅当某个扩展依赖新版宿主能力时，才单独上调该扩展的 minAppVersion。
const EXTENSIONS = [
  {
    id: 'preview-dxf',
    version: '1.0.0',
    minAppVersion: '1.4.0',
    bridgeVersion: 1,
    displayName: 'DXF 图纸预览',
    extensions: ['.dxf'],
    fileSizeLimitBytes: 8 * 1024 * 1024,
    twoD: true,
    threeD: true
  },
  {
    id: 'preview-dwg',
    version: '1.0.0',
    minAppVersion: '1.4.0',
    bridgeVersion: 1,
    displayName: 'DWG 图纸预览',
    extensions: ['.dwg'],
    fileSizeLimitBytes: 20 * 1024 * 1024,
    twoD: true,
    threeD: true
  },
  {
    id: 'preview-3dm',
    version: '1.0.0',
    minAppVersion: '1.4.0',
    bridgeVersion: 1,
    displayName: 'Rhino 3DM 预览',
    extensions: ['.3dm'],
    // NURBS 曲面/曲线的 3DM 体积远大于等价网格模型（65MB 级仅约 5 万三角面）；
    // 放宽到 256MB 以覆盖 200MB 级 NURBS 模型，实际限制以三角面预算（800 万）与内存为准。
    fileSizeLimitBytes: 256 * 1024 * 1024,
    twoD: false,
    threeD: true,
    assets: [
      {
        from: join(repoRoot, 'node_modules', 'rhino3dm', 'rhino3dm.wasm'),
        to: 'rhino3dm.wasm'
      }
    ]
  },
  {
    id: 'preview-skp',
    version: '1.0.0',
    minAppVersion: '1.4.0',
    bridgeVersion: 1,
    displayName: 'SketchUp SKP 预览',
    extensions: ['.skp'],
    fileSizeLimitBytes: 25 * 1024 * 1024,
    twoD: false,
    threeD: true
  },
  {
    id: 'preview-psd',
    version: '1.0.0',
    minAppVersion: '1.4.0',
    bridgeVersion: 1,
    displayName: 'Photoshop PSD 预览',
    extensions: ['.psd', '.psb'],
    fileSizeLimitBytes: 128 * 1024 * 1024,
    twoD: true,
    threeD: false
  },
  {
    id: 'preview-tiff',
    version: '1.0.0',
    minAppVersion: '1.4.0',
    bridgeVersion: 1,
    displayName: 'TIFF 图像预览',
    extensions: ['.tif', '.tiff'],
    fileSizeLimitBytes: 128 * 1024 * 1024,
    twoD: true,
    threeD: false
  },
  {
    id: 'preview-blend',
    version: '1.0.0',
    minAppVersion: '1.4.0',
    bridgeVersion: 1,
    displayName: 'Blender 模型预览',
    extensions: ['.blend'],
    fileSizeLimitBytes: 512 * 1024 * 1024,
    twoD: false,
    threeD: true
  }
]

function listFiles(dir, base = dir) {
  const files = []
  for (const entry of readdirSync(dir, { withFileTypes: true })) {
    const full = join(dir, entry.name)
    if (entry.isDirectory()) files.push(...listFiles(full, base))
    else if (entry.isFile()) files.push(relative(base, full).split(sep).join('/'))
  }
  return files
}

function sha256(bytes) {
  return createHash('sha256').update(bytes).digest('hex')
}

const idFilter = process.argv.includes('--id') ? process.argv[process.argv.indexOf('--id') + 1] : null

async function buildExtension(config) {
  const version = config.version ?? EXTENSION_VERSION
  const minAppVersion = config.minAppVersion
  if (typeof minAppVersion !== 'string' || !SEMVER_RE.test(minAppVersion)) {
    throw new Error(`${config.id} 的 minAppVersion 无效: ${String(minAppVersion)}`)
  }
  const bridgeVersion = config.bridgeVersion ?? DEFAULT_BRIDGE_VERSION
  if (!Number.isSafeInteger(bridgeVersion) || bridgeVersion < 1) {
    throw new Error(`${config.id} 的 bridgeVersion 无效: ${String(bridgeVersion)}`)
  }
  const sourceDir = join(repoRoot, 'extensions', config.id)
  const versionDir = join(outRoot, config.id, version)
  rmSync(versionDir, { recursive: true, force: true })
  mkdirSync(versionDir, { recursive: true })
  cpSync(join(sourceDir, 'index.html'), join(versionDir, 'index.html'))

  const common = {
    bundle: true,
    platform: 'browser',
    target: 'chrome120',
    minify: true,
    legalComments: 'none',
    logLevel: 'warning'
  }
  await build({
    ...common,
    entryPoints: [join(sourceDir, 'src', 'renderer.ts')],
    format: 'iife',
    outfile: join(versionDir, 'renderer.js')
  })
  await build({
    ...common,
    entryPoints: [join(sourceDir, 'src', 'worker.ts')],
    format: 'iife',
    outfile: join(versionDir, 'parser.worker.js')
  })
  for (const asset of config.assets ?? []) {
    if (!existsSync(asset.from)) throw new Error(`缺少扩展资源: ${asset.from}`)
    cpSync(asset.from, join(versionDir, asset.to))
  }

  const files = {}
  for (const rel of listFiles(versionDir).sort()) {
    files[rel] = { size: statSync(join(versionDir, rel)).size }
  }
  const manifest = {
    schemaVersion: 1,
    id: config.id,
    version,
    minAppVersion,
    bridgeVersion,
    displayName: config.displayName,
    extensions: config.extensions,
    downloadSizeBytes: 0,
    fileSizeLimitBytes: config.fileSizeLimitBytes,
    twoD: config.twoD,
    threeD: config.threeD,
    entry: 'index.html',
    files
  }

  // zip 内容与安装目录一致（extension.json 也在包内），文件顺序稳定
  const zip = new JSZip()
  for (const rel of listFiles(versionDir).sort()) {
    zip.file(rel, readFileSync(join(versionDir, rel)), { date: FIXED_ZIP_DATE })
  }
  // 先写入占位 extension.json 再计算最终 zip 会改变尺寸；改为直接用近似值并在写入前固定：
  // downloadSizeBytes 使用 zip 字节数，需要两轮生成（先占位，再回填，再重新生成一次以稳定）。
  manifest.downloadSizeBytes = 1
  writeFileSync(join(versionDir, 'extension.json'), JSON.stringify(manifest, null, 2))
  zip.file('extension.json', readFileSync(join(versionDir, 'extension.json')), { date: FIXED_ZIP_DATE })
  const firstPass = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } })
  manifest.downloadSizeBytes = firstPass.byteLength
  writeFileSync(join(versionDir, 'extension.json'), JSON.stringify(manifest, null, 2))
  zip.file('extension.json', readFileSync(join(versionDir, 'extension.json')), { date: FIXED_ZIP_DATE })
  const zipBytes = await zip.generateAsync({ type: 'nodebuffer', compression: 'DEFLATE', compressionOptions: { level: 9 } })

  mkdirSync(zipDir, { recursive: true })
  const zipName = `${config.id}-${version}.zip`
  writeFileSync(join(zipDir, zipName), zipBytes)

  return {
    id: config.id,
    version,
    minAppVersion,
    bridgeVersion,
    fileName: zipName,
    sizeBytes: zipBytes.byteLength,
    sha256: sha256(zipBytes),
    files: Object.fromEntries(Object.entries(files).map(([name, meta]) => [name, meta.size])),
    totalUnpackedBytes: Object.values(files).reduce((sum, meta) => sum + meta.size, 0)
  }
}

const results = []
for (const config of EXTENSIONS) {
  if (idFilter && config.id !== idFilter) continue
  const result = await buildExtension(config)
  results.push(result)
  console.log(
    `[preview-ext] ${result.id}@${result.version} zip=${(result.sizeBytes / 1024 / 1024).toFixed(2)} MB unpacked=${(result.totalUnpackedBytes / 1024 / 1024).toFixed(2)} MB sha256=${result.sha256.slice(0, 12)}…`
  )
}

const reportPath = join(outRoot, 'build-report.json')
let report = { generatedAt: new Date().toISOString(), extensions: [] }
if (idFilter && existsSync(reportPath)) {
  try {
    const previous = JSON.parse(readFileSync(reportPath, 'utf8'))
    report.extensions = previous.extensions ?? []
  } catch {
    report.extensions = []
  }
}
for (const result of results) {
  report.extensions = report.extensions.filter((entry) => entry.id !== result.id)
  report.extensions.push(result)
}
writeFileSync(reportPath, JSON.stringify(report, null, 2))
console.log(`[preview-ext] 构建完成 → ${reportPath}`)
