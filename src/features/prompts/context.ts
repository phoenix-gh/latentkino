import type { Asset, VideoSpec } from '../../shared/domain';
import { assetSummary, assetSummaryFields } from '../../shared/asset-content';
import { shotTextForModel } from '../storyboard/shot-text';
import { storyText } from '../b-roll/markers';

/** 提示词只需素材身份和简述，避免附带图片提示词或内部记录。 */
export function promptAssetSummary(asset: Asset) {
  return {
    id: asset.id,
    name: asset.name,
    type: asset.type,
    ...assetSummaryFields(asset.type, assetSummary(asset)),
    // 写剧本和分镜的文字模型既要知道外貌（编得出相关的戏），也要知道性格和声音。
    ...(asset.type === 'character' && asset.traits ? { traits: asset.traits } : {}),
    scope: asset.videoId ? 'episode' : 'shared',
  };
}

/**
 * 写故事脚本时的已有素材：只需要知道有哪些角色、场景和道具可用。
 * 外貌由参考图负责，id 和素材范围只供后续的素材提取使用；角色带上角色特点，写戏要用到性格和声音。
 */
export function scriptAssetSummary(asset: Asset) {
  return {
    name: asset.name,
    type: asset.type,
    ...(asset.type === 'character' && asset.traits ? { traits: asset.traits } : {}),
  };
}

/** 交给模型的分镜字段；记录编号、图片采用状态和旧图片提示词都不属于模型输入。 */
export interface PromptShot {
  title: string;
  description: string;
  /** 旧版规划与持续镜头的动作说明文字。 */
  motionIntent?: string;
  /** 分镜段的镜头列表，只保留时间与文字。 */
  shots?: { start: number; end: number; text: string }[];
  transition?: string;
  ambience?: string;
  seconds: number;
  assetNames?: string[];
}

/**
 * 分镜只保留叙事字段，文字中的 @ 引用转成可读名称。
 * numbered 为 true 时按 referenceVersionIds 顺序附上“图n”，仅在实际提交这些参考图时使用。
 */
export function promptShot(
  shot: {
    title?: unknown;
    description?: unknown;
    motionIntent?: unknown;
    shots?: unknown;
    transition?: unknown;
    ambience?: unknown;
    seconds?: unknown;
    assetNames?: unknown;
    referenceVersionIds?: unknown;
  },
  numbered = false,
): PromptShot {
  const referenceVersionIds = Array.isArray(shot.referenceVersionIds)
    ? shot.referenceVersionIds.map(String)
    : [];
  const readableText = (text: unknown) =>
    shotTextForModel(String(text ?? ''), referenceVersionIds, numbered);
  return {
    title: String(shot.title ?? ''),
    description: readableText(shot.description),
    ...(shot.motionIntent === undefined ? {} : { motionIntent: readableText(shot.motionIntent) }),
    ...(Array.isArray(shot.shots)
      ? {
          shots: shot.shots.map((beat) => ({
            start: Number(beat?.start ?? 0),
            end: Number(beat?.end ?? 0),
            text: readableText(beat?.text),
          })),
        }
      : {}),
    ...(typeof shot.transition === 'string' && shot.transition.trim()
      ? { transition: readableText(shot.transition) }
      : {}),
    ...(typeof shot.ambience === 'string' && shot.ambience.trim()
      ? { ambience: readableText(shot.ambience) }
      : {}),
    seconds: Number(shot.seconds ?? 0),
    ...(Array.isArray(shot.assetNames) ? { assetNames: shot.assetNames.map(String) } : {}),
  };
}

/** 已保存的分镜可能是完整分镜记录或旧版模型输出；数组逐项投影，非数组内容原样保留供人工修正。 */
export function promptStoryboard(storyboard: unknown): unknown {
  if (!Array.isArray(storyboard)) return storyboard;
  return storyboard
    .filter((shot) => shot && typeof shot === 'object')
    .map((shot) => promptShot(shot));
}

/**
 * 只提供当前角色设定（名称、简述、美术设定），场景或道具任务明确返回 null，避免误用其他角色。
 * 图片提示词另有 asset_prompt，不放进角色设定。
 */
export function characterInfoJson(asset?: {
  type: string;
  name: string;
  brief?: string;
  description?: string;
  design?: string;
}) {
  return JSON.stringify(
    asset?.type === 'character'
      ? {
          name: asset.name,
          type: 'character',
          brief: assetSummary(asset),
          design: asset.design ?? '',
        }
      : null,
    null,
    2,
  );
}
const encode = (value: unknown) =>
  value === undefined || value === null
    ? ''
    : typeof value === 'string'
      ? value
      : JSON.stringify(value, null, 2);
