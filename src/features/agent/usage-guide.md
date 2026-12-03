# MK Video Studio 使用指南

## 先确定要改哪一层

项目可以是一部系列作品，保存统一画风、默认创作方案，以及可跨集复用的角色、场景和道具。项目中的每个视频可以是一集，有自己的创意、制作方式和本集素材。分镜制作用故事脚本规划分镜和素材，再制作各镜头；持续镜头制作先把创意拆成段落，再制作首段和续接段。工具箱可以单独试做一张图或一段视频。可以通过 `list_projects`、`get_project`、`create_project`、`update_project`、`delete_project` 管理项目，通过 `list_videos`、`create_video`、`update_video`、`delete_video` 管理视频；修改和删除需携带最新 `revision`。

“让这一集开头更紧张”可以直接改本集脚本。“让这个系列以后都从冲突开场”适合写进系列采用的故事脚本模板。“让这一张图更暗”可以改本次出图的提示词。先确定用户希望影响的作品和环节，再选择修改对象。

## 一份模板怎样变成一次模型请求

1. **选方案和环节。** 创作方案是一组用途不同的模板。生成故事脚本时，应用优先使用视频指定的方案，其次是项目默认方案，最后是“通用”。方案缺少某个创作环节时，该环节回退到通用模板。同一个视频生成分镜时会另取分镜模板；想让分镜延续脚本中的情节，要让分镜模板引用本集脚本或包含它的上下文。
2. **读取当前生效的正文。** 每份模板有系统提示词和任务提示词。系统提示词适合写角色、风格和长期遵守的创作规则；任务提示词适合写这次要交付什么，以及要参考哪些输入。模板有已保存的修改时使用修改后的正文，否则使用该模板的默认正文。
3. **填入本次数据。** 应用按环节准备实际值，一次性展开两段正文里的占位符。比如剧本模板可用 `{{brief}}` 取本集创意，用 `{{visual_style}}` 取生效画风，也可用 `{{context_json}}` 引用该环节整理好的上下文。模型能读到哪些业务资料，取决于模板实际引用了什么。编写模板时应保留占位符，把本集的具体情节放进创意或脚本。每个环节支持的变量以该模板列出的清单为准。
4. **交给模型并接收结果。** 写剧本时，展开的系统提示词作为 `system` 消息，展开的任务提示词作为 `user` 消息发给文字模型，返回的正文成为本集脚本。分镜等环节需要程序能解析的结构，`{{output_requirements}}` 会展开为该环节的输出约定。可以调整分镜的叙事和运镜要求，同时保留这个占位符，让应用能把结果读回分镜编辑器。

例如，两集共用的剧本模板可以这样写：

| 位置                     | 内容                                                                             |
| ------------------------ | -------------------------------------------------------------------------------- |
| 系统提示词               | 你是悬疑编剧。开场先呈现矛盾，最后用一个可拍摄的动作揭示线索。直接返回剧本正文。 |
| 任务提示词               | 把「{{brief}}」写成一集短剧，画风采用「{{visual_style}}」。                      |
| 第一集发给模型的任务消息 | 把「末班车司机收到明天的车票」写成一集短剧，画风采用「雨夜写实」。               |

第二集填入自己的创意时，开场规则仍然生效，车票的情节只属于第一集。MCP 的模板预览使用示例值，可以检查展开后的两段文字；真正生成时才取当前作品的数据并调用模型。

## 写提示词与生成画面

- **素材图片与音频。** 角色、场景和道具的“美术设计”模板帮助文字模型把简述扩写为画面描述。使用“图片提示词”模板直接出图时，应用把画面描述、构图等被引用的值填进去，将展开后的两段文字合成一条提示词交给图片模型。已写好的完整素材提示词可以直接提交。项目共享的 BGM（`bgm`）和音效（`sfx`）可用 `create_asset` 新建并用 `import_asset_audio` 导入整段或截取区间；素材已有候选图片或音频版本（音色/BGM/音效）时，可调用 `adopt_asset_version` 将指定版本采用为正式版本。
- **视频段落。** “写描述”负责镜头里发生什么；执行“适配”时，应用根据工作流对应的模型写法和生成模式，把这段描述改写为可提交的视频提示词。改系列叙事风格时看创作方案，改某种模型需要的参考图标记、镜头时间线等表达方式时看模型写法。
- **提示词片段。** 常复用的一句布光或风格描述可以存成片段。插入时复制的是当时的文字，之后修改片段只影响以后插入的副本。

