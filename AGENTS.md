# 开发协作约定

## 代码可读性与统一风格

- 源码首先要方便人阅读。使用项目固定版本的 Prettier 和 `.prettierrc.json`，不要手工压缩代码，也不要为了减少行数合并语句。
- 修改后运行 `npm run format`；交付前运行 `npm run check`（格式检查、类型检查、单元及集成测试）。界面行为变更还需验证对应 E2E 场景。
- 新写或实质修改的代码，每条声明只定义一个变量；React 状态各自声明。普通语句和 import 分行书写。
- 业务变量和函数使用表达用途的英文名称，例如 `workspace`、`selectedAsset`、`saveAssetDraft`。避免 `w`、`a`、`data2` 等需要读者反复猜测的名称；简单循环索引可以用 `index`。
- 注释使用中文解释业务原因、输入输出约束、异步时序和特殊边界；不要逐行翻译代码。复杂入口先交代本模块负责什么。
- React 页面依次组织为：类型和常量、状态、派生数据、副作用、操作函数、界面。长事件处理提取为具名函数，多层条件提取为具名判断或子组件。
- 页面负责展示和交互，service 负责业务规则，router 负责转发和边界校验。跨模块共享的状态规则只定义一次。复杂逻辑不能仅靠格式化宣称整理完成。
- 格式整理与行为重构分开验证；现有长组件逐个整理，不为满足行数指标机械拆文件。
- 阅读入口、目录职责和验证方式见 README 的“代码从哪里读”章节。

## 运行与数据

- 日常修改完成并验证后，重启本项目的 Electron 开发模式，让用户直接体验最新改动。
- 不要每次修改都构建正式发布包；只有用户明确要求发布或打包时才执行正式构建。
- 重启使用正常关闭流程，保留未保存内容的确认，不强制结束用户应用或丢弃编辑。
- Windows 上不要从 Codex 的进程环境直接执行 npm start：MSIX 文件系统重定向会让应用读取 Codex LocalCache 中的旧 AppData 副本。请通过现有 Explorer 窗口的 Document.Application.ShellExecute，以隐藏 PowerShell 运行 scripts/start-dev-desktop.ps1。启动后核对 runner 实际打开的是用户原始 Roaming/MK Video Studio 数据库，而非 Packages/OpenAI.Codex/LocalCache 中的副本；不要自动覆盖或合并两份数据。
