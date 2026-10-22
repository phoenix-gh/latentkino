# MK Video Studio

Windows 桌面视频工作站。一个项目可以制作多个视频，并在项目内复用带版本的角色、场景与道具参考图。

## 使用

0.1.13 修复 H3 原生正文返回后未写入提示词框：兼容原生正文、H3 字段对象及原有双语 JSON；仅英文时写入英文框、保留中文并切换英文提交。Log 支持复制已返回的英文提示词，复用历史内容不必再次调用模型。更新版位于 `out/h3-response-writeback/`。

0.1.12 右上角新增 Log，查看各环节实际 LLM 请求 JSON、返回内容、错误、模板类型/版本/自定义状态及模型。日志独立保存在用户数据目录 llm-logs/，认证信息脱敏，旧请求无法补录。更新版位于 `out/llm-request-logs/`。

0.1.11 修复生成方案面板高度：左右编辑区、镜头描述和双语提示词随剩余页面空间伸展，底部操作随面板贴底；小窗口保留滚动。更新版位于 `out/fill-workbench-height/`。

0.1.10 新增独立「H3 提示词」设置页，五种模式分别配置完整系统/任务模板，支持占位符、预览和恢复默认；不再追加隐藏写作规则。更新版位于 `out/h3-prompt-settings/`。

0.1.9 文生视频隐藏引用素材区域，「编写当前提示词」移入镜头描述输入框右下角；类型变更和缺图警示合并为按钮旁的图标，悬停或键盘聚焦查看。更新版位于 `out/compact-prompt-editor/`。

0.1.8 在段落标题右侧选择生成类型，按段保存 T2VA/I2VA/FL2VA/L2VA/Reference。编写提示词时注入对应规则并检查图片；提交时按每段类型选择兼容工作流。更新版位于 `out/segment-generation-modes-final/`。

0.1.7 将生成方案拆成「规划」和「生成提示词」两个独立模板。先规划并检查段落，再编写当前段落中英文提示词；「生成当前段落」移到中文/英文切换后。更新版位于 `out/separate-plan-prompts/`。

0.1.6 将 AI 工作流绑定从提示词模板设置中移除；AI 自动绑定继续使用内置提示词。其余五个环节仍可自定义。更新版位于 `out/builtin-workflow-binding/`。

0.1.5 新增「设置 → 提示词模板」，支持各 LLM 环节独立编辑系统/任务提示词、使用占位符、示例预览，以及分别恢复默认。更新版位于 `out/prompt-template-settings/`；旧配置继续保留。详见 `docs/verification/prompt-template-settings.md`。

0.1.4 将生成方式移到每次视频生成时选择，更新版位于 `out/per-generation-mode/`。项目设置不再指定 T2VA/I2VA 等方式；点击生成后选择本次方式和兼容工作流，检查后确认。

0.1.3 修复已配置模型但未选择默认时无法生成的问题，更新版位于 `out/model-selection-fix/`。只有一个启用模型时自动使用；有多个模型时请选择工作站默认或项目模型。

0.1.2 新增「AI 自动绑定」，更新版位于 `out/ai-binding-update/`。导入 API JSON，在「参数绑定」选择分析模型并点击「AI 自动绑定」，检查建议后保存。已有目标绑定不会被 AI 覆盖。

0.1.1 参数绑定更新版放在 `out/binding-update/`：安装包为该目录下的 `make/squirrel.windows/x64/MK-Video-Studio-Setup.exe`，可直接运行 `MK Video Studio-win32-x64/mk-video-studio.exe`。先保存或复制旧版窗口中尚未保存的配置，再关闭旧版并启动更新版。

1. 安装 `out/make/squirrel.windows/x64/MK-Video-Studio-Setup.exe`，或直接运行 `out/MK Video Studio-win32-x64/mk-video-studio.exe`。
2. 在「模型与工作流」中添加 OpenAI 兼容的 LLM 提供商、模型和密钥，可配置多个提供商及自定义请求头。
3. 已预填本机 ComfyUI 地址 `http://127.0.0.1:8188`。导入 ComfyUI 导出的 **API 格式**工作流，选择图片或视频类型，配置统一参数到节点输入的映射，以及实际成品输出节点。保存编辑会产生新工作流版本，需要在项目设置中明确选择。
4. 在项目设置中选择默认图片/视频工作流及画幅规则。先使用工作流「检查」和「试运行」验证映射，再进入制作；视频生成方式在每次提交时选择。
5. 新建视频，依次编辑并确认创意、脚本、分镜、素材、生成方案。双语提示词可以独立编辑，并选择本次提交语言。
6. 右上角「历史」可以预览、下载、采用旧版本或恢复参数。全部镜头验收后生成成片，预览并导出。

视频尺寸在「创意与规格」中按视频设置；比例未锁定时可在顶部切换。分段卡片不提供时长控件，分段时长由已确认分镜和工作流限制规划。单段视频隐藏分段卡片区。声音保留视频模型生成的音轨。

## 数据与凭据

元数据保存在应用用户目录的 SQLite 数据库；媒体默认位于 Windows「视频/MK Video Studio」，可在设置中更改，新目录只影响之后保存的文件，已有素材仍引用原位置。备份需同时保存用户目录、凭据文件及媒体目录。密钥使用 Windows 系统凭据加密；更换 Windows 账户不能直接解密。

任务提交响应丢失时会核对 ComfyUI 队列与历史，不会自动重复提交。状态不明时先检查服务队列。当前使用队列/历史轮询显示真实任务状态，不提供虚构的生成百分比。

## 开发与验证

需要 Windows、Node.js 24 和 npm。执行 `npm ci`，准备 FFmpeg/FFprobe 后运行 `node scripts/prepare-media-tools.cjs`，然后 `npm start`。

校验：`npm run typecheck`、`npm test`；构建后执行 `npm run test:e2e`。构建桌面目录使用 `npm run package`，生成安装包使用 `npm run make`。E2E 使用独立临时数据库和本地模拟服务，不调用实际模型或向本机 ComfyUI 提交生成任务。

FFmpeg 工具随发布包放在 `resources/media-tools`，其可执行文件不纳入 Git。版本、来源与 SHA-256 见该目录 `manifest.json`；许可证和构建说明随包附带。对应完整构建及源码由 Gyan.dev 的 FFmpeg 构建页面提供：https://www.gyan.dev/ffmpeg/builds/ 。应用调用独立的 FFmpeg 进程进行媒体处理。

## 当前验证边界

已使用真实 Electron、SQLite 和 FFmpeg 验证本地流程；外部生成链路使用本地模拟的 OpenAI 兼容接口和 ComfyUI 协议验证。真实模型输出、节点依赖和用户工作流参数需要配置后联调。第一版不自动设计跨段连续动作，也不增加独立配音或声音编辑。