## 从分镜到成片

故事创作和自由创作的「视频创作」工作台把本集分为若干分镜段，每段可以编排多个连续镜头。从分镜规划出来的生成段落，分别保存自己的生成方式、参考图和最终提示词。直接写入某段最终提示词会跳过模板改写，提交时使用选定语言的正文。编辑分镜和提示词都只保存内容。显式提交某段后，应用才会创建任务，任务记录保留生成状态和成片；生成成功后可调用 `adopt_segment_video` 采用结果，全部段落采用后即可进入剪辑。

## 从剪辑到预发布 · 剪辑部分

全部段落都采用了生成结果并通过衔接检查后，本集就可以进入剪辑。`get_edit_timeline` 是入口：未就绪时它只列出哪些段落还没采用或待检查，不会创建剪辑工程；就绪后第一次读取会按已采用的 A-roll 自动铺好视频轨，之后剪辑工程独立保存，不再随段落自动重铺。

1. **看时间轴。** `get_edit_timeline` 返回各轨片段（单位秒）、成片时长、字幕条数和最近的预览/成片。所有写操作都由应用读取最新修订号，不需要传 revision；用户在界面上同时编辑时，未保存的改动可能需要重新打开剪辑页。
2. **配乐与音效。** `import_edit_media` 支持导入本机素材（`path`，可选 `title` 自定义名称），也支持直接引用项目共享 BGM/音效素材（`sharedAssetId`，来自 `get_edit_timeline` 的 `sharedAudioAssets` 或 `list_assets`，不复制文件）；传 `placeAsMusic: true` 会铺到配乐轨并替换原有配乐，传 `placeAsSfx: true` 配合 `startSeconds` 可在指定时刻追加音效。已有音频素材列表见 `get_edit_timeline` 的 `audioSources`，可用 `manage_edit_audio` 重命名/删除本地导入音频素材（`rename_source` / `remove_source`），或重命名/移除配乐与音效轨片段（`rename_clip` / `remove_clip`）。
3. **字幕。** `generate_subtitles` 在后台识别视频轨原声，可选第二行语言生成双语字幕。它立即返回，进度和失败段落在 `get_edit_timeline` 的 `subtitles.job` 中；完成后字幕轨被整体替换并保存，规则与界面上的“生成字幕”相同。
4. **剪辑规格、多版式、轨道显隐、字幕样式与图文。** `get_edit_timeline` 同时返回原视频规格 `spec`、输出画布 `canvas`、多版式列表 `variants`（及当前 `activeVariantId`、`hiddenTracks`）、原声/译文字幕样式，以及当前时间轴上的图文列表 `graphics` 与项目共享图文 `sharedGraphics`。
   - **多版式剪辑**：调用 `manage_edit_variants`（`add` / `switch` / `remove`）可在共享同一条时间轴的前提下同时维护 `16:9` 与 `9:16` 等多个版式，每个版式独立保存自己的画布、字幕样式、图文位置与隐藏轨道。
   - **画布、样式与轨道显隐**：调整输出画幅、字幕外观或在当前版式中隐藏特定视觉轨道（`hiddenTracks`，如 `["video2", "subtitle"]`）调用 `update_edit_settings`。
   - **图文叠加与动态图文（类 Remotion）**：调用 `save_edit_graphic` 可新增或编辑文字图文（`card` / `corner` / `title`）、普通图片图文（`imagePath`、`scale`、`opacity`）、子画布图文（`canvas`、`canvasPatch`、`layerUpdates`、`addLayers`）以及**动态图文**（可直接传内置预设 `motionPresetId` 如 `callout-card` / `stat-highlight` / `chapter-banner` / `lower-third` + `motionProps`，或自由编写 `motion` 脚本，保存时返回 15%/50%/85% 抽帧图便于自检）；移除图文调用 `remove_edit_graphic`。
   - **片段转场与动态过场**：调用 `set_edit_transition` 给 V1 两段视频中间的接缝设置内置转场（`flash` / `dip` / `zoom`）或**动态过场**（`type: "motion"`，可直接传内置预设 `motionPresetId` 如 `slash-wipe` / `circle-iris` / `split-curtain` / `glitch-flash` + `motionProps`，或自定义 `motion` 脚本，挂在接缝上全屏覆盖、不占图文轨、可配转场音效）。可用 `get_edit_timeline` 查看 `motionPresets` 列表。
