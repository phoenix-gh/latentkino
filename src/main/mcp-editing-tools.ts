/**
 * MCP 工具：剪辑（后期）。读取时间轴、导入素材铺配乐、生成字幕、生成预览或成片、导出字幕。
 * 执行全部转发给后台任务进程，业务规则在 features/agent/editing-service.ts。
 * 带 fileId 的结果在这里解析成本机绝对路径，方便外部 agent 直接交给用户或后续发布环节。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  cancelRenderInput,
  editVideoInput,
  generateSubtitlesInput,
  importEditMediaInput,
  manageEditAudioInput,
  manageEditVariantsInput,
  removeEditGraphicInput,
  renderVideoInput,
  saveEditGraphicInput,
  setEditTransitionInput,
  updateEditSettingsInput,
} from '../features/agent/editing-inputs';
import {
  EDITS_CONTENT,
  READ_ONLY,
  callAsJson,
  errorResult,
  textResult,
  type StudioToolDependencies,
} from './mcp-tools';

type OutputWithFile = { fileId?: string };

/** 给一份输出补上本机路径；文件不可读时不附路径。 */
async function withFilePath<T extends OutputWithFile>(
  dependencies: StudioToolDependencies,
  output: T,
): Promise<T & { path?: string }> {
  if (!output.fileId) return output;
  const file = await dependencies.callStudio('_files.resolve', { id: output.fileId });
  return file.ok ? { ...output, path: file.value.path } : output;
}

/** 调用后台方法，并把返回值里的输出（单个 output 或 outputs 列表）补上本机路径。 */
async function callWithOutputPaths(
  dependencies: StudioToolDependencies,
  method: string,
  input: unknown,
) {
  const response = await dependencies.callStudio(method, input);
  if (!response.ok) return errorResult(response.error.code, response.error.message);
  const value = { ...response.value };
  if (value.output) value.output = await withFilePath(dependencies, value.output);
  if (Array.isArray(value.outputs))
    value.outputs = await Promise.all(
      value.outputs.map((output: OutputWithFile) => withFilePath(dependencies, output)),
    );
  if (typeof value.fileId === 'string')
    Object.assign(value, await withFilePath(dependencies, value));
  return textResult(JSON.stringify(value, null, 2));
}

