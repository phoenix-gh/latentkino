import { z } from 'zod';
import { PUBLISH_LANGUAGES } from '../../shared/cover/publish';

/**
 * 预发布工具的输入约定，MCP 和后台路由共用。
 * 这些操作都在后台读取最新修订号后一次完成，所以不要求 agent 传 expectedRevision；
 * 界面上未保存的编辑会按工作台已有的合并规则保留服务端的新值。
 */
const COVER_PLATFORM_VALUES = ['youtube', 'bilibili', 'wechat', 'xiaohongshu', 'douyin'] as const;
const COVER_ASPECT_RATIO_VALUES = ['16:9', '4:3', '3:4', '9:16'] as const;
const languageCodes = PUBLISH_LANGUAGES.map((language) => language.code).join('、');

export const publishPackageInput = z.object({ videoId: z.uuid().describe('本集视频 ID') });

export const coverPlatformInput = publishPackageInput.extend({
  platform: z.enum(COVER_PLATFORM_VALUES).describe('发布平台，可选值见 get_publish_package'),
});

const coverPromptFields = {
  imagePrompt: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('agent 自己编写的封面生图提示词；可直接写 @素材名 引用角色或场景参考图'),
  characterNames: z
    .array(z.string().trim().min(1))
    .optional()
    .describe('封面出镜角色名，用于自动挂载对应角色参考图；省略时沿用当前方案'),
  referenceAssetVersionIds: z
    .array(z.uuid())
    .optional()
    .describe('显式指定的参考素材版本 ID 列表；提供时覆盖当前参考图列表'),
  useSampleReference: z
    .boolean()
    .optional()
    .describe('是否附加项目示例封面作为风格参考；省略时沿用当前方案或项目默认'),
};

export const designCoverInput = coverPlatformInput.extend({
  mode: z
    .enum(['generate', 'set'])
    .default('generate')
    .describe(
      'generate 由应用内置语言模型按平台规范设计封面提示词和标题/简介；set 直接保存 agent 自己传入的生图提示词（及可选标题/简介），不调用语言模型',
    ),
  aspectRatio: z
    .enum(COVER_ASPECT_RATIO_VALUES)
    .optional()
    .describe('平台允许的画幅之一；省略时沿用当前方案或平台默认'),
  presetId: z
    .string()
    .min(1)
    .optional()
    .describe(
      'mode=generate 时选用 get_publish_package 返回的 designPresets[].id；省略时沿用当前或默认预设',
    ),
  instruction: z.string().optional().describe('mode=generate 时给设计模型的额外创意或风格要求'),
  ...coverPromptFields,
  publishTitle: z.string().optional().describe('mode=set 时可选同时保存该平台专属发布标题'),
  publishDescription: z
    .string()
    .optional()
    .describe('mode=set 时可选同时保存该平台专属发布简介（话题写成 #话题）'),
});

export const coverImageInput = coverPlatformInput.extend({
  aspectRatio: z
    .enum(COVER_ASPECT_RATIO_VALUES)
    .optional()
    .describe('平台允许的画幅之一；省略时沿用当前方案'),
  ...coverPromptFields,
  refineInstruction: z
    .string()
    .trim()
    .min(1)
    .optional()
    .describe('提供时基于已有封面图做局部微调重绘，例如“把标题改成金色”'),
  baseVersionId: z.uuid().optional().describe('微调时作为底图的版本 ID；省略时用当前选中的版本'),
});

export const adoptCoverInput = coverPlatformInput.extend({
  versionId: z.uuid().describe('get_publish_package 中该平台 image.versions[].versionId'),
});

const publishTextFields = {
  title: z.string().describe('发布标题'),
  description: z.string().describe('发布简介；需要话题时把 #话题 直接写在简介中'),
};

export const publishTextsInput = publishPackageInput.extend({
  mode: z
    .enum(['generate', 'translate', 'set'])
    .describe(
      'generate 按剧本由模型写各语言文案；translate 把已保存的简体中文译成其他语言；set 直接保存传入的文案',
    ),
  languages: z
    .array(z.string())
    .optional()
    .describe(
      `generate、translate 的目标语言代码（${languageCodes}）；generate 省略时写简体中文，translate 必填且不能含 zh-Hans`,
    ),
  texts: z
    .array(z.object({ language: z.string().describe('语言代码'), ...publishTextFields }))
    .optional()
    .describe('mode 为 set 时按语言保存的通用标题与简介'),
  platforms: z
    .array(z.object({ platform: z.enum(COVER_PLATFORM_VALUES), ...publishTextFields }))
    .optional()
    .describe('mode 为 set 时按平台保存的专属标题与简介，需符合该平台字数规范'),
});
