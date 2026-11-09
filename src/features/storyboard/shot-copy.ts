/**
 * 把一个分镜段复制到同一项目的另一个视频（或本视频）里。
 *
 * 复制的内容：标题、简述、镜头、衔接、环境声、时长、生成方式、剪辑用途、参考素材，
 * 以及已采用的宫格故事板和各镜头关键帧（复制为目标视频自己的 frame 素材，文件共用）。
 * 生成的视频不复制：视频段落由分镜段同步出来，在目标视频里重新生成。
 *
 * 参考素材的规则：
 * - 共享素材（不属于某一集）直接沿用同一版本；
 * - 来源视频自己的素材在目标视频里不可用，按“同类型、同名、唯一”找目标视频的本集素材，
 *   换成它当前采用的版本；找不到时去掉这条引用，名字留在 assetNames 里，界面显示为缺失素材；
 * - 文字里的 @ 引用跟着换成新版本，去掉的引用还原成普通文字。
 *
 * 已采用图片的复核状态保持不变：来源里是最新的，复制后按目标视频重新算签名；
 * 来源里已需要复核的，复制后仍需复核。
 */
import { randomUUID } from 'node:crypto';
import type { StudioDb } from '../../storage/database';
import type { AssetVersion, Video } from '../../shared/domain';
import { isEpisodeAsset } from '../../shared/asset-scope';
import { replaceMentions } from '../assets/reference-description';
import type { AssetService } from '../assets/service';
import { keyframeSignature, storyboardSignature } from './signatures';
import type { BoardShot, ShotBeat, ShotKeyframe, VideoAsset } from './types';

const NAMED_TYPES = ['character', 'scene', 'prop'];

export interface CopyShotContext {
  db: StudioDb;
  assets: AssetService;
  source: { video: Video; shot: BoardShot };
  target: { video: Video };
  /** 新分镜段在目标视频里的序号（0 为最前），由调用方校验范围。 */
  order: number;
}

/** 来源参考版本在目标视频里对应的版本；undefined 表示目标视频里没有可用的同名素材。 */
function targetReference(
  db: StudioDb,
  source: Video,
  target: Video,
  versionId: string,
): string | undefined {
  if (source.id === target.id) return versionId;
  const version = db.get<AssetVersion>('asset_version', versionId)?.data;
  const asset = version && db.get<VideoAsset>('asset', version.assetId)?.data;
  if (!version || !asset || asset.projectId !== target.projectId) return undefined;
  // 共享素材在同一项目的任何视频里都能引用。
  if (!asset.videoId) return versionId;
  if (!NAMED_TYPES.includes(asset.type)) return undefined;
  const matches = db
    .list<VideoAsset>('asset', target.projectId)
    .filter(
      (candidate) =>
        !candidate.deletedAt &&
        isEpisodeAsset(candidate, target.id) &&
        candidate.type === asset.type &&
        candidate.name === asset.name,
    );
  if (matches.length !== 1) return undefined;
  const id = matches[0].adoptedVersionId ?? matches[0].sourceAssetVersionId;
  return id && db.get<AssetVersion>('asset_version', id) ? id : undefined;
}

/** 来源参考版本对应的素材名，用来把找不到的引用记进缺失素材。 */
function referenceName(db: StudioDb, versionId: string): string | undefined {
  const version = db.get<AssetVersion>('asset_version', versionId)?.data;
  const asset = version && db.get<VideoAsset>('asset', version.assetId)?.data;
  return asset && NAMED_TYPES.includes(asset.type) ? asset.name : undefined;
}

/** 按版本对照表改写文字里的 @ 引用：换成新版本，或在去掉时还原成普通文字。 */
function remapMentions(text: string, mapping: Map<string, string | undefined>) {
  return replaceMentions(text, (label, id) => {
    if (!mapping.has(id)) return undefined;
    const next = mapping.get(id);
    return next ? `@[${label}](${next})` : label;
  });
}

