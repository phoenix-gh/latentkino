/**
 * 生成时的模型适配选择。用户每次手动选择；这里只负责记住“视频 × 环节”上次的选择，
 * 没有记录时给出默认预选。
 */
import type { StudioDb } from '../../storage/database';
import type { Video } from '../../shared/domain';
import {
  BUILTIN_ADAPTER_IDS,
  MIGRATED_H3_ADAPTER_ID,
  type PromptAdapter,
  type PromptRunChoice,
  type PromptRunPreference,
} from '../../shared/prompt-adapter';
import { PromptAdapterService } from './adapter-service';

function preferenceId(videoId: string) {
  return `video-prompt-run:${videoId}`;
}

export class PromptRunService {
  private adapters: PromptAdapterService;

  constructor(private db: StudioDb) {
    this.adapters = new PromptAdapterService(db);
  }

  /** 返回本次预选：上次的选择仍可用时沿用，否则使用默认预选。 */
  choice(input: { videoId: string; operation: string }): Required<PromptRunChoice> {
    const video = this.db.require<Video>('video', input.videoId);
    const remembered = this.db.get<PromptRunPreference>(
      'prompt_run_preference',
      preferenceId(video.id),
    )?.data.operations[input.operation];
    const rememberedAdapter =
      remembered?.adapterVersionId && this.usableAdapter(remembered.adapterVersionId)
        ? remembered.adapterVersionId
        : undefined;
    return { adapterVersionId: rememberedAdapter ?? this.inferAdapterVersionId() };
  }

  remember(input: { videoId: string; operation: string; adapterVersionId: string }) {
    this.adapters.get({ versionId: input.adapterVersionId });
    const id = preferenceId(input.videoId);
    const existing = this.db.get<PromptRunPreference>('prompt_run_preference', id);
    const operations = {
      ...existing?.data.operations,
      [input.operation]: { adapterVersionId: input.adapterVersionId },
    };
    this.db.put(
      'prompt_run_preference',
      id,
      { videoId: input.videoId, operations },
      existing?.revision ?? 0,
      input.videoId,
    );
  }

  private usableAdapter(versionId: string): boolean {
    const version = this.db.get<{ adapterId: string }>('prompt_adapter_version', versionId);
    const adapter = version
      ? this.db.get<PromptAdapter>('prompt_adapter', version.data.adapterId)
      : undefined;
    return !!adapter && !adapter.data.archived;
  }

  /** 没有上次选择时：优先迁移得到的“我的 H3”，其次内置 H3，最后内置通用视频。 */
  private inferAdapterVersionId(): string {
    for (const adapterId of [MIGRATED_H3_ADAPTER_ID, BUILTIN_ADAPTER_IDS.h3]) {
      const versionId = this.adapters.latestVersionId(adapterId);
      if (versionId && this.usableAdapter(versionId)) return versionId;
    }
    return this.adapters.latestVersionId(BUILTIN_ADAPTER_IDS.genericVideo)!;
  }
}
