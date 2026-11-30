import { z } from 'zod';

/** MCP 和后台路由共用的剪辑输入约定；剪辑工程的修订号由服务读取最新值，调用方不必传。 */
export const editVideoInput = z.object({ videoId: z.uuid().describe('本集视频 ID') });
export const importEditMediaInput = editVideoInput.extend({
  path: z.string().trim().min(1).describe('本机媒体文件的绝对路径'),
  kind: z.enum(['video', 'audio']).describe('video 为视频素材，audio 为音频（配乐、音效）'),
  placeAsMusic: z
    .boolean()
    .optional()
    .describe('仅音频：导入后铺到配乐轨，从 0 秒开始、裁到成片时长；会替换配乐轨上已有的片段'),
  volume: z.number().min(0).max(2).optional().describe('铺为配乐时的音量，1 为原音量，默认 1'),
});
export const generateSubtitlesInput = editVideoInput.extend({
  secondLanguage: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('需要双语字幕时填第二行的语言代码（如 en），需配置文本模型；省略则只生成原声字幕'),
});
export const renderVideoInput = editVideoInput.extend({
  purpose: z.enum(['preview', 'export']).describe('preview 为预览，export 为正式成片'),
  includeSubtitles: z
    .boolean()
    .optional()
    .describe('是否烧录字幕；默认有字幕时烧录，没有字幕时不烧录'),
});
export const cancelRenderInput = editVideoInput.extend({
  outputId: z.uuid().describe('render_video 或 get_edit_timeline 返回的输出 ID'),
});
