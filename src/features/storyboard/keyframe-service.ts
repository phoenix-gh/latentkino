/**
 * 镜头关键帧：每个镜头可挂一张 frame 素材，采用的版本随视频提交，作为该镜头的锚点（ADR-0006）。
 *
 * 关键帧的素材、采用版本和签名只能经这里的操作改变；分镜段保存只能改提示词草稿和首帧标记。
 * 版本来源有三种：图片模型生成、从本集已有图片（截取画面、素材）选择、从已采用视频截帧。
 * 生成的版本采用时要求生成时的镜头内容与当前一致；选择和截帧得到的版本没有任务，直接采用。
 */
import { assert, type AssetVersion, type Job, type Video } from '../../shared/domain';
import type { StudioDb } from '../../storage/database';
import type { AssetService } from '../assets/service';
import type { StoryboardService } from './service';
import { keyframeSignature } from './signatures';
import { shotTextForModel, withoutOffCamera } from './shot-text';
import { promptShot } from '../prompts/context';
import type { BoardShot, ShotBeat, ShotKeyframe, StoryboardState, VideoAsset } from './types';

type KeyframeInput = { videoId: string; shotId: string; beatId: string; expectedRevision: number };

type FrameExtractor = {
  extract(input: {
    videoId: string;
    resultId: string;
    index: number;
  }): Promise<{ version: AssetVersion }>;
};

const EMPTY_PROMPT = { zh: '', en: '' };

/**
 * 关键帧图片提示词看到的镜头：本段简述、该镜头文字（去掉镜头外的句子），
 * 之前全部镜头的文字和下一个镜头的文字，只用于理解站位与衔接。
 * 同一段里只有开场镜头交代站位，后面的镜头只写发生的事，
 * 所以之前的镜头要整段带上（保留“镜头外”的交代），关键帧才知道角色此刻在哪里。
 */
export function keyframePromptShot(
  shot: Pick<BoardShot, 'description' | 'shots'>,
  beatIndex: number,
  text: (value: string) => string,
): { summary: string; beat: string; earlier?: string[]; next?: string } {
  const earlier = shot.shots.slice(0, beatIndex).map((beat) => text(beat.text));
  const next = shot.shots[beatIndex + 1];
  return {
    summary: text(shot.description),
    beat: withoutOffCamera(text(shot.shots[beatIndex].text)),
    ...(earlier.length ? { earlier } : {}),
    ...(next ? { next: text(next.text) } : {}),
  };
}

export class KeyframeService {
  constructor(
    private db: StudioDb,
    private storyboard: StoryboardService,
    private assets: AssetService,
    private frames: FrameExtractor,
  ) {}

  private locate(input: Omit<KeyframeInput, 'expectedRevision'> & { expectedRevision?: number }) {
    const { video, shot } = this.storyboard.requireShot(
      input.videoId,
      input.shotId,
      input.expectedRevision,
    );
    const beatIndex = shot.shots.findIndex((beat) => beat.id === input.beatId);
    assert(beatIndex >= 0, 'NOT_FOUND', '镜头不存在或已删除。');
    return { video, shot, beatIndex, beat: shot.shots[beatIndex] };
  }

  private requireKeyframe(beat: ShotBeat): ShotKeyframe {
    assert(beat.keyframe, 'KEYFRAME_REQUIRED', '请先为这个镜头添加关键帧。');
    return beat.keyframe;
  }

  /** 改写一个镜头的关键帧并提交分镜段；patch 为 undefined 时移除关键帧。 */
  private writeKeyframe(
    video: Video,
    shot: BoardShot,
    beatId: string,
    keyframe: ShotKeyframe | undefined,
  ): StoryboardState {
    const shots = shot.shots.map((beat) => {
      if (beat.id !== beatId) return beat;
      const { keyframe: _old, ...rest } = beat;
      return keyframe ? { ...rest, keyframe } : rest;
    });
    this.db.put('board_shot', shot.id, { ...shot, shots }, shot.revision);
    this.storyboard.commit(video);
    return this.storyboard.get({ videoId: video.id });
  }

  addKeyframe(input: KeyframeInput): StoryboardState {
    return this.db.transaction(() => {
      const { video, shot, beat, beatIndex } = this.locate(input);
      if (beat.keyframe) return this.storyboard.get({ videoId: video.id });
      const asset = this.assets.create({
        projectId: video.projectId,
        videoId: video.id,
        type: 'frame',
        name: `${shot.title} · Shot ${beatIndex + 1}`,
        description: shot.description,
      });
      return this.writeKeyframe(video, shot, beat.id, {
        assetId: asset.id,
        prompt: { ...EMPTY_PROMPT },
        isFirstFrame: false,
      });
    });
  }

  /** 移除关键帧只解除挂接，素材和版本保留，可以从素材中再选回来。 */
  removeKeyframe(input: KeyframeInput): StoryboardState {
    return this.db.transaction(() => {
      const { video, shot, beat } = this.locate(input);
      return this.writeKeyframe(video, shot, beat.id, undefined);
    });
  }

  setFirstFrame(input: KeyframeInput & { enabled: boolean }): StoryboardState {
    return this.db.transaction(() => {
      const { video, shot, beat, beatIndex } = this.locate(input);
      assert(beatIndex === 0 || !input.enabled, 'FIRST_FRAME_ONLY', '只有第一个镜头可以设为首帧。');
      const keyframe = this.requireKeyframe(beat);
      return this.writeKeyframe(video, shot, beat.id, { ...keyframe, isFirstFrame: input.enabled });
    });
  }

