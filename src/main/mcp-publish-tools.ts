/**
 * MCP 工具：预发布。为本集准备发布包（成片、各平台封面、标题/简介/话题），由用户自己上传到平台。
 *
 * 目标平台由 agent 按 get_publish_package 返回的平台规范自行决定；这里只转发到后台
 * AgentPublishService，并在读取发布包时把文件 id 解析成本机绝对路径、附上已采用封面的预览。
 */
import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  adoptCoverInput,
  coverImageInput,
  designCoverInput,
  publishPackageInput,
  publishTextsInput,
} from '../features/agent/publish-inputs';
import type { AgentPublishPackage } from '../features/agent/publish-service';
import {
  READ_ONLY,
  EDITS_CONTENT,
  callAsJson,
  errorResult,
  textResult,
  type StudioToolDependencies,
} from './mcp-tools';

/** 设计与生图会调用远端模型，可能计费。 */
const CALLS_REMOTE_MODEL = {
  readOnlyHint: false,
  destructiveHint: false,
  idempotentHint: false,
  openWorldHint: true,
};

export function registerPublishTools(server: McpServer, dependencies: StudioToolDependencies) {
  server.registerTool(
    'get_publish_package',
    {
      title: '读取发布包',
      description:
        '用 list_videos 的 videoId 读取本集发布准备情况：成片导出状态与绝对路径；全部可选平台（youtube、bilibili、wechat 视频号、xiaohongshu 小红书、douyin 抖音）的画幅、标题/简介字数限制、是否需要 #话题 与平台规范；各平台封面方案摘要、封面版本（含绝对路径）、最近一次生图任务状态、已采用封面；通用多语言文案；可用封面设计预设；发布前检查 warnings。' +
        '请先按平台规范和用户目标自行决定要发布的平台，再依次调用 design_platform_cover、generate_cover_image、adopt_cover、write_publish_texts。生图是异步任务，用本工具重复查询 image.latestJob 和 versions。上传由用户自己完成。',
      inputSchema: {
        ...publishPackageInput.shape,
        includePreviews: z.boolean().default(true).describe('是否附已采用封面的缩略图'),
      },
      annotations: READ_ONLY,
    },
    async ({ videoId, includePreviews }) => {
      const response = await dependencies.callStudio('agent.getPublishPackage', { videoId });
      if (!response.ok) return errorResult(response.error.code, response.error.message);
      const publishPackage: AgentPublishPackage = response.value;
      const resolvePath = async (fileId: string | undefined) => {
        if (!fileId) return undefined;
        const file = await dependencies.callStudio('_files.resolve', { id: fileId });
        return file.ok ? (file.value.path as string) : undefined;
      };
      const finalVideo = publishPackage.finalVideo;
      const finalVideoPath =
        'fileId' in finalVideo ? await resolvePath(finalVideo.fileId) : undefined;
      const platforms = await Promise.all(
        publishPackage.platforms.map(async (platform) => ({
          ...platform,
          image: {
            ...platform.image,
            adoptedPath: await resolvePath(platform.image.adoptedFileId),
            versions: await Promise.all(
              platform.image.versions.map(async (version) => ({
                ...version,
                path: await resolvePath(version.fileId),
              })),
            ),
          },
        })),
      );
      const reply = textResult(
        JSON.stringify(
          { ...publishPackage, finalVideo: { ...finalVideo, path: finalVideoPath }, platforms },
          null,
          2,
        ),
      );
      if (!includePreviews) return reply;
      for (const platform of platforms) {
        if (!platform.image.adoptedFileId) continue;
        const preview = await dependencies.loadPreview(platform.image.adoptedFileId);
        if (!preview) continue;
        reply.content.push({ type: 'text', text: `已采用封面预览：${platform.platform}` });
        reply.content.push({ type: 'image', ...preview });
      }
      return reply;
    },
  );
  server.registerTool(
    'design_platform_cover',
    {
      title: '设计或写入平台封面方案',
      description:
        '为一个目标平台准备封面生图提示词与专属文案。mode=generate（默认）调用应用内置语言模型，按平台规范和所选预设生成完整封面生图提示词、海报文字和合规的发布标题/简介并保存；mode=set 直接保存 agent 自己编写的 imagePrompt（及可选 characterNames、referenceAssetVersionIds、publishTitle、publishDescription），不调用语言模型，并自动把提示词里的 @素材名 关联到参考图。返回方案摘要和文案检查 warnings；之后用 generate_cover_image 出图。',
      inputSchema: designCoverInput.shape,
      annotations: CALLS_REMOTE_MODEL,
    },
    (input) => callAsJson(dependencies, 'agent.designPlatformCover', input),
  );
  server.registerTool(
    'generate_cover_image',
    {
      title: '生成平台封面图片',
      description:
        '提交平台封面生图任务（远端服务可能计费）。默认使用该平台已保存的封面生图提示词；也可以直接传入 imagePrompt（及可选参考图字段），会先保存到该平台方案再立即出图；传 refineInstruction 时基于已有版本局部微调重绘。返回 jobId，任务异步执行：用 get_publish_package 查看该平台 image.latestJob 的状态，完成后新版本出现在 image.versions。',
      inputSchema: coverImageInput.shape,
      annotations: CALLS_REMOTE_MODEL,
    },
    (input) => callAsJson(dependencies, 'agent.generateCoverImage', input),
  );
  server.registerTool(
    'adopt_cover',
    {
      title: '采用平台封面',
      description:
        '把该平台的一个封面版本设为当前封面并采用为发布封面，同时作为本集主封面。versionId 取自 get_publish_package 中该平台的 image.versions。',
      inputSchema: adoptCoverInput.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.adoptCover', input),
  );
  server.registerTool(
    'write_publish_texts',
    {
      title: '编写发布文案',
      description:
        '编写并保存发布标题和简介。mode=generate 由模型按剧本写通用文案（默认简体中文）；mode=translate 把已保存的简体中文翻译为 languages；mode=set 直接保存你写好的 texts（按语言的通用文案）和 platforms（按平台的专属文案，平台专属文案优先于通用文案用于发布）。话题写成简介里的 #话题。只替换本次写入的语言或平台，返回按平台字数规范的检查 warnings，超限时请改写后再次 set。generate、translate 会调用远端语言模型。',
      inputSchema: publishTextsInput.shape,
      annotations: { ...EDITS_CONTENT, openWorldHint: true },
    },
    (input) => callAsJson(dependencies, 'agent.writePublishTexts', input),
  );
}
