/** 独立工具的分镜图：复用分镜提示词模板、视觉输入和图片任务，不创建项目或素材版本。 */
import { randomUUID } from 'node:crypto';
import { mkdir, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { z } from 'zod';
import { assert, type MediaFile } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import type { MediaStore } from '../../storage/media-store';
import type { SettingsService } from '../settings/service';
import type { LlmClient } from '../authoring/llm-client';
import { attachVisionInputs } from '../authoring/vision-inputs';
import { resolvePrompt } from '../prompts/prompt-resolver';
import { operationVariableKeys } from '../prompts/operations';
import { panelsFromBeats } from '../storyboard/panels';
import { replaceMentions } from '../assets/reference-description';
import { probeMedia, runMediaTool, resolveToolPath } from '../media/process';
import { h3ToolInputSchema, toolBoardTargetSchema } from './schema';
import { boardSignature, storyboardReferenceMedia, storyboardTarget } from './storyboard-state';
import type { H3ToolService } from './service';
import type { H3ToolInput, ToolBoardTarget } from './types';

export class ToolStoryboardService {
  constructor(
    private db: StudioDb,
    private media: MediaStore,
    private settings: SettingsService,
    private llm: LlmClient,
    private tool: H3ToolService,
  ) {}

  private context(rawInput: { input: H3ToolInput; target: ToolBoardTarget }) {
    const input = h3ToolInputSchema.parse(rawInput.input);
    const target = toolBoardTargetSchema.parse(rawInput.target);
    assert(input.storyboard, 'MISSING_STORYBOARD', '请先打开分镜图。');
    const references = storyboardReferenceMedia(input);
    for (const reference of references) {
      const file = this.db.require<MediaFile>('file', reference.fileId);
      assert(file.mime.startsWith('image/'), 'INVALID_MEDIA', '分镜图参考必须是图片。');
      this.media.resolve(reference.fileId);
    }
    const text = (value: string) =>
      replaceMentions(value, (label, id) => {
        const index = references.findIndex((reference) => reference.fileId === id);
        return index >= 0 ? `${label}（图${index + 1}）` : `@${label}`;
      });
    const shot =
      target.kind === 'keyframe'
        ? input.shots?.find((item) => item.id === target.shotId)
        : input.shots?.at(-1);
    if (target.kind !== 'grid') assert(shot, 'MISSING_SHOT', '请先添加并选择镜头。');
    const grid =
      target.kind === 'grid'
        ? panelsFromBeats(
            (input.shots ?? []).map((item) => ({ ...item, text: text(item.text) })),
            input.seconds,
          )
        : undefined;
    if (grid) assert(grid.ok, 'INVALID_GRID', grid.ok ? '' : grid.reason);
    return { input, target, references, text, shot, grid };
  }

  async writePrompt(rawInput: { input: H3ToolInput; target: ToolBoardTarget }) {
    const context = this.context(rawInput);
    const { input, target, references, text, shot, grid } = context;
    const operation = target.kind === 'grid' ? 'storyboardGrid' : 'storyboardImage';
    const values = Object.fromEntries(operationVariableKeys(operation).map((key) => [key, '']));
    Object.assign(values, {
      aspect_ratio: input.aspectRatio,
      context_json: JSON.stringify({
        description: text(input.prompt),
        seconds: input.seconds,
        shots: input.shots?.map((item) => ({ ...item, text: text(item.text) })),
        target,
        selectedShot: shot ? { ...shot, text: text(shot.text) } : undefined,
        purpose:
          target.kind === 'last_frame'
            ? '只画最后一个镜头结束时的全画幅画面，作为视频尾帧，不画宫格。'
            : target.kind === 'keyframe'
              ? '只画所选镜头的一张全画幅关键帧，不画宫格、格线或编号。'
              : '按给定格数、顺序画黑白素描宫格故事板。',
        references: references.map((item, index) => ({ name: item.name, label: `图${index + 1}` })),
        grid,
        videoAspectRatio: input.aspectRatio,
      }),
      storyboard_grid: JSON.stringify(grid),
      grid_rows: grid?.ok ? grid.rows : 0,
      grid_cols: grid?.ok ? grid.cols : 0,
      panel_count: grid?.ok ? grid.panels.length : 1,
      shot_description: text(shot?.text ?? input.prompt),
      reference_assets: JSON.stringify(
        references.map((item, index) => ({ name: item.name, label: `图${index + 1}` })),
      ),
    });
    const request = resolvePrompt(this.db, { operation, values });
    const messages = await attachVisionInputs(
      request.messages,
      references.map((item) => item.fileId),
      this.db,
      this.media,
    );
    const { provider, model } = this.settings.resolveModel();
    const raw = await this.llm.generate(provider, model, messages, {
      stage: target.kind === 'grid' ? 'H3 工具 · 宫格提示词' : 'H3 工具 · 关键帧提示词',
      template: request.template,
    });
    let decoded: unknown;
    try {
      decoded = JSON.parse(
        raw
          .trim()
          .replace(/^```(?:json)?\s*/, '')
          .replace(/\s*```$/, ''),
      );
    } catch {
      assert(false, 'INVALID_PROMPT', '模型未返回有效图片提示词，原内容已保留。');
    }
    const parsed = z
      .object({ zh: z.string().trim().min(1), en: z.string().trim().min(1) })
      .safeParse(decoded);
    assert(parsed.success, 'INVALID_PROMPT', '模型返回的中英文图片提示词不完整，原内容已保留。');
    return { prompt: parsed.data, signature: boardSignature(input, target) };
  }

  generateImage(rawInput: { input: H3ToolInput; target: ToolBoardTarget }) {
    const { input, target, references } = this.context(rawInput);
    const draft = storyboardTarget(input, target);
    const language = draft.language ?? 'zh';
    const prompt = draft.prompt[language].trim();
    assert(prompt, 'EMPTY_PROMPT', '请先编写或填写图片提示词。');
    assert(
      !draft.promptSignatures?.[language] ||
        draft.promptSignatures[language] === boardSignature(input, target),
      'STALE_BOARD_PROMPT',
      '内容已变化，请重新编写或修改分镜图提示词后生成。',
    );
    const [widthRatio, heightRatio] = input.aspectRatio.split(':').map(Number);
    assert(widthRatio > 0 && heightRatio > 0, 'INVALID_SPEC', '请选择有效画面比例。');
    return this.tool.queueToolImage({
      prompt,
      media: references,
      toolInput: input,
      board: {
        sessionId: input.storyboard!.sessionId,
        target,
        signature: boardSignature(input, target),
      },
      spec: {
        aspectRatio: input.aspectRatio,
        width: Math.round((768 * Math.max(1, widthRatio / heightRatio)) / 16) * 16,
        height: Math.round((768 * Math.max(1, heightRatio / widthRatio)) / 16) * 16,
      },
    });
  }

  async captureFrame(rawInput: { fileId: string; seconds: number }) {
    const input = z
      .object({ fileId: z.string().uuid(), seconds: z.number().finite().nonnegative() })
      .parse(rawInput);
    const file = this.db.require<MediaFile>('file', input.fileId);
    assert(file.mime.startsWith('video/'), 'INVALID_MEDIA', '请选择视频画面。');
    const source = this.media.resolve(file.id);
    const info = await probeMedia(source);
    assert(input.seconds < info.durationSeconds, 'INVALID_TIME', '截帧时间超出视频时长。');
    await mkdir(this.media.root, { recursive: true });
    const path = join(this.media.root, randomUUID() + '.png');
    try {
      await runMediaTool(resolveToolPath('ffmpeg'), [
        '-y',
        '-ss',
        String(input.seconds),
        '-i',
        source,
        '-frames:v',
        '1',
        path,
      ]);
      const result = await this.media.register(path);
      return {
        fileId: result.id,
        name: `视频截帧 ${input.seconds.toFixed(2)} 秒`,
        kind: 'image' as const,
      };
    } catch (error) {
      await unlink(path).catch(() => {});
      throw error;
    }
  }
}
