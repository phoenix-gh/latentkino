# 开发协作约定

- 日常修改完成并验证后，重启本项目的 Electron 开发模式，让用户直接体验最新改动。
- 不要每次修改都构建正式发布包；只有用户明确要求发布或打包时才执行正式构建。
- 重启使用正常关闭流程，保留未保存内容的确认，不强制结束用户应用或丢弃编辑。
- Windows 上不要从 Codex 的进程环境直接执行 npm start：MSIX 文件系统重定向会让应用读取 Codex LocalCache 中的旧 AppData 副本。请通过现有 Explorer 窗口的 Document.Application.ShellExecute，以隐藏 PowerShell 运行 scripts/start-dev-desktop.ps1。启动后核对 runner 实际打开的是用户原始 Roaming/MK Video Studio 数据库，而非 Packages/OpenAI.Codex/LocalCache 中的副本；不要自动覆盖或合并两份数据。
