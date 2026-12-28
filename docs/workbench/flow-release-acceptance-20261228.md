# Google Flow 1.4.0 发布前验收

> Created: 2026-12-28 09:44 +08:00

## 结论
- GitHub 发布 v0.123.0-portable.1 的 Windows ZIP 为 89,138,981 字节，实下载 SHA-256 为 1d4b03339bacf95f7dfa9bc28712ef2b057256b226649c4959f920ef71b43a7e，与 GitHub API release asset digest、产品内置注册表和已签名索引完全一致。
- Linux 发布资产 API digest 为 970494b4a550fb46c69df3289780524436ee458636d05eb51a37f71133280c2e，与注册表和签名索引一致；未下载执行 Linux 包。
- 线上索引/签名资产 digest 分别为 2e957752b403b4f8e238e6387a7334ae18858495bfc16d381fb3a7fd7f1e2e09、5e5aecef18843f06cdd0e2c25a2c0106e4dccafe078ded060aa61ee2ad44fae2，与本地发布原件逐字节摘要一致；使用仓库 Ed25519 公开密钥验签通过。未使用私钥，未发布或更换索引。
- 此前本地独立重打包的 ZIP 摘要不同属不同构建产物，不应替换已发布可信固定摘要。本机直连 GitHub CDN 握手失败，因此在云电脑获取发布原件、转移到本机后再次校验，避免重复下载。

## 隔离测试
使用真实签名索引字节、真实发布 ZIP、GitHub 合法域名及重定向响应的本地传输 fixture；保留真实 PluginService、CliPluginCatalog、下载流写盘及哈希验证、解包和子进程，不修改清单或摘要。实例与正式安装、账户和配置隔离。本次通过：
- 市场服务 CLI 安装入口、版本检测（python -m gflow_cli, version 0.123.0）、空配置 auth status 正确未登录。
- Skill 复制、宿主启用/停用事件及重新启用；真实受管目录、Skill 卸载后不残留。
- 相关插件 Registry/Catalog/Runtime/Service 35 项回归通过。
证据：scratch/flow-release-20261228/flow-release.test.ts 与 flow-release-rerun.log、registry-regression.log。此前 UI 向导已验证；此次本地传输 fixture 不等同真实 CDN 线上市场下载，亦不等同实际 Google 登录。

## 发版处理
真实 Google 账户 OAuth/浏览器登录、账号过期、生成/扣费、远端任务取消仍未验收。先在 Flow 市场描述及安装提示标记「实验性」，不承诺真实生成链路；用户明确选择测试账号并亲自登录后再验收，不擅自生成扣积分内容。正式版用户数据、插件、VPS 未修改。