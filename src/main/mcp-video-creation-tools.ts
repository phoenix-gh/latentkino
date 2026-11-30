import type { McpServer } from '@modelcontextprotocol/sdk/server/mcp.js';
import { z } from 'zod';
import {
  adoptSegmentVideoInput,
  boardInput,
  segmentInput,
  segmentPromptInput,
  shotInput,
  videoJobInput,
} from '../features/agent/video-creation-inputs';
import type { AgentVideoCreationService } from '../features/agent/video-creation-service';
import {
  READ_ONLY,
  EDITS_CONTENT,
  callAsJson,
  errorResult,
  textResult,
  type StudioToolDependencies,
} from './mcp-tools';

/** 项目内的视频创作工具共用工作台的段落、任务队列和媒体库。 */
export function registerVideoCreationTools(
  server: McpServer,
  dependencies: StudioToolDependencies,
) {
  server.registerTool(
    'get_video_storyboard',
    {
      title: '读取视频创作分镜',
      description:
        '用 list_videos 的 videoId 打开故事创作或自由创作的分镜。返回可用生成方式与时长限制、按序排列的分镜段、镜头时间线、关联生成段落和任务。编辑分镜用 videoRevision，编辑提示词或提交用 shots[].segments[] 中的 id 和 revision。遇到修订冲突请重新读取并核对改动。',
      inputSchema: boardInput.shape,
      annotations: READ_ONLY,
    },
    (input) => callAsJson(dependencies, 'agent.getVideoStoryboard', input),
  );
  server.registerTool(
    'save_storyboard_shot',
    {
      title: '编辑视频分镜段',
      description:
        '新建、编辑或移动单个分镜段。shotId 省略时新建；只传要改的字段。get_video_storyboard 中每个分镜段的 shots 数组是段内镜头，编辑时用 beats 提交完整时间线，并保留已有镜头 id 以保留其关键帧。参考图可用 get_asset 返回的图片版本 ID。保存后读取 get_video_storyboard 获取生成段落和最新修订号；此操作只编辑分镜。',
      inputSchema: shotInput.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.saveStoryboardShot', input),
  );
  server.registerTool(
    'save_segment_video_prompt',
    {
      title: '保存段落最终视频提示词',
      description:
        '直接保存一个生成段落当前生成方式的最终提示词，并选定提交语言。另一语言的内容保留。此操作跳过模板改写，只保存文字。返回的 revision 可用于下一次编辑，或在用户要求生成时调用 submit_segment_video。',
      inputSchema: segmentPromptInput.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.saveSegmentVideoPrompt', input),
  );
  server.registerTool(
    'submit_segment_video',
    {
      title: '提交段落视频生成',
      description:
        '仅在用户明确要求生成视频时调用。将指定修订的单个段落按已选语言、最终提示词和视频设置确认并加入生成队列，远端服务可能计费。返回 jobId，请用 get_segment_video_job 查询进度及结果。连接中断时先重读分镜核对已有任务。',
      inputSchema: segmentInput.shape,
      annotations: {
        readOnlyHint: false,
        destructiveHint: false,
        idempotentHint: false,
        openWorldHint: true,
      },
    },
    (input) => callAsJson(dependencies, 'agent.submitSegmentVideo', input),
  );
  server.registerTool(
    'get_segment_video_job',
    {
      title: '查看段落生成进度与成片',
      description:
        '使用本集 videoId 和 jobId 查看视频生成进度、失败原因和结果。完成且本地文件可用时返回成片绝对路径和 resultId；默认附第一份结果的首帧预览。可以重复查询同一个任务；确认满意后可调用 adopt_segment_video 采用。',
      inputSchema: {
        ...videoJobInput.shape,
        includePreview: z.boolean().default(true).describe('是否附第一份结果的首帧'),
      },
      annotations: READ_ONLY,
    },
    async ({ videoId, jobId, includePreview }) => {
      const response = await dependencies.callStudio('agent.getSegmentVideoJob', {
        videoId,
        jobId,
      });
      if (!response.ok) return errorResult(response.error.code, response.error.message);
      const job: ReturnType<AgentVideoCreationService['getJob']> = response.value;
      const results = await Promise.all(
        job.results.map(async (result) => {
          const file = await dependencies.callStudio('_files.resolve', { id: result.fileId });
          return { ...result, path: file.ok ? file.value.path : undefined };
        }),
      );
      const reply = textResult(JSON.stringify({ ...job, results }, null, 2));
      if (includePreview && results[0]?.path) {
        const preview = await dependencies.loadPreview(results[0].fileId);
        if (preview) reply.content.push({ type: 'image', ...preview });
      }
      return reply;
    },
  );
  server.registerTool(
    'adopt_segment_video',
    {
      title: '采用段落生成的视频',
      description:
        '将已成功生成的视频结果采用为该段落的正式视频。resultId 取自 get_segment_video_job 返回的 results[].resultId。会校验任务状态和接续来源，采用后自动标记本段已确认并使下游依赖段待复核；全部段落采用后即可调用 get_edit_timeline 进入剪辑。',
      inputSchema: adoptSegmentVideoInput.shape,
      annotations: EDITS_CONTENT,
    },
    (input) => callAsJson(dependencies, 'agent.adoptSegmentVideo', input),
  );
}
