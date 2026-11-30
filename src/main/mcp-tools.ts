/**
 * MCP 工具：工具箱（生图、生视频）与提示词段。
 *
 * 名称、说明和参数校验在这里定义，执行全部转发给后台任务进程，业务规则在 features/agent 的 service 中。
 * 说明文字会直接展示给外部 agent，要写清用途、返回内容和下一步该用哪个工具。
 * 写入类工具只修改草稿和提示词段，不提交生成任务；生成始终由用户在界面上确认。
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import type { Result } from '../shared/domain';
import type { GraphicCanvas } from '../features/editing/graphic-canvas';

export type StudioToolDependencies = {
  /** 调用后台任务进程的路由，返回统一的 Result。 */
  callStudio(method: string, input?: unknown): Promise<Result<any>>;
  /** 读取生成结果的预览图；文件不可读或格式不支持时返回 undefined。 */
  loadPreview(fileId: string): Promise<{ data: string; mimeType: string } | undefined>;
  /** 将图文子画布渲染成透明 PNG dataUrl（由 Electron 主进程离屏画布提供）。 */
  renderGraphicCanvas?(canvas: GraphicCanvas): Promise<string>;
};

/** 一次历史查询最多附带的预览图数量，避免单次回复过大。 */
const MAX_HISTORY_PREVIEWS = 6;

export const READ_ONLY = { readOnlyHint: true, destructiveHint: false, openWorldHint: false };
/** 只新增或覆盖草稿、模板等可再次修改的内容，不删除数据。 */
export const EDITS_CONTENT = { readOnlyHint: false, destructiveHint: false, openWorldHint: false };

const VIDEO_MODES = ['T2VA', 'I2VA', 'L2VA', 'FL2VA', 'Reference'] as const;

/** 素材参数：使用 toolbox_import_reference 返回的对象原样传入。 */
const mediaSchema = z.object({
  fileId: z.string().describe('导入后得到的文件编号'),
  name: z.string().describe('素材名称'),
  kind: z.enum(['image', 'video', 'audio']),
});

type HistoryPage = {
  total: number;
  items: { jobId: string; results: { resultId: string; fileId: string }[] }[];
};

