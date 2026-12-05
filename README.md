<div align="center">
  <img src="resources/icons/brand-mark.svg" width="80" height="80" alt="LatentKino" />
  <h1>LatentKino · 映格</h1>
  <p><strong>开源本地优先 AI 视频创作工作站 · ComfyUI / 云 GPU / MCP 原生驱动</strong></p>
  <p>An open-source, local-first AI video creation workstation powered by ComfyUI, Cloud GPUs, and native MCP.</p>
  <p>
    <a href="https://latentkino.com">官方网站</a> ·
    <a href="https://github.com/phoenix-gh/latentkino/releases">下载安装包</a> ·
    <a href="#快速开始">快速开始</a> ·
    <a href="#代码从哪里读">代码导读</a>
  </p>
</div>

---

**LatentKino（映格）** 是一款面向独立创作者、AI 漫剧团队与 Agent 用户的桌面视频创作工作站（支持 Windows 与 macOS）。它将项目级角色资产库、剧本与分镜编排、本地 ComfyUI 与云 GPU 调度、持续镜头续接、时间轴双语字幕剪辑、多平台封面预发布与本地 MCP Server 整合进同一套离线优先的桌面应用中。

> 客户端永久开源免费，支持自带任意 OpenAI 兼容模型与 ComfyUI 算力（BYOK，无平台锁定）。

## 核心特性

- **项目级资产与版本库**：一个项目可管理多集视频；角色、场景、道具、音色与图文素材均支持版本管理与两阶段提示词模板（美术设定 → 生图提示词），在分镜与视频编辑器中输入 `@素材名` 即可自动引用。
- **双模式视频制作与独立创作工具**：
  - **项目制分镜 / 持续镜头**：覆盖创意 → 剧本 → 分镜 → 素材 → 视频生成 → 接缝续接 → 成片导出全流程，支持宫格故事板与逐镜头关键帧。
  - **工具箱（无需建项目）**：独立 H3 多模态视频生成（文生 / 首帧 / 尾帧 / 首尾帧 / 多参考图音视频）、图片创作与语音创作，本地 SQLite 自动归档草稿与历史。
- **本地 ComfyUI + 云 GPU 统一调度**：原生支持本机 ComfyUI，以及 **仙宫云、Google Colab、RunningHub**；提供工作流参数 AI 自动绑定、分辨率映射、节点与模型依赖检查、无卡自动重试开机，以及任务与远端队列清空后安全自动关机／释放 GPU。
- **开放模型与全透明提示词（BYOK）**：统一通过官方 OpenAI SDK 对接任意 OpenAI 兼容文本／图片／视频接口与自定义请求头；全部内置提示词以 Markdown 存放在 `src/prompts/builtin/`，支持按创作方案覆盖、片段复用与一键重置。
- **成片时间轴、画幅适配与双语字幕**：内置时间轴剪辑器、透明自由图文子画布与输出画幅调整（如 16:9 适配 9:16 竖屏）；集成 Silero VAD 与本地多语言 Whisper，支持自动生成单语／中英双语字幕、逐条校对与 SRT 导出。
- **原生 MCP Server（Agent 直接出片）**：内建本地 HTTP MCP 服务，可接入 Claude、Cursor、Codex、Antigravity 等外部 Agent，以结构化工具自动化操控剧本、资产、分镜、渲染、时间轴与封面。
- **多平台封面与发布助手**：内置 Konva 封面编辑器与 AI 封面方案生成；配套浏览器扩展（`src/extensions/publish-assistant`）支持微信视频号、B 站、YouTube、抖音一键回填成片、双规格封面与发布文案。
- **本地优先与安全存储**：元数据保存在本机 SQLite，媒体按结构化目录归档；API 密钥与云端访问凭据使用系统级凭据库加密保存，不上传本地素材。

## 技术栈

- **桌面端与前端**：Electron 44 · React 19 · TypeScript · Vite 8 · Tailwind CSS v4 · shadcn/ui (`@base-ui/react`) · Konva
- **数据与媒体**：SQLite · FFmpeg / FFprobe · Whisper (`whisper-cli`) · Silero VAD (`onnxruntime-node`)
- **协议与生态**：`@modelcontextprotocol/sdk` · `openai` SDK · `ssh2` · `electron-builder`（Ed25519 清单验签 + 块级增量更新）

