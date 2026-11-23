/**
 * MCP Prompts：预置的常用流程，用户在 agent 中选择后得到一段带步骤的任务说明。
 * 只描述该用哪些工具、按什么顺序；具体规则仍由工具从应用读取，避免两处写法不一致。
 */
import { z } from 'zod';
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';

function userMessage(text: string) {
  return { messages: [{ role: 'user' as const, content: { type: 'text' as const, text } }] };
}

export function registerStudioPrompts(server: McpServer) {
  server.registerPrompt(
    'optimize_image_prompt',
    {
      title: '优化生图提示词',
      description: '把一个画面想法整理成工具箱可用的生图提示词，并填入图片生成页。',
      argsSchema: {
        idea: z.string().describe('想要的画面，可以很简略'),
        aspectRatio: z.string().optional().describe('画面比例，如 9:16'),
      },
    },
    ({ idea, aspectRatio }) =>
      userMessage(
        [
          `请帮我把这个画面想法优化成 MK Video Studio 工具箱的生图提示词：${idea}`,
          aspectRatio ? `画面比例：${aspectRatio}。` : '',
          '步骤：',
          '1. 调用 toolbox_capabilities 确认可用的比例和分辨率；调用 toolbox_prompt_guide（target=image）读取写法规则。',
          '2. 调用 toolbox_history（kind=image）看看最近的生成结果，参考哪些写法效果好、哪些有问题。',
          '3. 写出优化后的提示词，简要说明改了什么、为什么。',
          '4. 调用 toolbox_apply_draft（kind=image）填入图片生成页，提醒我检查后自己点生成。',
        ]
          .filter(Boolean)
          .join('\n'),
      ),
  );

  server.registerPrompt(
    'optimize_video_prompt',
    {
      title: '优化生视频提示词',
      description: '把一个镜头想法整理成 H3 生视频提示词和逐镜头分镜，并填入视频生成页。',
      argsSchema: {
        idea: z.string().describe('想要的镜头或剧情'),
        mode: z
          .enum(['T2VA', 'I2VA', 'L2VA', 'FL2VA', 'Reference'])
          .optional()
          .describe('生成模式，不确定时由 agent 建议'),
      },
    },
    ({ idea, mode }) =>
      userMessage(
        [
          `请帮我把这个镜头想法优化成 MK Video Studio 工具箱的生视频提示词：${idea}`,
          mode ? `生成模式：${mode}。` : '生成模式请根据想法和可用配置建议。',
          '步骤：',
          '1. 调用 toolbox_capabilities，确认所选模式已配置，以及可用的时长、分辨率和比例。',
          '2. 调用 toolbox_prompt_guide（target=模式）读取该模式的要求、H3 结构和镜头时间线规则。',
          '3. 需要首帧、尾帧或参考素材时，问我要本机文件路径，用 toolbox_import_reference（tool=video）导入。',
          '4. 写出主提示词和逐镜头 shots（从 0 秒开始首尾相接），用 <Picture N> 等标签引用素材，并说明设计思路。',
          '5. 调用 toolbox_apply_draft（kind=video）填入视频生成页，提醒我检查后自己点生成。',
        ].join('\n'),
      ),
  );

  server.registerPrompt(
    'create_creative_scheme',
    {
      title: '新建创作方案',
      description: '为某类题材（如短剧）新建一套创作方案，并逐个改写各环节的模板。',
      argsSchema: {
        theme: z.string().describe('方案面向的题材和风格，如“竖屏都市情感短剧”'),
        sourceSchemeId: z.string().optional().describe('复制来源方案 id，默认先比较再选择'),
      },
    },
    ({ theme, sourceSchemeId }) =>
      userMessage(
        [
          `请为“${theme}”在 MK Video Studio 中新建一套创作方案。`,
          '步骤：',
          '1. 调用 list_schemes 查看已有方案；对最接近的一两个方案调用 get_scheme 和 get_template，学习它们的结构和写法。',
          sourceSchemeId
            ? `2. 以 ${sourceSchemeId} 为来源调用 create_scheme。`
            : '2. 选择最合适的来源方案（不确定时用通用方案）调用 create_scheme。',
          '3. 调用 update_scheme_info，写清方案定位：题材、时长、节奏、画面风格。',
          '4. 按 剧本 → 分镜 → 素材方案 → 分镜图 → 素材设计 的顺序，逐个用 get_template 读取当前内容和可用占位符，改写成适合该题材的版本，先用 preview_template 检查，再用 save_template 保存。',
          '5. 只使用 get_template 列出的占位符；需要固定返回结构的环节保留 {{output_requirements}}。',
          '6. 完成后汇总每个环节改了什么，并告诉我在项目设置中选用这个方案。',
        ].join('\n'),
      ),
  );

  server.registerPrompt(
    'design_project_assets',
    {
      title: '设计项目共享或本集素材',
      description: '读取项目画风、剧本和已有素材，批量设计或补齐角色、场景和道具设定与出图提示词。',
      argsSchema: {
        goal: z.string().describe('想设计哪些素材，或要针对哪一集补齐素材'),
      },
    },
    ({ goal }) =>
      userMessage(
        [
          `请帮我在 MK Video Studio 中完成这项素材设计：${goal}`,
          '步骤：',
          '1. 调用 list_projects 找到目标项目（记下统一画风 style）；若针对具体某一集，再调用 list_videos 和 get_video_context 读取本集剧本与分镜。',
          '2. 调用 list_assets 查看已有共享素材和本集素材，避免重复创建；调用 list_asset_compositions 查看角色/场景/道具可用的构图。',
          '3. 先列出准备新建或修改的素材清单（说明哪些放项目共享、哪些放本集），再调用 create_asset 或 save_asset_draft 写入美术设定、构图和生图提示词；角色补充 traits。',
          '4. 完成后汇总改动，提醒我在应用素材库里检查并点击生成图片。',
        ].join('\n'),
      ),
  );

  server.registerPrompt(
    'optimize_asset_prompt',
    {
      title: '优化素材美术设定与生图提示词',
      description: '查看素材当前设定和已生成的预览图，指出问题并把优化后的版本写入素材草稿。',
      argsSchema: {
        assetName: z.string().describe('要优化的素材名称或 id'),
        feedback: z.string().optional().describe('你觉得当前出图哪里不满意'),
      },
    },
    ({ assetName, feedback }) =>
      userMessage(
        [
          `请帮我优化 MK Video Studio 中素材「${assetName}」的美术设定和生图提示词。`,
          feedback ? `我的反馈：${feedback}` : '',
          '步骤：',
          '1. 先定位素材（list_projects → list_assets），再调用 get_asset（includePreviews=true）查看当前草稿、正式设定和预览图。',
          '2. 调用 list_asset_compositions 确认当前构图是否合适。',
          '3. 结合预览图指出问题与改动要点，再调用 save_asset_draft 写入优化后的美术设定和生图提示词（使用 draft.revision 作为 expectedRevision）。',
          '4. 提醒我在界面上查看草稿并重新生成图片。',
        ]
          .filter(Boolean)
          .join('\n'),
      ),
  );
}