/** 把来源的一张已采用图片复制成目标视频自己的 frame 素材，返回新素材和新版本。 */
function copyImage(
  context: CopyShotContext,
  sourceAssetId: string,
  versionId: string,
  name: string,
  description: string,
) {
  const { db, assets, target } = context;
  const sourceAsset = db.require<VideoAsset>('asset', sourceAssetId);
  const version = db.require<AssetVersion>('asset_version', versionId);
  const asset = assets.create({
    projectId: target.video.projectId,
    videoId: target.video.id,
    type: 'frame',
    name,
    description,
    prompt: sourceAsset.prompt,
  });
  // 图片文件共用；版本没有生成任务，内容快照沿用来源版本。
  const copied = assets.addFileVersion(
    asset.id,
    version.fileId,
    undefined,
    version.contentSnapshot ?? null,
  );
  return { assetId: asset.id, versionId: copied.id };
}

/**
 * 复制一张关键帧：已采用的图片连同采用状态复制过去；没有采用的只带提示词，
 * 挂一个空的 frame 素材，和在目标视频里“添加关键帧”的结果相同。
 */
function copyKeyframe(
  context: CopyShotContext,
  keyframe: ShotKeyframe,
  name: string,
  description: string,
  wasCurrent: boolean,
): ShotKeyframe {
  const base = { prompt: { ...keyframe.prompt }, isFirstFrame: keyframe.isFirstFrame };
  if (!keyframe.adoptedVersionId) {
    const asset = context.assets.create({
      projectId: context.target.video.projectId,
      videoId: context.target.video.id,
      type: 'frame',
      name,
      description,
    });
    return { ...base, assetId: asset.id };
  }
  const image = copyImage(context, keyframe.assetId, keyframe.adoptedVersionId, name, description);
  return {
    ...base,
    assetId: image.assetId,
    adoptedVersionId: image.versionId,
    // 先占位，写入签名在新分镜段内容确定之后（见 copyBoardShot）。
    adoptedSignature: wasCurrent ? '' : keyframe.adoptedSignature,
  };
}

