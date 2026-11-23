/**
 * 外部 agent（通过 MCP）操作视频创意（brief）和故事脚本（script）的业务规则。
 *
 * - generateVideoScript：先保存输入的 brief，再在后台异步调用文字模型生成故事脚本并在完成后自动保存，
 *   立即返回 taskId，避免一次 MCP 调用阻塞等待模型输出；
 * - getScriptGenerationStatus：查询异步脚本生成任务的状态和结果；
 * - saveVideoScript：直接保存 brief 和/或 script，不调用应用内文字模型。
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { assert, type Entity, type Video } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import type { ProjectService } from '../projects/service';
import type { AuthoringService } from '../authoring/service';

const SCRIPT_TASK_KIND = 'agent_script_task';

export type AgentScriptTaskStatus = 'running' | 'succeeded' | 'failed';

export interface AgentScriptTask extends Entity {
  videoId: string;
  brief: string;
  status: AgentScriptTaskStatus;
  script?: string;
  stageRevisionId?: string;
  error?: string;
  completedAt?: string;
}

const generateScriptSchema = z.object({
  videoId: z.string().uuid(),
  brief: z.string().trim().min(1, '请填写视频创意（brief）。').max(100_000),
});

const statusSchema = z.object({
  taskId: z.string().uuid(),
});

const saveScriptSchema = z.object({
  videoId: z.string().uuid(),
  brief: z.string().max(100_000).optional(),
  script: z.string().max(200_000).optional(),
});

export class AgentScriptService {
  /** 正在运行中的异步任务（按 taskId 索引），用于区分仍在执行与重启中断。 */
  private readonly inFlight = new Map<string, Promise<void>>();
  /** 按 videoId 记录当前运行中的任务，避免同一视频并发生成互相覆盖。 */
  private readonly activeByVideo = new Map<string, string>();

  constructor(
    private db: StudioDb,
    private projects: ProjectService,
    private authoring: AuthoringService,
    private notify: (event: unknown) => void,
  ) {}

  /** 保存 brief 并立即在后台启动故事脚本生成，返回 taskId 供轮询。 */
  generateVideoScript(rawInput: unknown) {
    const input = generateScriptSchema.parse(rawInput);
    const video = this.requireStoryboardVideo(input.videoId);
    const runningTaskId = this.activeByVideo.get(video.id);
    assert(
      !runningTaskId,
      'SCRIPT_GENERATION_RUNNING',
      `该视频已有正在进行的故事脚本生成任务（taskId=${runningTaskId}），请先查询其状态。`,
    );

    const savedVideo = this.projects.saveVideo({ ...video, brief: input.brief });
    this.notify({ type: 'video.updated', entityId: savedVideo.id });

    const taskId = randomUUID();
    const task = this.db.put(
      SCRIPT_TASK_KIND,
      taskId,
      {
        videoId: savedVideo.id,
        brief: input.brief,
        status: 'running' as const,
      },
      0,
      savedVideo.id,
    ).data as AgentScriptTask;

    this.activeByVideo.set(savedVideo.id, taskId);
    const run = this.runGeneration(taskId, savedVideo.id).finally(() => {
      this.inFlight.delete(taskId);
      if (this.activeByVideo.get(savedVideo.id) === taskId) {
        this.activeByVideo.delete(savedVideo.id);
      }
    });
    this.inFlight.set(taskId, run);

    return {
      taskId: task.id,
      videoId: task.videoId,
      status: task.status,
      briefSaved: true,
      createdAt: task.createdAt,
    };
  }

  /** 查询异步脚本生成任务是否完成，以及生成的脚本内容或失败原因。 */
  getScriptGenerationStatus(rawInput: unknown) {
    const { taskId } = statusSchema.parse(rawInput);
    let task = this.db.get<AgentScriptTask>(SCRIPT_TASK_KIND, taskId)?.data;
    assert(task, 'NOT_FOUND', '找不到这个脚本生成任务。');
    // 后台进程重启后原 Promise 已不存在，标记为中断失败，避免调用方无限等待。
    if (task.status === 'running' && !this.inFlight.has(taskId)) {
      task = this.db.put<AgentScriptTask>(
        SCRIPT_TASK_KIND,
        task.id,
        {
          ...task,
          status: 'failed',
          error: '生成任务因应用重启而中断，请重新发起。',
          completedAt: new Date().toISOString(),
        },
        task.revision,
        task.videoId,
      ).data;
    }
    return {
      taskId: task.id,
      videoId: task.videoId,
      status: task.status,
      brief: task.brief,
      script: task.script,
      stageRevisionId: task.stageRevisionId,
      error: task.error,
      createdAt: task.createdAt,
      completedAt: task.completedAt,
    };
  }

  /** 直接保存视频的 brief 和/或故事脚本，不调用应用内文字模型。 */
  saveVideoScript(rawInput: unknown) {
    const input = saveScriptSchema.parse(rawInput);
    assert(
      input.brief !== undefined || input.script !== undefined,
      'INVALID_INPUT',
      '请至少提供 brief 或 script 中的一项。',
    );
    const video = this.requireStoryboardVideo(input.videoId);
    const runningTaskId = this.activeByVideo.get(video.id);
    assert(
      !runningTaskId,
      'SCRIPT_GENERATION_RUNNING',
      `该视频正在生成故事脚本（taskId=${runningTaskId}），请等待完成后再写入。`,
    );

    let currentVideo = video;
    if (input.brief !== undefined) {
      currentVideo = this.projects.saveVideo({ ...currentVideo, brief: input.brief });
    }
    let savedStage: { id: string; content: unknown } | undefined;
    if (input.script !== undefined) {
      savedStage = this.authoring.save({
        videoId: currentVideo.id,
        stage: 'script',
        content: input.script,
      });
      currentVideo = this.db.require<Video>('video', currentVideo.id);
    }
    this.notify({ type: 'video.updated', entityId: currentVideo.id });
    return {
      videoId: currentVideo.id,
      brief: currentVideo.brief,
      script: savedStage ? String(savedStage.content ?? '') : undefined,
      stageRevisionId: savedStage?.id,
      videoRevision: currentVideo.revision,
    };
  }

  private async runGeneration(taskId: string, videoId: string) {
    try {
      // authoring.generate 会使用当前保存的 brief 生成脚本，并在完成后自动保存 script 阶段。
      const saved = await this.authoring.generate({ videoId, stage: 'script' });
      const current = this.db.get<AgentScriptTask>(SCRIPT_TASK_KIND, taskId)?.data;
      if (current) {
        this.db.put<AgentScriptTask>(
          SCRIPT_TASK_KIND,
          current.id,
          {
            ...current,
            status: 'succeeded',
            script: String(saved.content ?? ''),
            stageRevisionId: saved.id,
            completedAt: new Date().toISOString(),
          },
          current.revision,
          videoId,
        );
      }
      this.notify({ type: 'video.updated', entityId: videoId });
    } catch (error) {
      const current = this.db.get<AgentScriptTask>(SCRIPT_TASK_KIND, taskId)?.data;
      if (current) {
        this.db.put<AgentScriptTask>(
          SCRIPT_TASK_KIND,
          current.id,
          {
            ...current,
            status: 'failed',
            error: error instanceof Error ? error.message : String(error),
            completedAt: new Date().toISOString(),
          },
          current.revision,
          videoId,
        );
      }
    }
  }

  private requireStoryboardVideo(videoId: string): Video {
    const video = this.db.require<Video>('video', videoId);
    assert(!video.deletedAt, 'NOT_FOUND', '视频已删除。');
    assert(
      video.productionMode !== 'continuous',
      'CONTINUOUS_OPERATION_REQUIRED',
      '故事脚本工具仅适用于分镜制作模式的视频。',
    );
    return video;
  }
}