## 快速开始

### 环境要求

- **操作系统**：Windows 10/11（`x64`）或 macOS（`arm64` / `x64`）
- **Node.js**：24+ 与 npm

### 安装与启动

```bash
# 1. 克隆仓库
git clone https://github.com/phoenix-gh/latentkino.git
cd latentkino

# 2. 安装依赖
npm ci

# 3. 准备 FFmpeg / FFprobe 与 Whisper 本地工具（按需）
node scripts/prepare-media-tools.cjs
# Whisper 对齐工具准备方式见 resources/speech/whisper/README.md

# 4. 启动本地开发环境（热更新 + 后台 runner 管理器）
npm start
```

### 常用命令

| 命令 | 说明 |
| --- | --- |
| `npm start` | 启动开发会话（页面热更新、主进程与后台 runner 统一管理） |
| `npm run dev:status` | 查看当前开发会话状态、Electron 进程与数据目录 |
| `npm run dev:restart` | 正常重启开发环境（保留未保存内容确认） |
| `npm run dev:stop` | 正常退出应用并关闭开发服务 |
| `npm run prompts:build` | 从 `src/prompts/builtin/` 重新生成内置提示词索引 |
| `npm run format` / `npm run format:check` | 使用项目固定版本 Prettier 格式化／检查代码 |
| `npm run typecheck` | 运行 TypeScript 类型检查 |
| `npm test` | 运行单元与集成测试（Vitest） |
| `npm run test:e2e` | 运行桌面端 E2E 测试（Playwright） |
| `npm run package` | 构建未压缩的应用目录 |
| `npm run make:win` / `npm run make:mac` | 构建 Windows NSIS / macOS DMG 与 ZIP 安装包 |

## 使用与进阶配置

### 1. 模型与 ComfyUI 配置

1. 在「**设置 → LLM 提供商**」添加任意 OpenAI 兼容服务地址、模型与 API Key，并勾选模型用途（文本 / 图片 / 视频）。
2. 在「**ComfyUI**」模块管理本机（默认 `http://127.0.0.1:8188`）或远端服务连接，导入 ComfyUI **API 格式**工作流并使用「AI 自动绑定」配置参数映射与依赖检查。
3. 在「**云 GPU**」添加仙宫云、Google Colab 或 RunningHub 连接，即可按任务或工作流动态指定执行位置并启用自动关机策略。

### 2. Google Colab 维护者 OAuth（可选）

自建分发包若需启用 Google Colab 登录，可在同一个 Google Cloud 项目中启用 Colab API、Google Drive API 与 Google Picker API，配置 `colaboratory` 和 `drive.file` 权限，创建桌面端 OAuth 客户端并将配置文件保存至 `resources/colab-oauth.json`（已被 `.gitignore` 忽略，打包时自动注入）。

### 3. 接入外部 Agent（MCP Server）

在应用内打开「**设置 → 外部 Agent**」，启用本地 MCP 服务并复制生成的配置片段，合并到对应客户端（Claude Desktop、Cursor、Codex、Antigravity 等）的 MCP 配置即可。

### 4. 多平台发布浏览器扩展

1. 在 Chrome 或 Edge 扩展管理页开启「开发者模式」，点击「加载已解压的扩展程序」，选择仓库中的 `src/extensions/publish-assistant`。
2. 在扩展详情页开启「允许访问文件网址」。
3. 在 LatentKino「发布视频」页复制目标平台发布 JSON，打开对应平台创作页（微信视频号 / B 站 / YouTube Studio / 抖音）点击右下角按钮即可自动回填成片、封面与文案，核对后手动发布。

### 5. 数据与媒体目录结构

元数据与任务记录保存在系统应用数据目录的 `studio.sqlite`，媒体文件存放在「设置 → 媒体存储」指定目录下：

```text
项目/项目名称_ID/公共素材/角色、场景、道具、音色等/
项目/项目名称_ID/视频/视频名称_ID/图片、视频片段、音频、成片/
工具/H3视频/制作名称_ID/输入素材、图片、视频片段、音频/
工具/图片生成/制作名称_ID/…
工具/语音生成/制作名称_ID/…
公共素材/收藏、字体、缓存、待归类/
```