/** 在目标视频里写入新分镜段并重排顺序，返回新分镜段。调用方负责事务、快照和阶段状态。 */
export function copyBoardShot(context: CopyShotContext): BoardShot {
  const { db, source, target } = context;
  const shot = source.shot;
  const sameVideo = source.video.id === target.video.id;

  // 参考素材：逐个换成目标视频可用的版本。
  const mapping = new Map<string, string | undefined>();
  for (const id of shot.referenceVersionIds)
    mapping.set(id, targetReference(db, source.video, target.video, id));
  const referenceVersionIds = [
    ...new Set(shot.referenceVersionIds.flatMap((id) => mapping.get(id) ?? [])),
  ];
  const missingNames = shot.referenceVersionIds
    .filter((id) => !mapping.get(id))
    .flatMap((id) => referenceName(db, id) ?? []);
  const assetNames = [...new Set([...(shot.assetNames ?? []), ...missingNames])];
  const referenceRetention = shot.referenceRetention
    ? Object.fromEntries(
        Object.entries(shot.referenceRetention).flatMap(([id, retention]) => {
          const next = mapping.get(id);
          return next ? [[next, retention]] : [];
        }),
      )
    : undefined;

  // 来源里图片是否最新，决定复制后要不要复核。
  const gridCurrent =
    !!shot.adoptedVersionId &&
    shot.adoptedSourceSignature === storyboardSignature(shot, source.video);
  const lastBeat = shot.shots.at(-1);
  const lastFrameCurrent =
    !!shot.lastFrame?.adoptedVersionId &&
    !!lastBeat &&
    shot.lastFrame.adoptedSignature === keyframeSignature(shot, lastBeat, source.video);

  const title = sameVideo ? `${shot.title}（副本）` : shot.title;
  const description = remapMentions(shot.description, mapping);
  const beats: ShotBeat[] = shot.shots.map((beat, index) => {
    const text = remapMentions(beat.text, mapping);
    if (!beat.keyframe) return { id: beat.id, start: beat.start, end: beat.end, text };
    const current =
      !!beat.keyframe.adoptedVersionId &&
      beat.keyframe.adoptedSignature === keyframeSignature(shot, beat, source.video);
    const keyframe = copyKeyframe(
      context,
      beat.keyframe,
      `${title} · Shot ${index + 1}`,
      description,
      current,
    );
    return { id: beat.id, start: beat.start, end: beat.end, text, keyframe };
  });

  const grid = shot.adoptedVersionId
    ? copyImage(context, shot.gridAssetId!, shot.adoptedVersionId, `${title} · 宫格`, description)
    : undefined;
  const lastFrame = shot.lastFrame
    ? copyKeyframe(context, shot.lastFrame, `${title} · 尾帧`, description, lastFrameCurrent)
    : undefined;

  // 首尾帧只在自由创作中可用，复制到其他制作方式时改回自动判断。
  const generationMode =
    shot.generationMode === 'FL2VA' && target.video.productionMode !== 'free'
      ? undefined
      : shot.generationMode;

  const now = new Date().toISOString();
  const copy: BoardShot = {
    id: randomUUID(),
    videoId: target.video.id,
    revision: 0,
    createdAt: now,
    updatedAt: now,
    order: context.order,
    title,
    description,
    shots: beats,
    transition: shot.transition,
    ambience: shot.ambience ?? '',
    seconds: shot.seconds,
    referenceVersionIds,
    ...(referenceRetention && Object.keys(referenceRetention).length ? { referenceRetention } : {}),
    ...(assetNames.length ? { assetNames } : {}),
    ...(generationMode ? { generationMode } : {}),
    ...(shot.gridPrompt ? { gridPrompt: { ...shot.gridPrompt } } : {}),
    ...(grid ? { gridAssetId: grid.assetId, adoptedVersionId: grid.versionId } : {}),
    ...(lastFrame ? { lastFrame } : {}),
    ...(shot.roll ? { roll: shot.roll } : {}),
    // 手动复制的段落不再跟剧本标记对应，只保留用户可见的原句和图文。
    ...(shot.sourceLine ? { sourceLine: shot.sourceLine } : {}),
    ...(shot.graphic ? { graphic: structuredClone(shot.graphic) } : {}),
    active: true,
  };

  // 来源里最新的图片，按新分镜段在目标视频里的内容写签名，保持“不需要复核”。
  if (grid)
    copy.adoptedSourceSignature = gridCurrent
      ? storyboardSignature(copy, target.video)
      : shot.adoptedSourceSignature;
  copy.shots = copy.shots.map((beat) =>
    beat.keyframe?.adoptedSignature === ''
      ? {
          ...beat,
          keyframe: {
            ...beat.keyframe,
            adoptedSignature: keyframeSignature(copy, beat, target.video),
          },
        }
      : beat,
  );
  if (copy.lastFrame?.adoptedSignature === '' && copy.shots.length)
    copy.lastFrame = {
      ...copy.lastFrame,
      adoptedSignature: keyframeSignature(copy, copy.shots.at(-1)!, target.video),
    };

  const { revision: _revision, createdAt: _created, updatedAt: _updated, ...stored } = copy;
  const written = db.put('board_shot', copy.id, stored, 0, target.video.id).data as BoardShot;

  // 目标视频原有分镜段让出位置，顺序连续。
  const others = db
    .list<BoardShot>('board_shot', target.video.id)
    .filter((item) => item.active && item.id !== copy.id)
    .sort((left, right) => left.order - right.order);
  others.splice(context.order, 0, written);
  for (const [order, item] of others.entries()) {
    if (item.id === copy.id || item.order === order) continue;
    const latest = db.require<BoardShot>('board_shot', item.id);
    db.put('board_shot', item.id, { ...latest, order }, latest.revision);
  }
  return db.require<BoardShot>('board_shot', copy.id);
}