/** 写进提示词的目标时长：固定秒数写成“40 秒”，自动时说明由剧情决定。 */
export function targetDurationText(targetSeconds: VideoSpec['targetSeconds']): string {
  return targetSeconds === 'auto' ? '不限，按剧情需要决定' : `${targetSeconds} 秒`;
}

export function authoringValues(input: {
  creative: string;
  spec: VideoSpec;
  style: string;
  script?: unknown;
  storyboard?: unknown;
  assets: unknown;
  projectName?: string;
  videoTitle?: string;
}) {
  const { creative, spec, style, assets } = input;
  // 剧本里的【B-roll】标记由“生成 B-roll”单独使用，交给模型的剧本去掉标记行，避免被拍进主线分镜。
  const script = typeof input.script === 'string' ? storyText(input.script) : input.script;
  const storyboard = promptStoryboard(input.storyboard);
  return {
    project_name: input.projectName ?? '',
    video_title: input.videoTitle ?? '',
    brief: creative,
    visual_style: style,
    aspect_ratio: spec.aspectRatio,
    width: spec.width,
    height: spec.height,
    fps: spec.fps,
    // 自动时长时 target_seconds 为空，提示词用 target_duration 说明“按剧情需要决定”。
    target_seconds: spec.targetSeconds === 'auto' ? '' : spec.targetSeconds,
    target_duration: targetDurationText(spec.targetSeconds),
    video_spec: encode(spec),
    script: encode(script),
    storyboard: encode(storyboard),
    assets: encode(assets),
    character_json: characterInfoJson(),
    context_json: JSON.stringify({ creative, spec, style, script, storyboard, assets }),
  };
}
export function exampleValues() {
  return {
    ...authoringValues({
      creative: '一个女孩推开木门，发现门后是一片发光的森林。',
      spec: { aspectRatio: '16:9', width: 1920, height: 1080, fps: 24, targetSeconds: 25 },
      style: '温暖的电影光线',
      script: '女孩发现木门，推开门并走进森林。',
      storyboard: [{ title: '推开木门', description: '女孩轻轻推开木门', seconds: 5 }],
      assets: [{ name: '小夏', type: 'character', brief: '黄色雨衣的女孩' }],
      projectName: '示例项目',
      videoTitle: '发光的门',
    }),
    character_json: characterInfoJson({
      name: '小夏',
      type: 'character',
      brief: '黄色雨衣的女孩',
      design: '短发，明黄色雨衣，圆润柔和的轮廓。',
    }),
    generation_mode: 'T2VA',
    mode_requirements: '依据文字描述完整画面、动作、镜头和声音。',
    workflow_limits: JSON.stringify({ maxSeconds: 10, durationOptions: [] }),
    segment: JSON.stringify({
      title: '推开木门',
      description: '女孩轻轻推开木门',
      seconds: 5,
      references: [],
    }),
    shot_description: '女孩轻轻推开木门',
    segment_seconds: 5,
    reference_assets: '[]',
    reference_audios: '[]',
    source_prompt: '女孩推开木门，森林中传来鸟鸣。',
    source_language: '中文',
    target_language: '英文',
    workflow_json: JSON.stringify({ '1': { class_type: 'Text', inputs: { text: '示例提示词' } } }),
    output_type: 'video',
    binding_sources:
      'generationMode, prompt, aspectRatio, width, height, durationSeconds, fps, seed, negativePrompt, firstFrame, lastFrame, referenceImages',
    storyboard_grid: JSON.stringify({
      rows: 1,
      cols: 2,
      panels: [
        { index: 1, startSeconds: 0, endSeconds: 2, description: '女孩站在木门前，手搭门把' },
        { index: 2, startSeconds: 2, endSeconds: 5, description: '女孩推开木门，门缝透出光' },
      ],
    }),
    grid_rows: 1,
    grid_cols: 2,
    panel_count: 2,
    storyboard_rules: '你是视频制作策划。按剧本拆分镜段，每段写镜头数组和环境声。',
    board_segment:
      '标题：推开木门\n简述：女孩轻轻推开木门\n时长：5 秒\n参考素材：小夏\n现有镜头：\n00-02s：女孩站在木门前\n02-05s：女孩推开木门',
    edit_segments: JSON.stringify([
      {
        index: 1,
        title: '推开木门',
        seconds: 5,
        adopted: true,
        shots: [{ start: 0, end: 5, text: '女孩推开木门' }],
      },
    ]),
    b_roll_designs: JSON.stringify([
      { index: 0, kind: '空镜', design: '森林里的萤火虫', scene: '第 1 场', sourceLine: 'Wow!' },
    ]),
    board_outline: '1. 推开木门：女孩轻轻推开木门（本段）\n2. 发光森林：女孩走进发光的森林',
    neighbor_shots: '上一段最后一个镜头：（本段是第一段）\n下一段第一个镜头：女孩走进发光的森林',
  };
}