export function registerToolboxTools(server: McpServer, dependencies: StudioToolDependencies) {
  server.registerTool(
    'toolbox_capabilities',
    {
      title: '工具箱可用参数',
      description:
        '查询工具箱生图、生视频当前可用的参数：图片比例和分辨率；视频各模式（T2VA 文生视频、I2VA 首帧、L2VA 尾帧、FL2VA 首尾帧、Reference 参考）是否已配置、可选时长和分辨率、画面比例、参考素材数量上限和镜头数上限。优化提示词前先调用，确保给出的参数界面可以提交。',
      annotations: READ_ONLY,
    },
    () => callAsJson(dependencies, 'agent.toolboxCapabilities'),
  );

  server.registerTool(
    'toolbox_prompt_guide',
    {
      title: '提示词写法规则',
      description:
        '获取某个目标的提示词写法规则。target 为 image 时返回生图提示词建议；为视频模式时返回该模式的要求、H3 输出结构、参考素材标签写法、逐镜头时间线规则，以及应用当前生效的 H3 改写模板。优化提示词时按这份规则写。',
      inputSchema: {
        target: z.enum(['image', ...VIDEO_MODES]).describe('image 表示生图；其余为视频生成模式'),
      },
      annotations: READ_ONLY,
    },
    (input) => callAsJson(dependencies, 'agent.toolboxPromptGuide', input),
  );

  server.registerTool(
    'toolbox_history',
    {
      title: '工具箱生成历史',
      description:
        '查看工具箱最近的生图或生视频记录：原始提示词、实际提交的提示词、参数、状态和失败原因。includePreviews 为 true 时附带结果预览图（视频为首帧缩略图），可用来对比效果、继续改进提示词。',
      inputSchema: {
        kind: z.enum(['image', 'video']).describe('image 为生图历史，video 为生视频历史'),
        limit: z.number().int().min(1).max(20).default(5).describe('返回条数，默认 5'),
        offset: z.number().int().min(0).default(0).describe('跳过的条数，用于翻页'),
        includePreviews: z
          .boolean()
          .default(true)
          .describe(`是否附带结果预览图，最多 ${MAX_HISTORY_PREVIEWS} 张`),
      },
      annotations: READ_ONLY,
    },
    async ({ kind, limit, offset, includePreviews }) => {
      const result = await dependencies.callStudio('agent.toolboxHistory', {
        kind,
        limit,
        offset,
      });
      if (!result.ok) return errorResult(result.error.code, result.error.message);
      const page = result.value as HistoryPage;
      const content: CallToolResult['content'] = [
        { type: 'text', text: JSON.stringify(page, null, 2) },
      ];
      if (includePreviews) content.push(...(await historyPreviews(dependencies, page)));
      return { content };
    },
  );

  server.registerTool(
    'toolbox_import_reference',
    {
      title: '导入参考素材',
      description:
        '把本机的图片、视频或音频文件导入为工具箱素材，返回 [{ fileId, name, kind }]。把返回的对象原样传给 toolbox_apply_draft 的 references、firstFrame 或 lastFrame。一次最多 9 个文件，路径须为本机绝对路径。',
      inputSchema: {
        paths: z.array(z.string().min(1)).min(1).max(9).describe('本机文件的绝对路径'),
        kind: z.enum(['image', 'video', 'audio']).describe('素材类型，所有文件须为同一类型'),
        tool: z.enum(['image', 'video']).describe('用于生图（image）还是生视频（video）'),
      },
      annotations: EDITS_CONTENT,
    },
    ({ paths, kind, tool }) =>
      callAsJson(dependencies, 'h3Tool.importMedia', {
        paths,
        kind,
        toolKind: tool === 'image' ? 'h3-image' : 'h3-video',
      }),
  );

  server.registerTool(
    'toolbox_apply_draft',
    {
      title: '填入工具箱草稿',
      description:
        '把优化好的提示词和参数填入工具箱的生图或生视频页面，用户确认后自己点生成；不会提交生成任务。只覆盖传入的字段。' +
        '视频提示词和镜头文字中用 <Picture 1>、<Video 1>、<Audio 1> 引用素材：I2VA、L2VA、FL2VA 只使用首尾帧（按首帧、尾帧顺序编号），Reference 按 references 中各类型的顺序编号，T2VA 不使用素材；引用的素材必须在本次一并传入。' +
        '传入 shots 时总时长取最后一个镜头的结束时间；生视频草稿不传 shots 时会清除页面上原有的镜头。参数取值先用 toolbox_capabilities 确认。',
      inputSchema: {
        kind: z.enum(['image', 'video']).describe('image 填入生图页，video 填入生视频页'),
        prompt: z.string().min(1).describe('提示词'),
        aspectRatio: z.string().optional().describe('画面比例，如 16:9、9:16'),
        resolution: z
          .string()
          .optional()
          .describe('分辨率：生图为 1K、2K、4K；生视频为 480p、720p'),
        references: z.array(mediaSchema).optional().describe('参考素材（生图参考图或视频参考）'),
        mode: z.enum(VIDEO_MODES).optional().describe('视频模式，kind 为 video 时必填'),
        seconds: z.number().optional().describe('视频时长（秒），没有 shots 时使用'),
        autoRewrite: z.boolean().optional().describe('视频是否开启“自动整理”'),
        firstFrame: mediaSchema.optional().describe('视频首帧图片（I2VA、FL2VA）'),
        lastFrame: mediaSchema.optional().describe('视频尾帧图片（L2VA、FL2VA）'),
        shots: z
          .array(z.object({ start: z.number(), end: z.number(), text: z.string() }))
          .optional()
          .describe('逐镜头描述，从 0 秒开始首尾相接'),
      },
      annotations: EDITS_CONTENT,
    },
    async (input) => {
      if (input.kind === 'video' && !input.mode)
        return errorResult('MODE_REQUIRED', '填入生视频草稿时需要指定 mode。');
      const draft =
        input.kind === 'image'
          ? {
              prompt: input.prompt,
              aspectRatio: input.aspectRatio,
              resolution: input.resolution,
              references: input.references,
            }
          : {
              mode: input.mode,
              prompt: input.prompt,
              aspectRatio: input.aspectRatio,
              resolution: input.resolution,
              seconds: input.seconds,
              autoRewrite: input.autoRewrite,
              references: input.references,
              firstFrame: input.firstFrame,
              lastFrame: input.lastFrame,
              shots: input.shots,
            };
      const result = await dependencies.callStudio('agent.applyToolboxDraft', {
        kind: input.kind,
        draft,
      });
      if (!result.ok) return errorResult(result.error.code, result.error.message);
      const page = input.kind === 'image' ? '工具箱 → 图片生成' : '工具箱 → 视频生成';
      const fields = (result.value.fields as string[]).join('、');
      return textResult(
        `已推送到「${page}」，填入字段：${fields}。页面已打开时会立即填入，否则在用户下次打开该页时填入。请提醒用户在界面上检查后点击生成。`,
      );
    },
  );

  server.registerTool(
    'list_prompt_fragments',
    {
      title: '提示词段列表',
      description:
        '列出工具箱的提示词段（可复用的提示词片段，如画风、镜头语言），可按名称、标签和内容搜索。返回 id、名称、正文、标签、说明、是否内置和 revision。',
      inputSchema: {
        search: z.string().optional().describe('搜索词，留空返回全部'),
      },
      annotations: READ_ONLY,
    },
    ({ search }) => callAsJson(dependencies, 'promptFragments.list', { search }),
  );

  server.registerTool(
    'save_prompt_fragment',
    {
      title: '保存提示词段',
      description:
        '新建或修改提示词段。新建时不传 id；修改时传 id 和 list_prompt_fragments 返回的 revision 作为 expectedRevision。内置提示词段只读。',
      inputSchema: {
        id: z.string().optional().describe('修改已有提示词段时的 id'),
        name: z.string().min(1).max(100).describe('名称'),
        content: z.string().min(1).describe('正文'),
        tags: z.array(z.string()).optional().describe('标签，如 短剧、画风'),
        description: z.string().optional().describe('用途说明'),
        expectedRevision: z.number().int().optional().describe('修改时必填，当前 revision'),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'promptFragments.save', input),
  );
}

/** 按历史顺序为结果附上预览图；每张图前加一行文字，说明它属于哪条记录。 */
async function historyPreviews(dependencies: StudioToolDependencies, page: HistoryPage) {
  const content: CallToolResult['content'] = [];
  const results = page.items.flatMap((item) =>
    item.results.map((result) => ({ jobId: item.jobId, ...result })),
  );
  for (const result of results.slice(0, MAX_HISTORY_PREVIEWS)) {
    const preview = await dependencies.loadPreview(result.fileId);
    if (!preview) continue;
    content.push({
      type: 'text',
      text: `预览：jobId=${result.jobId} resultId=${result.resultId}`,
    });
    content.push({ type: 'image', data: preview.data, mimeType: preview.mimeType });
  }
  return content;
}

export async function callAsJson(
  dependencies: StudioToolDependencies,
  method: string,
  input?: unknown,
): Promise<CallToolResult> {
  const result = await dependencies.callStudio(method, input);
  if (!result.ok) return errorResult(result.error.code, result.error.message);
  return textResult(JSON.stringify(result.value, null, 2));
}

export function textResult(text: string): CallToolResult {
  return { content: [{ type: 'text', text }] };
}

export function errorResult(code: string, message: string): CallToolResult {
  return { isError: true, content: [{ type: 'text', text: `${code}：${message}` }] };
}