export function registerEditingTools(server: McpServer, dependencies: StudioToolDependencies) {
  server.registerTool(
    'get_edit_timeline',
    {
      title: '读取剪辑时间轴与进度',
      description:
        '剪辑的入口和进度查询。先返回 readiness：全部段落采用结果并通过检查才能剪辑，未就绪时列出各段原因，此时若还没有剪辑工程则不会创建。就绪后返回时间轴摘要：视频原规格（spec）、输出画布规格（canvas，含实际输出像素宽高）、多版式列表（variants / activeVariantId）与当前隐藏轨道（hiddenTracks）、各轨片段（秒）、成片时长、项目共享 BGM/音效列表（sharedAudioAssets）、本集已导入/已关联音频素材列表（audioSources，含是否可重命名与可删除）、字幕条数与样式（subtitles.style / resolvedStyle / translationStyle）、后台字幕任务进度（subtitles.job）、最近的预览/成片输出（状态、进度、是否对应当前剪辑、完成后的本机 path）。注意：首次读取会按已采用的 A-roll 自动铺好 V1 并创建剪辑工程。generate_subtitles、render_video 启动后用本工具轮询进度。\nEntry point and progress poll for editing; first call initializes the timeline from adopted A-roll results.',
      inputSchema: editVideoInput.shape,
      annotations: READ_ONLY,
    },
    (input) => callWithOutputPaths(dependencies, 'agent.getEditTimeline', input),
  );
  server.registerTool(
    'import_edit_media',
    {
      title: '导入剪辑素材 / 引用共享 BGM 与音效',
      description:
        '把本机视频或音频（path，可选自定义显示名称 title）导入本集剪辑素材库，或直接引用项目共享 BGM/音效素材（sharedAssetId，可选 versionId，不复制磁盘文件），返回 sourceId。音频传 placeAsMusic=true 时铺到配乐轨（从 startSeconds 默认 0 开始、裁到成片时长，替换原有配乐）；传 placeAsSfx=true 时在 startSeconds（默认 0）处追加到音效轨（保留已有音效），音量用 volume（默认 1）。铺音轨要求剪辑已就绪。\nImport local media or reference a project-shared BGM/SFX asset into the edit library, optionally placing on the music or sfx track.',
      inputSchema: importEditMediaInput.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.importEditMedia', input),
  );
  server.registerTool(
    'manage_edit_audio',
    {
      title: '重命名或删除剪辑音频素材与音轨片段',
      description:
        '管理本集剪辑中的音频素材和配乐/音效轨片段：action=rename_source 重命名本地导入的音频素材（传 title，空字符串恢复原始文件名）；action=remove_source 彻底删除未在时间轴使用的本地导入音频并清理孤立文件；action=rename_clip 修改配乐/音效轨片段显示名（传 name，空字符串回退素材名）；action=remove_clip 从时间轴移除指定配乐或音效片段。先用 get_edit_timeline 查看 audioSources 与 tracks。\nRename or delete imported edit audio sources and rename or remove music/sfx timeline clips.',
      inputSchema: manageEditAudioInput.shape,
      annotations: { ...EDITS_CONTENT, destructiveHint: true },
    },
    (input) => callAsJson(dependencies, 'agent.manageEditAudio', input),
  );
  server.registerTool(
    'generate_subtitles',
    {
      title: '自动生成字幕',
      description:
        '在后台识别 V1 片段的原声生成字幕（可选 secondLanguage 生成双语），立即返回任务状态。完成后整体替换剪辑工程的字幕轨并保存；识别失败的片段会列在 failures。用 get_edit_timeline 的 subtitles.job 查看进度和结果，同一集同时只能有一个字幕任务。之后再用 render_video 生成带字幕的成片。\nStarts background speech recognition; poll get_edit_timeline for progress.',
      inputSchema: generateSubtitlesInput.shape,
      annotations: { ...EDITS_CONTENT, openWorldHint: true },
    },
    (input) => callAsJson(dependencies, 'agent.generateSubtitles', input),
  );
  server.registerTool(
    'render_video',
    {
      title: '生成预览或成片',
      description:
        '按当前剪辑工程的最新版本合成预览（preview）或正式成片（export），立即返回输出记录。支持可选 variantId 指定要导出的版式（如 16:9 或 9:16），省略时导出当前激活版式；该版式的隐藏轨道不会参与渲染。字幕默认在有字幕时烧录，排版与界面导出一致。相同剪辑和选项已有完成或处理中的输出时直接返回它；同时只能处理一个。用 get_edit_timeline 轮询 outputs 的进度，完成后 path 为本机文件。时间轴上没放素材的占位块会被跳过（见 skippedNoteClips）。\nRenders preview or final export; poll get_edit_timeline for progress and the file path.',
      inputSchema: renderVideoInput.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callWithOutputPaths(dependencies, 'agent.renderVideo', input),
  );
  server.registerTool(
    'cancel_render',
    {
      title: '取消预览或成片处理',
      description:
        '取消正在处理的预览或成片，输出会变为 cancelled；已结束的输出原样返回。\nCancel a running render.',
      inputSchema: cancelRenderInput.shape,
      annotations: { ...EDITS_CONTENT, idempotentHint: true },
    },
    (input) => callAsJson(dependencies, 'agent.cancelRender', input),
  );
  server.registerTool(
    'export_subtitles',
    {
      title: '导出字幕文件',
      description:
        '按成片时间轴导出 SRT 字幕文件（跳过占位块），返回 fileId 和本机 path，不修改剪辑工程。没有字幕时请先 generate_subtitles。\nExport subtitles as an SRT file.',
      inputSchema: editVideoInput.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callWithOutputPaths(dependencies, 'agent.exportSubtitles', input),
  );
  server.registerTool(
    'update_edit_settings',
    {
      title: '修改剪辑规格、字幕样式与轨道显隐',
      description:
        '修改剪辑工程的输出画布规格（canvas：画幅比例 ratio、缩放 scale、对齐位置 x/y）、字幕默认样式（subtitleStyle：原声字幕，translationSubtitleStyle：双语译文轨；支持颜色 color、背景色 background、背景不透明度 backgroundOpacity、圆角 backgroundRadius、最大宽度 maxWidth、位置 positionX/positionY）以及当前版式的隐藏轨道（hiddenTracks：如 ["video2", "subtitle"]；传 null 恢复全部显示）。采用局部合并：只覆盖传入字段，字段或整项传 null 可重置为默认。先用 get_edit_timeline 读取当前 spec、canvas、variants 与字幕样式。\nUpdate output canvas spec, default subtitle/translation styles, and hidden visual tracks for the active variant.',
      inputSchema: updateEditSettingsInput.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.updateEditSettings', input),
  );
  server.registerTool(
    'manage_edit_variants',
    {
      title: '管理多版式剪辑（如 16:9 / 9:16）',
      description:
        '在共享同一条时间轴的前提下新增（add）、切换（switch）或删除（remove）成片版式（如同时制作 16:9 横屏与 9:16 竖屏）。每个版式独立保存自己的画布设置（canvas）、字幕默认样式（subtitleStyle / translationStyle）、图文位置与隐藏轨道（hiddenTracks）。切换版式后可用 update_edit_settings 单独调整该版式，或直接用 render_video 传入 variantId 导出指定版式。\nAdd, switch, or remove multi-aspect-ratio editing variants sharing the same timeline.',
      inputSchema: manageEditVariantsInput.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.manageEditVariants', input),
  );
  server.registerTool(
    'save_edit_graphic',
    {
      title: '新增或修改剪辑图文（文字卡 / 角标 / 标题 / 图片 / 子画布 / 动态图文）',
      description:
        '在剪辑时间轴上新增或更新任意类型的图文叠加，支持全部属性编辑：\n1) 文字图文（template=card / corner / title）：支持文字行 lines（含每行出现延迟 atSeconds）、字体 font、文字卡底色 color（yellow/white/purple/custom）、自定义底色 background、自定义文字色 textColor、背景不透明度 backgroundOpacity。\n2) 普通图片图文（template=image）：支持本机图片 imagePath、宽度比例 scale、不透明度 opacity。\n3) 子画布图文（canvas）：支持完整子画布 canvas，或用 canvasPatch / layerUpdates / addLayers 局部编辑。\n4) 类 Remotion 动态图文（motion 或 motionPresetId）：可直接传内置预设 motionPresetId（callout-card 弹入要点卡 / stat-highlight 高亮数据卡 / chapter-banner 章节标题条 / lower-third 人物名牌条）并搭配 motionProps 填参数，也可自由编写 HTML/CSS + 确定性 JS 函数 window.renderFrame(state)（内置 window.motion.interpolate / spring / clamp / easeOutCubic 等）；渲染后自动返回 15%/50%/85% 抽帧图供自检。\n5) 通用属性：copyFrom / sharedGraphicId / graphicId / track（1–3）/ startSeconds / endSeconds / position / center（null 恢复预设）。先用 get_edit_timeline 查看 graphics、sharedGraphics 与 motionPresets。\nAdd or update any timeline graphic overlay (text, image, multi-layer canvas, or Remotion-style animated motion graphic / preset).',
      inputSchema: saveEditGraphicInput.shape,
      annotations: EDITS_CONTENT,
    },
    async (input) => {
      const prepared = await dependencies.callStudio('agent.prepareEditGraphic', input);
      if (!prepared.ok) return errorResult(prepared.error.code, prepared.error.message);
      if (!prepared.value?.needsRender) {
        return callAsJson(dependencies, 'agent.saveEditGraphic', input);
      }
      if (prepared.value.renderKind === 'motion') {
        if (!dependencies.renderGraphicMotion) {
          return errorResult('UNSUPPORTED', '当前环境不支持渲染动态图文。');
        }
        let rendered;
        try {
          rendered = await dependencies.renderGraphicMotion({
            motion: prepared.value.motion,
            durationSeconds: prepared.value.durationSeconds,
          });
        } catch (error) {
          return errorResult(
            'MOTION_RENDER_FAILED',
            error instanceof Error ? error.message : '动态图文渲染失败。',
          );
        }
        try {
          const response = await dependencies.callStudio('agent.saveEditGraphic', {
            ...input,
            motionVideoPath: rendered.videoPath,
            posterDataUrl: rendered.posterDataUrl,
          });
          if (!response.ok) return errorResult(response.error.code, response.error.message);
          const content: CallToolResult['content'] = [
            { type: 'text', text: JSON.stringify(response.value, null, 2) },
          ];
          if (input.includePreviewFrames !== false) {
            const pngPrefix = 'data:image/png;base64,';
            for (const frame of rendered.previewFrames) {
              if (!frame.dataUrl.startsWith(pngPrefix)) continue;
              content.push({
                type: 'image',
                data: frame.dataUrl.slice(pngPrefix.length),
                mimeType: 'image/png',
              });
            }
          }
          return { content };
        } finally {
          await rendered.cleanup();
        }
      }
      if (!dependencies.renderGraphicCanvas) {
        return errorResult('UNSUPPORTED', '当前环境不支持渲染图文子画布。');
      }
      let dataUrl: string;
      try {
        dataUrl = await dependencies.renderGraphicCanvas(prepared.value.canvas);
      } catch (error) {
        return errorResult(
          'GRAPHIC_RENDER_FAILED',
          error instanceof Error ? error.message : '图文子画布渲染失败。',
        );
      }
      return callAsJson(dependencies, 'agent.saveEditGraphic', { ...input, dataUrl });
    },
  );
  server.registerTool(
    'remove_edit_graphic',
    {
      title: '移除剪辑图文',
      description:
        '从剪辑时间轴上移除指定 graphicId 的图文叠加。\nRemove a graphic overlay from the edit timeline.',
      inputSchema: removeEditGraphicInput.shape,
      annotations: { ...EDITS_CONTENT, destructiveHint: true },
    },
    (input) => callAsJson(dependencies, 'agent.removeEditGraphic', input),
  );
  server.registerTool(
    'set_edit_transition',
    {
      title: '设置或移除片段转场（内置 / 类 Remotion 动态过场）',
      description:
        '给 V1 主视频轨上指定 clipId 片段的结尾接缝设置、修改或移除转场（作用在两段视频中间接缝上，不占图文轨、不改变成片总时长）：\n- 内置转场：flash（闪白）/ dip（黑场）/ zoom（推近）/ dissolve（叠化）/ slide（滑动）/ wipe（擦除）；\n- 动态过场：type="motion"，可直接传内置预设 motionPresetId（slash-wipe 斜切光带 / circle-iris 圆形光圈 / split-curtain 双门合拢 / glitch-flash 故障扫描）并搭配 motionProps 调色/方向，也可自定义 motion（HTML/CSS + window.renderFrame(state)），保存时自动渲染透明 WebM 并返回 15%/50%/85% 抽帧图；\n- type 传 null 移除转场；支持配置时长（0.1–3.0 秒）与转场音效（whoosh 嗖 / ding 叮）及音量。\nSet, update, or remove a transition (built-in or Remotion-style animated motion transition / preset) on a V1 video clip seam.',
      inputSchema: setEditTransitionInput.shape,
      annotations: EDITS_CONTENT,
    },
    async (input) => {
      const prepared = await dependencies.callStudio('agent.prepareEditTransition', input);
      if (!prepared.ok) return errorResult(prepared.error.code, prepared.error.message);
      if (!prepared.value?.needsRender) {
        return callAsJson(dependencies, 'agent.setEditTransition', input);
      }
      if (!dependencies.renderGraphicMotion) {
        return errorResult('UNSUPPORTED', '当前环境不支持渲染动态过场。');
      }
      let rendered;
      try {
        rendered = await dependencies.renderGraphicMotion({
          motion: prepared.value.motion,
          durationSeconds: prepared.value.durationSeconds,
        });
      } catch (error) {
        return errorResult(
          'MOTION_RENDER_FAILED',
          error instanceof Error ? error.message : '动态过场渲染失败。',
        );
      }
      try {
        const response = await dependencies.callStudio('agent.setEditTransition', {
          ...input,
          motionVideoPath: rendered.videoPath,
          posterDataUrl: rendered.posterDataUrl,
        });
        if (!response.ok) return errorResult(response.error.code, response.error.message);
        const content: CallToolResult['content'] = [
          { type: 'text', text: JSON.stringify(response.value, null, 2) },
        ];
        if (input.includePreviewFrames !== false) {
          const pngPrefix = 'data:image/png;base64,';
          for (const frame of rendered.previewFrames) {
            if (!frame.dataUrl.startsWith(pngPrefix)) continue;
            content.push({
              type: 'image',
              data: frame.dataUrl.slice(pngPrefix.length),
              mimeType: 'image/png',
            });
          }
        }
        return { content };
      } finally {
        await rendered.cleanup();
      }
    },
  );
}
