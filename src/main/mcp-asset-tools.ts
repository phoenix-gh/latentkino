/**
 * MCP 工具：项目、视频上下文、共享素材与视频（本集）素材。
 *
 * 名称、说明和参数校验在这里定义，执行转发给后台任务进程的 agent 路由。
 * 写入只改动素材草稿、角色资料、升级共享或导入候选/参考图；不删除素材，也不直接提交生图或采纳。
 */
import { z } from 'zod';
import { DESIGN_ASSET_TYPES, LIBRARY_ASSET_TYPES } from '../shared/asset-content';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import type { CallToolResult } from '@modelcontextprotocol/sdk/types.js';
import {
  EDITS_CONTENT,
  READ_ONLY,
  callAsJson,
  errorResult,
  type StudioToolDependencies,
} from './mcp-tools';

type AssetDetailResult = {
  previewFiles?: { label: string; fileId: string }[];
  [key: string]: unknown;
};

export function registerAssetTools(server: McpServer, dependencies: StudioToolDependencies) {
  server.registerTool(
    'list_projects',
    {
      title: '项目列表',
      description:
        '列出所有项目：id、名称、简介、统一画风 style、默认创作方案、制作方式与默认画幅。查询或编辑共享素材、视频素材前先调用以获取 projectId。',
      annotations: READ_ONLY,
    },
    () => callAsJson(dependencies, 'agent.listProjects'),
  );

  server.registerTool(
    'list_videos',
    {
      title: '项目视频列表',
      description:
        '列出指定项目下的所有视频（集）：id、标题、简介、创作方案、制作方式、画幅和各制作阶段状态。操作本集素材前先调用以获取 videoId。',
      inputSchema: {
        projectId: z.string().uuid().describe('list_projects 返回的项目 id'),
      },
      annotations: READ_ONLY,
    },
    (input) => callAsJson(dependencies, 'agent.listVideos', input),
  );

  server.registerTool(
    'get_video_context',
    {
      title: '读取视频剧本与分镜',
      description:
        '读取单个视频的项目画风、创作方案、各阶段内容（创意、剧本、分镜、素材方案等）与分段列表。用来理解本集剧情、从中提取或补齐本集素材。编辑视频创作工作台的分镜或提交视频时，用 get_video_storyboard 取得当前修订号。',
      inputSchema: {
        videoId: z.string().uuid().describe('list_videos 返回的视频 id'),
      },
      annotations: READ_ONLY,
    },
    (input) => callAsJson(dependencies, 'agent.getVideoContext', input),
  );

  server.registerTool(
    'generate_video_script',
    {
      title: '按创意异步生成故事脚本',
      description:
        '保存输入的创意（brief）到指定视频，并立即在后台异步调用应用配置的文字模型和当前创作方案的脚本模板生成故事脚本，生成完成后自动保存。' +
        '该工具立即返回 taskId（不阻塞等待），之后请用 get_script_generation_status 查询是否完成。仅适用于分镜制作模式的视频。',
      inputSchema: {
        videoId: z.string().uuid().describe('list_videos 返回的视频 id'),
        brief: z.string().min(1).describe('视频创意描述，会先保存到视频再用于生成脚本'),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.generateVideoScript', input),
  );

  server.registerTool(
    'get_script_generation_status',
    {
      title: '查询故事脚本生成状态',
      description:
        '查询 generate_video_script 返回的异步任务状态：running（生成中）、succeeded（已完成并已保存，返回 script 和 stageRevisionId）、failed（失败，返回 error）。',
      inputSchema: {
        taskId: z.string().uuid().describe('generate_video_script 返回的 taskId'),
      },
      annotations: READ_ONLY,
    },
    (input) => callAsJson(dependencies, 'agent.getScriptGenerationStatus', input),
  );

  server.registerTool(
    'save_video_script',
    {
      title: '直接填入视频创意与故事脚本',
      description:
        '直接保存视频的创意（brief）和/或故事脚本（script），不调用应用内文字模型；可只传其中一项，或两项同时传入。保存后界面自动更新。仅适用于分镜制作模式的视频。',
      inputSchema: {
        videoId: z.string().uuid().describe('list_videos 返回的视频 id'),
        brief: z.string().optional().describe('视频创意（不改时不传）'),
        script: z.string().optional().describe('故事脚本正文（不改时不传）'),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.saveVideoScript', input),
  );

  server.registerTool(
    'list_assets',
    {
      title: '素材列表（共享与本集）',
      description:
        '列出素材库中的图片与音频（角色、场景、道具、其他图片、音色、BGM、音效）。不传 videoId 时返回项目共享素材；传 videoId 时同时返回本集素材（含从本集升级的共享素材）和同项目其他可用共享素材。',
      inputSchema: {
        projectId: z.string().uuid().describe('项目 id'),
        videoId: z.string().uuid().optional().describe('可选；传入则查询该视频的本集素材'),
        type: z
          .enum(LIBRARY_ASSET_TYPES)
          .optional()
          .describe('可选；按类型筛选：character / scene / prop / other / voice / bgm / sfx'),
      },
      annotations: READ_ONLY,
    },
    (input) => callAsJson(dependencies, 'agent.listAssets', input),
  );

  server.registerTool(
    'get_asset',
    {
      title: '素材详情与预览图',
      description:
        '读取单个素材的正式内容、最近编辑草稿（draft 与 draft.revision）、角色特点、当前生效构图与版本列表。includePreviews 为 true 时附带已采纳图和最新候选图的预览，方便对比效果、继续优化美术设定或生图提示词。',
      inputSchema: {
        assetId: z.string().uuid().describe('list_assets 返回的素材 id'),
        includePreviews: z
          .boolean()
          .default(true)
          .describe('是否附带已采纳版本和最新候选版本的预览图'),
      },
      annotations: READ_ONLY,
    },
    async ({ assetId, includePreviews }) => {
      const result = await dependencies.callStudio('agent.getAsset', { assetId });
      if (!result.ok) return errorResult(result.error.code, result.error.message);
      const detail = result.value as AssetDetailResult;
      const { previewFiles = [], ...payload } = detail;
      const content: CallToolResult['content'] = [
        { type: 'text', text: JSON.stringify(payload, null, 2) },
      ];
      if (includePreviews) {
        for (const item of previewFiles) {
          const preview = await dependencies.loadPreview(item.fileId);
          if (!preview) continue;
          content.push({ type: 'text', text: `预览：${item.label}` });
          content.push({ type: 'image', data: preview.data, mimeType: preview.mimeType });
        }
      }
      return { content };
    },
  );

  server.registerTool(
    'list_asset_compositions',
    {
      title: '可用素材构图',
      description:
        '列出某素材类型（角色、场景、道具）可用的内置和自定义构图，以及该项目/视频所用创作方案的默认构图。为素材选构图或优化出图提示词前先调用。',
      inputSchema: {
        assetType: z.enum(DESIGN_ASSET_TYPES).describe('素材类型：character、scene 或 prop'),
        projectId: z.string().uuid().optional().describe('可选；用来解析项目默认方案的构图'),
        videoId: z.string().uuid().optional().describe('可选；优先按该视频的创作方案解析默认构图'),
      },
      annotations: READ_ONLY,
    },
    (input) => callAsJson(dependencies, 'agent.listAssetCompositions', input),
  );

  server.registerTool(
    'create_asset',
    {
      title: '新建共享或本集素材',
      description:
        '新建图片或音频素材。不传 videoId 时创建项目共享素材；角色、场景、道具和音色可传 videoId 创建本集素材；other、bgm、sfx 只能作为项目共享素材（不能传 videoId）。创建 BGM/音效/音色后可用 import_asset_audio 导入音频版本。',
      inputSchema: {
        projectId: z.string().uuid().describe('项目 id'),
        videoId: z
          .string()
          .uuid()
          .optional()
          .describe('可选；不传为共享素材，传入为本集素材（other / bgm / sfx 不支持）'),
        type: z
          .enum(LIBRARY_ASSET_TYPES)
          .describe(
            'character 角色、scene 场景、prop 道具、other 其他共享图片、voice 音色、bgm 项目共享 BGM、sfx 项目共享音效',
          ),
        name: z.string().min(1).max(100).describe('素材名称'),
        summary: z
          .string()
          .optional()
          .describe('简短描述（角色对应 brief，场景、道具、音色、BGM、音效对应 description）'),
        design: z
          .string()
          .optional()
          .describe('仅图片素材：美术设定，详细描述外观、服装、材质或空间结构'),
        prompt: z.string().optional().describe('仅图片素材：生图提示词'),
        traits: z
          .string()
          .optional()
          .describe('仅角色可用：参考图表达不了的身份年龄、性格、声音与习惯动作'),
        composition: z
          .string()
          .optional()
          .describe(
            '仅图片素材：构图 id（来自 list_asset_compositions）或 none 表示无构图，不传用方案默认',
          ),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.createAsset', input),
  );

  server.registerTool(
    'save_asset_draft',
    {
      title: '更新素材草稿',
      description:
        '更新图片素材的最近编辑草稿（只覆盖传入字段），不会覆盖已采纳的正式图片和设定；用户在界面确认后自行点生成和采纳。expectedRevision 填 get_asset 返回的 draft.revision。',
      inputSchema: {
        assetId: z.string().uuid().describe('素材 id'),
        expectedRevision: z.number().int().min(0).describe('get_asset 返回的 draft.revision'),
        name: z.string().min(1).max(100).optional().describe('名称'),
        summary: z.string().optional().describe('简短描述'),
        design: z.string().optional().describe('美术设定'),
        prompt: z.string().optional().describe('生图提示词'),
        composition: z
          .string()
          .optional()
          .describe('构图 id；传 none 表示无构图，传空字符串恢复方案默认'),
        referenceImageIds: z
          .array(z.string().uuid())
          .optional()
          .describe('挂在草稿上的项目参考图 id 列表（来自 import_asset_image target=reference）'),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.saveAssetDraft', input),
  );

  server.registerTool(
    'update_character_profile',
    {
      title: '更新角色特点与默认音色',
      description:
        '更新角色素材的角色特点（traits，用于视频生成阶段）和/或默认音色（defaultVoiceAssetId，传空字符串清除）。这两项直接保存，不走草稿。expectedRevision 填 get_asset 返回的 asset.revision。',
      inputSchema: {
        assetId: z.string().uuid().describe('角色素材 id'),
        expectedRevision: z.number().int().min(0).describe('get_asset 返回的 asset.revision'),
        traits: z.string().optional().describe('角色特点：身份年龄、性格、声音、习惯动作等'),
        defaultVoiceAssetId: z
          .union([z.string().uuid(), z.literal('')])
          .optional()
          .describe('音色素材 id；共享角色只能绑定共享音色；传空字符串清除'),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.updateCharacterProfile', input),
  );

  server.registerTool(
    'share_asset',
    {
      title: '升级为项目共享素材',
      description:
        '把本集素材升级为项目共享素材，让同项目其他视频都能选用；原视频中的归属和引用仍保留。expectedRevision 填 get_asset 返回的 asset.revision。',
      inputSchema: {
        assetId: z.string().uuid().describe('本集素材 id'),
        expectedRevision: z.number().int().min(0).describe('get_asset 返回的 asset.revision'),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.shareAsset', input),
  );

  server.registerTool(
    'import_asset_image',
    {
      title: '导入素材图片或参考图',
      description:
        '把本机图片导入项目：target=version 时传 assetId 和 path，导入为该素材的新候选图片（之后可调用 adopt_asset_version 采纳）；target=reference 时传 projectId 和 paths，导入到项目参考图库，返回 id 供 save_asset_draft 的 referenceImageIds 使用。',
      inputSchema: {
        target: z
          .enum(['version', 'reference'])
          .describe('version 为素材候选图，reference 为参考图库'),
        assetId: z.string().uuid().optional().describe('target=version 时必填'),
        path: z.string().min(1).optional().describe('target=version 时必填，本机图片绝对路径'),
        projectId: z.string().uuid().optional().describe('target=reference 时必填'),
        paths: z
          .array(z.string().min(1))
          .min(1)
          .max(9)
          .optional()
          .describe('target=reference 时必填，本机图片绝对路径列表（PNG/JPEG/WebP）'),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => {
      if (input.target === 'version') {
        if (!input.assetId || !input.path)
          return errorResult('INVALID_INPUT', 'target 为 version 时需要提供 assetId 和 path。');
        return callAsJson(dependencies, 'agent.importAssetImage', {
          target: 'version',
          assetId: input.assetId,
          path: input.path,
        });
      }
      if (!input.projectId || !input.paths?.length)
        return errorResult('INVALID_INPUT', 'target 为 reference 时需要提供 projectId 和 paths。');
      return callAsJson(dependencies, 'agent.importAssetImage', {
        target: 'reference',
        projectId: input.projectId,
        paths: input.paths,
      });
    },
  );

  server.registerTool(
    'import_asset_audio',
    {
      title: '导入素材音频版本（音色 / BGM / 音效）',
      description:
        '把本机音频或视频音轨导入音频素材（voice / bgm / sfx）的新版本。省略 startSeconds 与 endSeconds 时整条导入（BGM/音效纯音频保留原始格式与立体声，音色统一转为单声道 wav）；传入起止时间时按区间截取。首个版本自动采纳；后续版本可传 adopt=true 直接采纳或之后调用 adopt_asset_version。',
      inputSchema: {
        assetId: z.string().uuid().describe('音频素材 id（type 为 voice / bgm / sfx）'),
        path: z.string().min(1).describe('本机音频或视频文件的绝对路径'),
        startSeconds: z
          .number()
          .min(0)
          .optional()
          .describe('可选；截取起点（秒），需与 endSeconds 同时传入'),
        endSeconds: z
          .number()
          .positive()
          .optional()
          .describe('可选；截取终点（秒），需大于 startSeconds'),
        adopt: z
          .boolean()
          .optional()
          .describe('可选；导入为后续版本时是否同时设为当前正式采纳版本（首版自动采纳）'),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.importAssetAudio', input),
  );

  server.registerTool(
    'adopt_asset_version',
    {
      title: '采用素材版本',
      description:
        '将素材的一个已保存版本（图片、音色、BGM 或音效）设为当前正式采用版本。versionId 取自 get_asset 返回的 versions 或 import_asset_image / import_asset_audio 返回的 versionId。expectedRevision 可选，传入时校验资产最新 revision，省略时自动使用最新修订号。',
      inputSchema: {
        assetId: z.string().uuid().describe('素材 id'),
        versionId: z.string().uuid().describe('要采用的素材版本 id'),
        expectedRevision: z
          .number()
          .int()
          .min(0)
          .optional()
          .describe('可选；get_asset 返回的 asset.revision'),
      },
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.adoptAssetVersion', input),
  );
}
