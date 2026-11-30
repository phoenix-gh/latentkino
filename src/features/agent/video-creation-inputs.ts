import { z } from 'zod';
import { SHOT_MODES } from '../storyboard/shot-mode';

/** MCP 和后台路由共用输入约定；分镜使用视频修订号，提示词和提交使用段落修订号。 */
export const boardInput = z.object({ videoId: z.uuid().describe('本集视频 ID') });
export const shotInput = boardInput.extend({
  expectedRevision: z
    .number()
    .int()
    .positive()
    .describe('get_video_storyboard 返回的 videoRevision'),
  shotId: z.uuid().optional().describe('已有分镜段 ID；省略时新建'),
  position: z.number().int().nonnegative().optional().describe('从 0 开始的位置；新段默认追加'),
  title: z.string().trim().min(1).optional(),
  description: z.string().optional().describe('本段故事简述'),
  ambience: z.string().optional(),
  transition: z.string().optional(),
  generationMode: z.enum(SHOT_MODES).nullable().optional().describe('null 恢复自动判断'),
  referenceVersionIds: z
    .array(z.uuid())
    .optional()
    .describe('按提交顺序排列的共享或本集图片素材版本 ID'),
  beats: z
    .array(
      z.object({
        id: z.string().min(1).optional().describe('编辑原镜头时保留它的 ID 与关键帧；新增时省略'),
        start: z.number().nonnegative(),
        end: z.number().positive(),
        text: z.string(),
      }),
    )
    .min(1)
    .optional()
    .describe('提供时替换本段镜头列表，从 0 秒起首尾相接，最后一个 end 决定段长'),
});
export const segmentInput = boardInput.extend({
  segmentId: z.uuid().describe('get_video_storyboard 返回的生成段落 ID'),
  expectedRevision: z.number().int().positive().describe('该段落当前的 revision'),
});
export const segmentPromptInput = segmentInput.extend({
  language: z.enum(['zh', 'en']).describe('本次编辑并选作提交语言的版本'),
  prompt: z.string().trim().min(1).describe('可直接提交给视频模型的最终提示词'),
});
export const videoJobInput = boardInput.extend({ jobId: z.uuid().describe('视频生成任务 ID') });
export const adoptSegmentVideoInput = boardInput.extend({
  segmentId: z.uuid().describe('get_video_storyboard 或 get_segment_video_job 返回的生成段落 ID'),
  resultId: z.uuid().describe('get_segment_video_job 返回的 results[].resultId'),
});
