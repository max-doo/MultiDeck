import type { PluginManifest } from '../../../shared/types/plugin'

const PLUGINS: PluginManifest[] = [
  {
    id: 'computer-use',
    name: 'Computer Use',
    vendor: 'trycua',
    category: 'automation',
    description: '让 Agent 操作真实桌面应用：定位窗口、点击、输入并验证结果。',
    icon: 'ads_click',
    carrier: 'cli',
    cliRuntime: {
      binaryName: 'cua-driver',
      pinnedVersion: '0.85.0',
      assets: {
        'win32-x64': {
          url: 'https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.85.0/cua-driver-rs-0.85.0-windows-x86_64-cli.zip',
          sha256: '2220e19dd76c30886cac74245a850a4ba4584dd927a6469b887023b8d7c5f240',
          archiveType: 'zip',
          binaryRelPath: 'cua-driver.exe',
          layout: 'directory'
        },
        'darwin-arm64': {
          url: 'https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.85.0/cua-driver-rs-0.85.0-darwin-arm64-cli.tar.gz',
          sha256: '88d4c8f6171045948f8a67896ba61e52db949a586f45d9952456d53639704d9b',
          archiveType: 'tar.gz',
          binaryRelPath: 'cua-driver',
          layout: 'directory',
          darwinAppBundleShim: { appBinaryRelPath: 'CuaDriver.app/Contents/MacOS/cua-driver' }
        },
        'darwin-x64': {
          url: 'https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.85.0/cua-driver-rs-0.85.0-darwin-x86_64-cli.tar.gz',
          sha256: '995b04cb00c815bcf3b117065d49263c107fb0cef78aca9344df31aa250022ac',
          archiveType: 'tar.gz',
          binaryRelPath: 'cua-driver',
          layout: 'directory',
          darwinAppBundleShim: { appBinaryRelPath: 'CuaDriver.app/Contents/MacOS/cua-driver' }
        },
        'linux-x64': {
          url: 'https://github.com/trycua/cua/releases/download/cua-driver-rs-v0.85.0/cua-driver-rs-0.85.0-linux-x86_64-cli.tar.gz',
          sha256: 'c4923535c44a171b6e688c4bcbda0ab104b928470b47de81828d83fd114b3880',
          archiveType: 'tar.gz',
          binaryRelPath: 'cua-driver',
          layout: 'directory'
        }
      },
      probeCmd: ['--version']
    },
    skills: ['computer-use'],
    auth: { modeId: 'local', label: '本地运行', kind: 'none' },
    version: 1
  },
  {
    id: 'flow',
    name: 'Google Flow',
    vendor: 'Google Labs',
    category: 'media',
    description: '实验性：通过第三方工具 gflow 生成和编辑图片、视频、语音及多镜头影片。',
    icon: 'flow',
    carrier: 'cli',
    cliRuntime: {
      binaryName: 'gflow',
      pinnedVersion: '0.123.0-portable.1',
      assets: {
        'win32-x64': {
          url: 'https://github.com/max-doo/multideck-flow-cli/releases/download/v0.123.0-portable.1/gflow-0.123.0-portable.1-win32-x64.zip',
          sha256: '1d4b03339bacf95f7dfa9bc28712ef2b057256b226649c4959f920ef71b43a7e',
          archiveType: 'zip',
          binaryRelPath: 'gflow.cmd',
          layout: 'directory',
          maxExtractedFiles: 12000
        },
        'linux-x64': {
          url: 'https://github.com/max-doo/multideck-flow-cli/releases/download/v0.123.0-portable.1/gflow-0.123.0-portable.1-linux-x64.tar.gz',
          sha256: '970494b4a550fb46c69df3289780524436ee458636d05eb51a37f71133280c2e',
          archiveType: 'tar.gz',
          binaryRelPath: 'gflow',
          layout: 'directory',
          maxExtractedFiles: 12000
        }
      },
      probeCmd: ['--version'],
      statusCmd: ['auth', 'status'],
      statusTimeoutMs: 30_000,
      loginCmd: ['auth', 'login', '--browser', 'chrome'],
      logoutCmd: ['auth', 'logout', '--yes'],
      injectSystemProxy: true,
      proxyProbeUrl: 'https://flow.google.com',
      proxyEnvNames: ['HTTPS_PROXY', 'HTTP_PROXY', 'GFLOW_CLI_BROWSER_PROXY'],
      setupHint: '实验性功能：安装包已校验，真实账号生成链路仍待验收。首次使用需在本机 Chrome 登录并进入 Flow 编辑器；第三方工具受 Google Labs 服务条款约束。',
      bypassWarning: 'bypass 模式下，视频生成、多镜头影片、音频与语音、场景合成及退出登录仍需确认。图片生成可直接执行，可能消耗配额或积分。',
      loginLabel: '打开 Chrome 登录 Google Flow'
    },
    skills: ['flow-cli'],
    auth: { modeId: 'cli', label: '登录 Google Flow', kind: 'cli-interactive' },
    version: 1
  },
  {
    id: 'agent-reach',
    name: 'Agent Reach',
    vendor: 'Agent Reach',
    category: 'search',
    description: '零 API 费只读抓取与检索小红书、B 站、YouTube、Reddit、X、GitHub、V2EX、雪球等 14 个平台。',
    icon: 'agent_reach',
    carrier: 'cli',
    cliRuntime: {
      binaryName: 'agent-reach',
      pinnedVersion: '1.6.3-portable.1',
      assets: {
        'win32-x64': {
          url: 'https://github.com/max-doo/multideck-agent-reach-cli/releases/download/v1.6.3-portable.1/agent-reach-1.6.3-portable.1-win32-x64.zip',
          sha256: '63dd087b94793d1b1391b9e36a82602b96a70bc0205524f79391b682b60656ef',
          archiveType: 'zip',
          binaryRelPath: 'agent-reach.cmd',
          layout: 'directory',
          maxExtractedFiles: 12000
        },
        'linux-x64': {
          url: 'https://github.com/max-doo/multideck-agent-reach-cli/releases/download/v1.6.3-portable.1/agent-reach-1.6.3-portable.1-linux-x64.tar.gz',
          sha256: '15a784bb3a0a77487807528da0eb2c3fac5fdca5fa65af704b95a01ce800b2fb',
          archiveType: 'tar.gz',
          binaryRelPath: 'agent-reach',
          layout: 'directory',
          maxExtractedFiles: 12000
        }
      },
      probeCmd: ['version'],
      statusTimeoutMs: 30_000,
      stopCmd: ['browser', 'stop'],
      injectSystemProxy: true,
      proxyProbeUrl: 'https://github.com',
      proxyEnvNames: ['HTTPS_PROXY', 'HTTP_PROXY'],
      setupHint: '安装后即可直接查询 GitHub、YouTube、V2EX、雪球与公开网页；首次在对话中启用小红书、B 站、X、Reddit 等平台时，Agent 会按需引导执行 add/login 并在 ~/.agent-reach/ 下载附加组件或专用浏览器。',
      bypassWarning: 'bypass 模式下，只读抓取与查询可直接执行；add/remove/login/logout/configure/setup/update/uninstall/transcribe 等修改环境、下载组件、变更登录态或付费转录命令仍需人工确认。'
    },
    skills: ['agent-reach'],
    auth: { modeId: 'local', label: '本地运行', kind: 'none' },
    version: 1
  },
  {
    id: 'firecrawl',
    name: 'Firecrawl',
    vendor: 'Firecrawl',
    category: 'search',
    description: '网页搜索、抓取与结构化提取。免费试用受 IP 限流，API Key 解锁完整能力。',
    icon: 'firecrawl',
    carrier: 'mcp',
    mcpServers: [
      {
        serverName: 'plugin-firecrawl',
        label: 'Firecrawl',
        type: 'http',
        url: 'https://mcp.firecrawl.dev/v2/mcp',
        exposure: 'deferred'
      }
    ],
    skills: ['firecrawl'],
    auth: {
      modeId: 'api-key',
      label: 'API Key',
      kind: 'api-key',
      optionalCredentials: true,
      fields: [
        {
          key: 'apiKey',
          label: 'API Key',
          target: 'header',
          targetName: 'Authorization',
          valueTemplate: 'Bearer {{value}}',
          optional: true,
          secret: true,
          helpUrl: 'https://www.firecrawl.dev/app/api-keys',
          placeholder: 'fc-...'
        }
      ]
    },
    dualAuth: [
      {
        modeId: 'oauth',
        label: '登录 Firecrawl',
        kind: 'oauth',
        urlOverride: 'https://mcp.firecrawl.dev/v2/mcp-oauth'
      }
    ],
    version: 1
  },
  {
    id: 'feishu',
    name: '飞书',
    vendor: '飞书',
    category: 'collaboration',
    description: '通过飞书官方 CLI 读写文档、表格、消息、日历与任务。',
    icon: 'feishu',
    carrier: 'cli',
    cliRuntime: {
      binaryName: 'lark-cli',
      pinnedVersion: '1.0.101',
      assets: {
        'win32-x64': {
          url: 'https://github.com/larksuite/cli/releases/download/v1.0.101/lark-cli-1.0.101-windows-amd64.zip',
          sha256: '3263e8368bd24c8ec523cd4757b23cff0c8c78de11d9b77cf7eb41c7d22bffde',
          archiveType: 'zip',
          binaryRelPath: 'lark-cli.exe'
        },
        'darwin-arm64': {
          url: 'https://github.com/larksuite/cli/releases/download/v1.0.101/lark-cli-1.0.101-darwin-arm64.tar.gz',
          sha256: 'c59d07d9de7e3179c29129c2d5334abc6820b2ae656d99f60b0a653c835e58d8',
          archiveType: 'tar.gz',
          binaryRelPath: 'lark-cli'
        },
        'darwin-x64': {
          url: 'https://github.com/larksuite/cli/releases/download/v1.0.101/lark-cli-1.0.101-darwin-amd64.tar.gz',
          sha256: 'c87827a0fc615465d40a891b21cc1699da882bd567691b1a757fe2cbb4865c2b',
          archiveType: 'tar.gz',
          binaryRelPath: 'lark-cli'
        },
        'linux-x64': {
          url: 'https://github.com/larksuite/cli/releases/download/v1.0.101/lark-cli-1.0.101-linux-amd64.tar.gz',
          sha256: '39bdfb5e290bd81061117b66d994f2cdf160a23139ee7bb2e01301c4e3253334',
          archiveType: 'tar.gz',
          binaryRelPath: 'lark-cli'
        }
      },
      probeCmd: ['--version'],
      statusCmd: ['auth', 'status'],
      initCmd: ['config', 'init', '--new'],
      loginCmd: ['auth', 'login', '--recommend'],
      logoutCmd: ['auth', 'logout']
    },
    skills: ['lark-cli'],
    auth: { modeId: 'cli', label: '飞书登录', kind: 'cli-interactive' },
    version: 1
  },
  {
    id: 'tencent-docs',
    name: '腾讯文档',
    vendor: '腾讯文档',
    category: 'collaboration',
    description: '在对话中检索、读取与编辑腾讯文档。',
    icon: 'tencent_docs',
    carrier: 'mcp',
    mcpServers: [
      {
        serverName: 'plugin-tencent-docs',
        label: '腾讯文档',
        type: 'http',
        url: 'https://docs.qq.com/openapi/mcp',
        exposure: 'deferred'
      }
    ],
    skills: ['tencent-docs'],
    auth: {
      modeId: 'api-key',
      label: '个人 Token',
      kind: 'api-key',
      fields: [
        {
          key: 'token',
          label: 'Token',
          target: 'header',
          targetName: 'Authorization',
          secret: true,
          helpUrl: 'https://docs.qq.com/open/auth/mcp.html'
        }
      ]
    },
    version: 1
  },
  {
    id: 'context7',
    name: 'Context7',
    vendor: 'Upstash',
    category: 'dev_design',
    description: '检索开发框架与库的最新文档和代码示例。',
    icon: 'context7',
    carrier: 'mcp',
    mcpServers: [
      {
        serverName: 'plugin-context7',
        label: 'Context7',
        type: 'http',
        url: 'https://mcp.context7.com/mcp',
        exposure: 'deferred'
      }
    ],
    skills: [],
    auth: {
      modeId: 'api-key',
      label: 'API Key',
      kind: 'api-key',
      optionalCredentials: true,
      fields: [
        {
          key: 'apiKey',
          label: 'API Key',
          target: 'header',
          targetName: 'CONTEXT7_API_KEY',
          optional: true,
          secret: true,
          helpUrl: 'https://context7.com/dashboard'
        }
      ]
    },
    dualAuth: [
      {
        modeId: 'oauth',
        label: '登录 Context7',
        kind: 'oauth',
        urlOverride: 'https://mcp.context7.com/mcp/oauth'
      }
    ],
    version: 1
  },
  {
    id: 'exa',
    name: 'Exa',
    vendor: 'Exa',
    category: 'search',
    description: '面向语义检索、学术资料与行业研究的网页搜索。',
    icon: 'exa',
    carrier: 'mcp',
    mcpServers: [
      {
        serverName: 'plugin-exa',
        label: 'Exa',
        type: 'http',
        url: 'https://mcp.exa.ai/mcp',
        exposure: 'deferred'
      }
    ],
    skills: [],
    auth: {
      modeId: 'api-key',
      label: 'API Key',
      kind: 'api-key',
      optionalCredentials: true,
      fields: [
        {
          key: 'apiKey',
          label: 'API Key',
          target: 'header',
          targetName: 'x-api-key',
          optional: true,
          secret: true,
          helpUrl: 'https://dashboard.exa.ai/api-keys'
        }
      ]
    },
    version: 1
  },
  {
    id: 'github',
    name: 'GitHub',
    vendor: 'GitHub',
    category: 'dev_design',
    description: '检索仓库、Issue、Pull Request 与代码上下文。',
    icon: 'github',
    carrier: 'mcp',
    mcpServers: [
      {
        serverName: 'plugin-github',
        label: 'GitHub',
        type: 'http',
        url: 'https://api.githubcopilot.com/mcp/',
        exposure: 'deferred'
      }
    ],
    skills: ['github'],
    auth: {
      modeId: 'api-key',
      label: 'Personal Access Token',
      kind: 'api-key',
      fields: [
        {
          key: 'token',
          label: 'Token',
          target: 'header',
          targetName: 'Authorization',
          valueTemplate: 'Bearer {{value}}',
          secret: true,
          helpUrl: 'https://github.com/settings/personal-access-tokens/new'
        }
      ]
    },
    dualAuth: [
      {
        modeId: 'oauth',
        label: '登录 GitHub',
        kind: 'oauth'
      }
    ],
    version: 1
  },
  {
    id: 'notion',
    name: 'Notion',
    vendor: 'Notion',
    category: 'notes',
    description: '搜索知识库、读取页面并在工作区中创建内容。',
    icon: 'notion',
    carrier: 'mcp',
    mcpServers: [
      {
        serverName: 'plugin-notion',
        label: 'Notion',
        type: 'http',
        url: 'https://mcp.notion.com/mcp',
        exposure: 'deferred'
      }
    ],
    skills: ['notion'],
    auth: { modeId: 'oauth', label: '登录 Notion', kind: 'oauth' },
    version: 1
  },
  {
    id: 'dingtalk',
    name: '钉钉',
    vendor: '钉钉',
    category: 'collaboration',
    description: '按需连接钉钉文档、AI 表格、待办与日历能力。',
    icon: 'dingtalk',
    carrier: 'mcp',
    mcpServers: [
      {
        serverName: 'plugin-dingtalk-docs',
        label: '钉钉文档',
        type: 'http',
        exposure: 'deferred'
      },
      {
        serverName: 'plugin-dingtalk-table',
        label: 'AI 表格',
        type: 'http',
        exposure: 'deferred'
      },
      {
        serverName: 'plugin-dingtalk-todo',
        label: '待办',
        type: 'http',
        exposure: 'deferred'
      },
      {
        serverName: 'plugin-dingtalk-calendar',
        label: '日历',
        type: 'http',
        exposure: 'deferred'
      }
    ],
    skills: ['dingtalk'],
    auth: {
      modeId: 'paste-url',
      label: '接入链接',
      kind: 'paste-url',
      hint: '从钉钉 MCP 广场分别复制各能力的 Streamable HTTP 地址。',
      helpUrl: 'https://aihub.dingtalk.com',
      expiresInDays: 30
    },
    version: 1
  },
  {
    id: 'figma',
    name: 'Figma',
    vendor: 'Figma',
    category: 'dev_design',
    description: '读取设计稿、组件与变量，辅助实现和设计核对。',
    icon: 'figma',
    carrier: 'mcp',
    mcpServers: [
      {
        serverName: 'plugin-figma',
        label: 'Figma',
        type: 'http',
        url: 'https://mcp.figma.com/mcp',
        exposure: 'deferred'
      }
    ],
    skills: ['figma'],
    auth: { modeId: 'oauth', label: '登录 Figma', kind: 'oauth' },
    dualAuth: [
      {
        modeId: 'api-key',
        label: 'Personal Access Token',
        kind: 'api-key',
        fields: [
          {
            key: 'token',
            label: 'Token',
            target: 'header',
            targetName: 'Authorization',
            valueTemplate: 'Bearer {{value}}',
            secret: true,
            helpUrl: 'https://www.figma.com/developers/api#access-tokens'
          }
        ]
      }
    ],
    version: 1
  },
  {
    id: 'atlassian',
    name: 'Atlassian',
    vendor: 'Atlassian',
    category: 'collaboration',
    description: '连接 Jira 与 Confluence，检索和更新项目及知识页面。',
    icon: 'atlassian',
    carrier: 'mcp',
    mcpServers: [
      {
        serverName: 'plugin-atlassian',
        label: 'Jira 与 Confluence',
        type: 'http',
        url: 'https://mcp.atlassian.com/v2/mcp',
        exposure: 'deferred'
      }
    ],
    skills: ['atlassian'],
    auth: { modeId: 'oauth', label: '登录 Atlassian', kind: 'oauth' },
    version: 1
  }
]

export const PLUGIN_REGISTRY: readonly PluginManifest[] = PLUGINS

export function listPluginManifests(): readonly PluginManifest[] {
  return PLUGIN_REGISTRY
}

export function getPluginManifest(id: string): PluginManifest | undefined {
  return PLUGIN_REGISTRY.find((plugin) => plugin.id === id)
}