## 代码从哪里读

阅读源码建议沿「**页面 → 接口 → 路由 → 业务服务 → 存储**」追踪单条操作，不必从头通读：

| 位置 | 职责 | 什么时候看 |
| --- | --- | --- |
| `src/renderer/App.tsx` | 应用导航、当前项目与视频切换、页面分发 | 找某个功能的页面入口 |
| `src/components/ui/`、`src/renderer/ui.tsx` | shadcn / Base UI 公共组件与统一交互封装 | 修改按钮、弹窗、菜单、表单样式 |
| `src/features/<功能>/*Workbench.tsx` | 各业务模块界面、表单与局部编辑状态 | 追踪界面交互如何触发操作 |
| `src/features/assets/` | 共享素材、本集素材与独立图片创作编辑器 | 修改素材版本、草稿与生图流程 |
| `src/features/storyboard/` | 分镜镜头列表、逐镜头关键帧与视频段落同步 | 修改镜头编排与关键帧绑定 |
| `src/features/video-records/` | H3 工具的本地制作记录、草稿、保存与切换守卫 | 修改新建、打开、保存与未保存确认 |
| `src/features/comfy/`、`src/features/cloud/` | ComfyUI 连接、工作流绑定与仙宫云 / Colab / RunningHub 调度 | 排查云 GPU 开关机、依赖检查与队列 |
| `src/features/jobs/` | API 与 ComfyUI 图片／视频生成任务执行、恢复与取消 | 排查任务轮询、重试、下载恢复 |
| `src/features/cover/`、`src/shared/cover/` | Konva 封面画布编辑器、多语言文案与平台导出 | 修改封面元素、排版或导出尺寸 |
| `src/features/account/`、`src/shared/deep-link.ts` | 官网账号登录、`mkstudio://auth` 协议回调与凭据持久化 | 修改账号会话与协议跳转 |
| `src/features/settings/` | LLM 提供商、图片／视频默认配置、凭据解析与模型发现 | 检查密钥脱敏、模型列表与默认策略 |
| `src/preload.ts`、`src/shared/api.ts` | 渲染进程与主进程／后台之间的 IPC 类型契约 | 追踪 `window.studio.*` 接口定义 |
| `src/runner/router.ts` | 后台 runner 路由转发与边界参数校验 | 查找某个 IPC 请求对应的业务服务 |
| `src/main.ts`、`src/main/` | Electron 主进程、窗口生命周期、原生对话框、自动更新与 MCP Host | 排查窗口退出、更新验签与 MCP 服务 |
| `src/features/agent/` | 面向外部 Agent 的 MCP 工具集与预置流程服务 | 新增 MCP 工具或调整 Agent 编排 |
| `src/prompts/builtin/`、`src/features/prompts/` | 内置 Markdown 提示词模板、变量占位符与解析入口 | 修改内置提示词或新增创作环节 |
| `src/storage/` | SQLite 数据库、系统加密凭据库与媒体目录布局 | 查看数据表结构与文件落盘规则 |
| `scripts/` | 开发进程管理器、打包构建、离线 Ed25519 签名与媒体工具脚本 | 排查开发热启、打包与发布流程 |
| `tests/unit/`、`tests/integration/`、`tests/e2e/` | 单元测试、服务集成测试与 Electron 真实窗口 E2E | 验证业务规则与界面交互 |

> 例如追踪「自动保存素材草稿」：`src/features/assets/useAssetDraft.ts`（调用 `window.studio.assets.saveDraft`）→ `src/runner/router.ts`（转发 `assets.saveDraft`）→ `src/features/assets/draft-service.ts`。

## 开发协作与第三方声明

- 代码风格、模块边界与界面规范请参考 [AGENTS.md](AGENTS.md)。
- 内置提示词模板编写规范见 [src/prompts/builtin/README.md](src/prompts/builtin/README.md)。
- FFmpeg 等随包工具及开源组件许可声明见 [THIRD-PARTY-NOTICES.txt](THIRD-PARTY-NOTICES.txt)。
