# `gflow` 常用命令速查

所有业务命令优先追加 `--json`；完整参数随时查 `gflow <命令> --help`。

## 1. 会话与只读诊断（0 积分）

- `gflow --version`：查看 CLI 版本
- `gflow credits user --json`：探测当前默认账号登录态（`authenticated`）与积分余额（`credits`）
- `gflow auth list`：列出本地 Profile
- `gflow auth status`：完整 Flow 会话探测（约 11–14 秒，无 `--json`）
- `gflow models` / `gflow capabilities` / `gflow doctor`：查看模型列表、能力矩阵与健康检查
- `gflow data` / `gflow generations`：查询本地生成历史

## 2. 图片（常规生图通常 0 Flow 积分，占每日配额）

- 文生图：`gflow image t2i "<prompt>" --out "<dir>" --json`
- 图生图：`gflow image i2i "<prompt>" --ref "<image>" --out "<dir>" --json`
- 统一入口：`gflow image gen ... --json`
- 批量生成：`gflow image batch ...` 或 `gflow run --config <batch.json>`
- 上传参考图：`gflow image upload "<file>" --json`
- 拆图层（RGBA PNG）：`gflow image layers ... --json`
- 分层 SVG：`gflow image svg ... --json`（可配合 `gflow image pptx` 转为可编辑 PPTX，0 积分）
- 放大（2K/4K/8K）：`gflow image upscale ... --json`

## 3. 视频与多镜头（⚠️ 消耗 Flow 积分，需人工确认）

- 文生视频：`gflow video t2v "<prompt>" --out "<dir>" --json`
- 图生视频：`gflow video i2v "<image>" "<prompt>" --out "<dir>" --json`
- 参考图生视频：`gflow video r2v "<prompt>" --out "<dir>" --json`
- 延长 / 编辑 / 放大：`gflow video extend` / `edit` / `upscale`
- 多镜头影片：`gflow movie template`（生成配置模板，0 积分）/ `gflow movie run`（⚠️ 扣费）
- 场景合成：`gflow scene create`（⚠️ 可能扣费）/ `gflow scene show`
- **本地免积分后处理**：`gflow video assemble` / `gflow video captions` / `gflow video transcribe`

## 4. 音频、语音与角色

- 语音合成：`gflow voice tts "<text>" --out-file "<file>" --json`
- 音效生成：`gflow audio generate ...`
- 角色管理：`gflow character --help`

## 5. 异常恢复

- `gflow reconcile`：核对结果未知（`charged: "maybe"`）的排队任务，避免重复提交扣费
- `gflow cancel <job-id>`：取消排队任务
- `gflow download <media-id>`：按 media ID 下载已生成视频