  /** 关键帧图片提示词的上下文，供“编写提示词”和模板预览使用。 */
  promptContext(input: Omit<KeyframeInput, 'expectedRevision'> & { expectedRevision?: number }) {
    const { video, shot, beatIndex } = this.locate(input);
    const { workspace, references, values, style } = this.storyboard.baseContext(video, shot);
    const referenceIds = this.storyboard.submittedReferenceIds(shot);
    const text = (value: string) => shotTextForModel(value, referenceIds, true);
    const keyframeShot = keyframePromptShot(shot, beatIndex, text);
    const modelShot = promptShot({ ...shot, referenceVersionIds: referenceIds }, true);
    values.segment = JSON.stringify(modelShot);
    values.shot_description = keyframeShot.beat;
    values.context_json = JSON.stringify({
      shot: keyframeShot,
      references,
      spec: video.spec,
      style,
    });
    return { video, shot, workspace, values };
  }

  async generateKeyframePrompt(input: KeyframeInput): Promise<StoryboardState> {
    const { video, shot, workspace, values } = this.promptContext(input);
    const parsed = await this.storyboard.writeImagePrompt({
      operation: 'storyboardImage',
      video,
      shot,
      workspace,
      values,
    });
    return this.db.transaction(() => {
      const latestVideo = this.storyboard.assertUnchangedSince(
        video,
        shot,
        workspace.project.revision,
      );
      const { beat } = this.locate({ ...input, expectedRevision: undefined });
      const keyframe = this.requireKeyframe(beat);
      return this.writeKeyframe(latestVideo, shot, beat.id, { ...keyframe, prompt: parsed });
    });
  }

  generateKeyframeImage(input: KeyframeInput): Job {
    return this.db.transaction(() => {
      const { video, shot, beat } = this.locate(input);
      const keyframe = this.requireKeyframe(beat);
      assert(keyframe.prompt.zh.trim() || keyframe.prompt.en.trim(), 'EMPTY_PROMPT');
      this.storyboard.assertReferencesReady(shot, video);
      const asset = this.db.require<VideoAsset>('asset', keyframe.assetId);
      assert(
        asset.type === 'frame' && asset.videoId === video.id && !asset.deletedAt,
        'INVALID_IMAGE_ASSET',
      );
      // 生成任务读取素材上的提示词，提交前写入当前关键帧提示词。
      this.db.put(
        'asset',
        asset.id,
        { ...asset, prompt: keyframe.prompt.en.trim() || keyframe.prompt.zh.trim() },
        asset.revision,
      );
      const signature = keyframeSignature(shot, beat, video);
      return this.storyboard.queueImage({
        video,
        shot,
        assetId: asset.id,
        references: this.storyboard.references(shot, video),
        signature,
        prompt: keyframe.prompt,
        beatId: beat.id,
        parameters: { boardSignature: signature, boardShotId: shot.id, beatId: beat.id },
      });
    });
  }

  adoptKeyframe(input: KeyframeInput & { versionId: string }): StoryboardState {
    return this.db.transaction(() => {
      const { video, shot, beat } = this.locate(input);
      const keyframe = this.requireKeyframe(beat);
      const version = this.db.require<AssetVersion>('asset_version', input.versionId);
      assert(
        version.assetId === keyframe.assetId && version.projectId === video.projectId,
        'INVALID_IMAGE_VERSION',
      );
      this.storyboard.assertImage(version.fileId);
      const signature = keyframeSignature(shot, beat, video);
      if (version.sourceJobId)
        this.storyboard.assertJobSource(version, shot, video, signature, beat.id);
      return this.writeKeyframe(video, shot, beat.id, {
        ...keyframe,
        adoptedVersionId: version.id,
        adoptedSignature: signature,
      });
    });
  }

  clearKeyframeAdoption(input: KeyframeInput): StoryboardState {
    return this.db.transaction(() => {
      const { video, shot, beat } = this.locate(input);
      const {
        adoptedVersionId: _version,
        adoptedSignature: _signature,
        ...keyframe
      } = this.requireKeyframe(beat);
      return this.writeKeyframe(video, shot, beat.id, keyframe);
    });
  }

  /**
   * 选择本集已有的图片（截取画面或图片素材）作为关键帧并采用。
   * 版本记录复用原图片文件，挂到关键帧素材下；镜头还没有关键帧时先添加。
   */
  async pickKeyframeVersion(
    input: KeyframeInput & { versionId: string },
  ): Promise<StoryboardState> {
    const source = this.db.require<AssetVersion>('asset_version', input.versionId);
    const sourceAsset = this.db.require<VideoAsset>('asset', source.assetId);
    const { video } = this.locate(input);
    assert(
      source.projectId === video.projectId &&
        (!sourceAsset.videoId || sourceAsset.videoId === video.id),
      'INVALID_IMAGE_VERSION',
    );
    this.storyboard.assertImage(source.fileId);
    return this.db.transaction(() => {
      const added = this.addKeyframe({ ...input, expectedRevision: video.revision });
      const beat = added.shots
        .find((shot) => shot.id === input.shotId)!
        .shots.find((item) => item.id === input.beatId)!;
      const copy = this.assets.addFileVersion(beat.keyframe!.assetId, source.fileId);
      return this.adoptKeyframe({
        ...input,
        versionId: copy.id,
        expectedRevision: this.db.require<Video>('video', video.id).revision,
      });
    });
  }

  /** 从已采用的视频里截一帧作为关键帧并采用。 */
  async captureKeyframe(
    input: KeyframeInput & { resultId: string; index: number },
  ): Promise<StoryboardState> {
    const { video } = this.locate(input);
    const captured = await this.frames.extract({
      videoId: video.id,
      resultId: input.resultId,
      index: input.index,
    });
    return this.pickKeyframeVersion({
      ...input,
      versionId: captured.version.id,
      expectedRevision: this.db.require<Video>('video', video.id).revision,
    });
  }
}