5. **预览与成片。** `render_video` 以 `preview` 或 `export` 合成（可选 `variantId` 指定要导出的版式），默认在有字幕时烧录，字幕折行和圆角背景由应用排版，与界面导出一致。用 `get_edit_timeline` 轮询 `outputs` 的进度，完成后 `path` 是本机文件；`matchesCurrentEdit` 为 false 表示剪辑之后又改过。处理中可用 `cancel_render` 取消。
6. **字幕文件。** 需要单独的 SRT 时调用 `export_subtitles`，返回本机路径，不修改剪辑工程。

时间轴的细节调整（换片段、转场）仍在应用的剪辑页完成。

## 从剪辑到预发布 · 预发布部分

预发布工具负责准备好成片、各平台封面以及标题/简介/话题，最终上传由用户自己完成。目标平台由 agent 按用户意图自行决定，应用按内置规范暴露全部平台（`youtube`、`bilibili`、`wechat`、`xiaohongshu`、`douyin`）。

1. **查看发布包。** `get_publish_package` 返回成片导出状态与绝对路径、全部平台的画幅与字数限制、各平台封面方案与版本路径、最近生图任务状态、已保存的通用多语言文案，以及发布前检查 `warnings`。
2. **准备封面提示词。** `design_platform_cover` 支持两种方式：`mode: "generate"`（默认）由应用内置语言模型按平台规范和预设生成封面提示词、海报文字和平台专属标题/简介；`mode: "set"` 由 agent 直接传入自己编写的 `imagePrompt`（以及可选的 `characterNames`、`referenceAssetVersionIds`、`publishTitle`、`publishDescription`），不调用应用语言模型，并自动把提示词里的 `@素材名` 关联到参考图。
3. **生成并采用封面。** `generate_cover_image` 按平台方案提交异步生图任务，也可直接附带 `imagePrompt` 先保存再出图，或传 `refineInstruction` 基于已有版本微调；之后用 `get_publish_package` 轮询进度，出图后用 `adopt_cover` 选定版本作为该平台封面。
4. **标题与简介。** `write_publish_texts` 支持三种模式：`generate` 由应用语言模型按剧本写通用文案，`translate` 把已保存的简体中文译成其他语言，`set` 直接保存 agent 自己编写的通用文案（`texts`）或平台专属文案（`platforms`）。需要话题时直接写成简介中的 `#话题`，返回结果会按平台字数规范给出 `warnings`。

## 工具箱音乐制作（ComfyUI）

1. **查看音乐工作流与暴露参数。** 调用 `toolbox_capabilities`，读取 `music.workflows` 中已启用的 ComfyUI 音频工作流、各自的能力开关（是否支持纯音乐/歌词/时长/负面词/种子）以及自定义暴露的高级参数（`exposedParams`，含 `id`、`label`、`type`、`defaultValue` 等）。
2. **生成音乐。** 调用 `toolbox_generate_music`，传入乐曲风格 `prompt`、模式 `mode`（`instrumental` 纯音乐或 `vocal` 带歌词歌曲）、可选 `lyrics` / `durationSeconds` / `negativePrompt` / `seed` / `title`，以及按 `exposedParams[].id` 索引的 `extraParams`。
3. **查询与管理历史。** 调用 `toolbox_history`（`kind: "music"`）查看生成进度、参数与音频结果；调用 `toolbox_manage_music_history`（`rename` / `delete`）重命名或删除音乐记录。

## 保存模板会影响谁

通过 MCP 定制内置方案时，先从它复制出自定义方案。新方案以来源当时生效的模板为起点，之后独立编辑。保存模板后，所有使用这份模板的视频下次生成对应环节时都会读到新正文。已有脚本、分镜和成片保留原结果；如果只想调整本集已经写好的内容，直接编辑该成果即可。新方案需在目标视频选用，或设为项目默认供跟随默认方案的视频使用。
