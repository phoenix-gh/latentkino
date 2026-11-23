/**
 * 外部 agent 推送工具箱草稿的业务规则。
 *
 * 校验参数与素材后保存一份待取草稿，并通知界面；工具箱页面打开时取出并填入输入框。
 * 生成仍由用户在界面上确认，这里不提交任何任务。
 * 视频提示词中 agent 使用 <Picture 1> 等标签引用素材，保存前转换为编辑器的素材引用格式。
 */
import { randomUUID } from 'node:crypto';
import { z } from 'zod';
import { assert, StudioError, type MediaFile } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import { DEFAULT_H3_INPUT, type H3ToolInput, type ToolMedia } from '../h3-tool/types';
import { IMAGE_TOOL_RATIOS, IMAGE_TOOL_RESOLUTIONS } from '../h3-tool/image-options';
import {
  H3_TOOL_ASPECT_RATIOS,
  H3_TOOL_RESOLUTIONS,
  H3_TOOL_SECONDS,
  validateH3Input,
} from '../h3-tool/rules';
import { H3_TOOL_MAX_SHOTS } from '../h3-tool/schema';
import { toolDescription } from '../h3-tool/references';
import {
  AGENT_DRAFT_EVENT,
  type AgentImageDraft,
  type AgentToolboxDraft,
  type AgentToolboxKind,
  type AgentVideoDraft,
} from './types';

const DRAFT_KIND = 'agent_draft';

const mediaSchema = z.object({
  fileId: z.string().uuid(),
  name: z.string().trim().min(1).max(255),
  kind: z.enum(['image', 'video', 'audio']),
});

const imageDraftSchema = z.object({
  prompt: z.string().trim().min(1, '请填写图片提示词。').max(100_000),
  aspectRatio: z.enum(IMAGE_TOOL_RATIOS).optional(),
  resolution: z.enum(IMAGE_TOOL_RESOLUTIONS).optional(),
  references: z.array(mediaSchema).max(30).optional(),
});

const videoDraftSchema = z.object({
  mode: z.enum(['T2VA', 'I2VA', 'L2VA', 'FL2VA', 'Reference']),
  prompt: z.string().trim().min(1, '请填写视频提示词。').max(100_000),
  aspectRatio: z.enum(H3_TOOL_ASPECT_RATIOS).optional(),
  resolution: z.enum(H3_TOOL_RESOLUTIONS).optional(),
  seconds: z.number().min(H3_TOOL_SECONDS.min).max(H3_TOOL_SECONDS.max).optional(),
  autoRewrite: z.boolean().optional(),
  references: z.array(mediaSchema).max(30).optional(),
  firstFrame: mediaSchema.optional(),
  lastFrame: mediaSchema.optional(),
  shots: z
    .array(
      z.object({
        start: z.number().nonnegative(),
        end: z.number().positive(),
        text: z.string().trim().min(1).max(10_000),
      }),
    )
    .max(H3_TOOL_MAX_SHOTS)
    .optional(),
});

const applyInputSchema = z.discriminatedUnion('kind', [
  z.object({ kind: z.literal('image'), draft: imageDraftSchema }),
  z.object({ kind: z.literal('video'), draft: videoDraftSchema }),
]);

const takeInputSchema = z.object({ kind: z.enum(['image', 'video']) });

export class AgentDraftService {
  constructor(
    private db: StudioDb,
    private notify: (event: unknown) => void,
  ) {}

  /** 校验并保存草稿；同一页面只保留最新一份，旧的未取草稿被替换。 */
  apply(rawInput: unknown): { kind: AgentToolboxKind; fields: string[] } {
    const input = applyInputSchema.parse(rawInput);
    const draft =
      input.kind === 'image'
        ? this.imageDraft(input.draft)
        : this.videoDraft(input.draft as z.infer<typeof videoDraftSchema>);
    const record = {
      kind: input.kind,
      draft,
      createdAt: new Date().toISOString(),
    } as AgentToolboxDraft;
    this.db.put(DRAFT_KIND, input.kind, record);
    this.notify({ type: AGENT_DRAFT_EVENT, payload: { kind: input.kind } });
    return { kind: input.kind, fields: Object.keys(draft) };
  }

  /** 界面取出草稿后删除，保证同一份草稿只填入一次。 */
  take(rawInput: { kind: AgentToolboxKind }): AgentToolboxDraft | null {
    const { kind } = takeInputSchema.parse(rawInput);
    const stored = this.db.get<AgentToolboxDraft>(DRAFT_KIND, kind);
    if (!stored) return null;
    this.db.remove(DRAFT_KIND, kind);
    return stored.data;
  }

  private imageDraft(draft: z.infer<typeof imageDraftSchema>): AgentImageDraft {
    if (draft.references) this.assertMedia(draft.references, 'image');
    return draft;
  }

  private videoDraft(draft: z.infer<typeof videoDraftSchema>): AgentVideoDraft {
    const references = draft.references ?? [];
    this.assertMedia(references);
    if (draft.firstFrame) this.assertMedia([draft.firstFrame], 'image');
    if (draft.lastFrame) this.assertMedia([draft.lastFrame], 'image');
    const shots = draft.shots?.map((shot) => ({ id: randomUUID(), ...shot }));
    // 有镜头时总时长以最后一个镜头的结束时间为准，与界面的镜头编辑规则一致。
    const seconds = shots?.length ? shots[shots.length - 1].end : draft.seconds;
    const input: H3ToolInput = {
      ...DEFAULT_H3_INPUT,
      mode: draft.mode,
      prompt: draft.prompt,
      aspectRatio: draft.aspectRatio ?? DEFAULT_H3_INPUT.aspectRatio,
      resolution: draft.resolution ?? DEFAULT_H3_INPUT.resolution,
      seconds: seconds ?? DEFAULT_H3_INPUT.seconds,
      references,
      firstFrame: draft.firstFrame,
      lastFrame: draft.lastFrame,
      shots,
    };
    this.validateVideo(input);
    // 标签按本次草稿的素材顺序换成稳定引用；引用了未提供的素材会直接报错。
    const converted: AgentVideoDraft = {
      mode: draft.mode,
      prompt: toolDescription(draft.prompt, input),
      shots: shots?.map((shot) => ({ ...shot, text: toolDescription(shot.text, input) })),
      aspectRatio: draft.aspectRatio,
      resolution: draft.resolution,
      seconds,
      autoRewrite: draft.autoRewrite,
      references: draft.references,
      firstFrame: draft.firstFrame,
      lastFrame: draft.lastFrame,
    };
    return Object.fromEntries(
      Object.entries(converted).filter(([, value]) => value !== undefined),
    ) as AgentVideoDraft;
  }

  /** 沿用生成前的校验规则；缺少首尾帧等素材时允许推送，由用户在界面上补齐。 */
  private validateVideo(input: H3ToolInput) {
    try {
      validateH3Input(input);
    } catch (error) {
      if (error instanceof StudioError && error.code === 'MISSING_INPUT') return;
      throw error;
    }
  }

  private assertMedia(media: ToolMedia[], expectedKind?: ToolMedia['kind']) {
    for (const item of media) {
      const file = this.db.get<MediaFile>('file', item.fileId)?.data;
      assert(file, 'MISSING_REFERENCE', `素材“${item.name}”不存在，请先用导入工具导入。`);
      assert(
        file.mime.startsWith(`${item.kind}/`) && (!expectedKind || item.kind === expectedKind),
        'INVALID_MEDIA',
        `素材“${item.name}”的类型与用途不一致。`,
      );
    }
  }
}
