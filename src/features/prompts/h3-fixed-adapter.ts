/**
 * MiniMax H3 固定适配：不经过 LLM，按固定规则把分镜段内容排成 H3 的字段结构。
 *
 * 分镜里写了什么就提交什么：本段简述放进 summary，每个镜头成为一个 [Shot N]，
 * 镜头里的声音已写在镜头文字中，原样保留；分镜段的环境声写进 overall_soundscape。
 * 参考素材按提交顺序编号；关键帧只在所属镜头引用。
 * 结果是中文，英文由翻译按钮另行生成。输入文字保留 @[名称](版本ID) 引用，
 * 这里换成 <Subject N> / <Picture N>。
 */
import type { Mode } from '../../shared/domain';
import {
  resolveReferenceRetention,
  type ReferenceRetention,
} from '../../shared/reference-retention';
import { replaceMentions } from '../assets/reference-description';
import { withoutOffCamera } from '../storyboard/shot-text';

export interface H3FixedReference {
  /** 提交顺序中的图片编号，从 1 开始。 */
  number: number;
  assetVersionId: string;
  /** first_frame / keyframe / last_frame / storyboard 或素材类型（character、scene、prop、frame）。 */
  inputRole: string;
  name: string;
  /** 角色简述或其他素材的说明。 */
  summary: string;
  /** 关键帧所属的镜头序号，从 1 开始。 */
  shot?: number;
  /** 作为主体时的参考方式；没有时完整保留，说明按素材类型取默认。 */
  retention?: ReferenceRetention;
}

/** 本段带入的参考音频：<Audio N> 是 <Subject M>（Sx）的音色参考。 */
export interface H3FixedVoice {
  audioNumber: number;
  /** 说话角色在本段引用中的图片编号。 */
  subjectNumber: number;
  speaker: string;
  description: string;
}

export interface H3FixedInput {
  mode: Mode;
  seconds: number;
  /** 本段故事简述，带素材引用。 */
  summary: string;
  beats: { start: number; text: string }[];
  /** 整段持续的环境声；为空时 overall_soundscape 写 N/A。 */
  ambience: string;
  references: H3FixedReference[];
  visualStyle: string;
  /** 只有 Reference 模式使用；没有时不写音频定义。 */
  voices?: H3FixedVoice[];
}

const FRAME_ROLES = ['first_frame', 'keyframe', 'last_frame'];

/** 照 H3 指引写定义：场景和道具标明类型，场景不写成像角色一样的“中的〇〇”；角色直接写名字。 */
const SUBJECT_KINDS: Record<string, (name: string) => string> = {
  scene: (name) => `场景“${name}”`,
  prop: (name) => `道具“${name}”`,
};

export function writeH3FixedPrompt(input: H3FixedInput): string {
  const labels = referenceLabels(input);
  const toText = (text: string) =>
    replaceMentions(text, (label, id) => labels.get(id) ?? label).trim();
  const style = input.visualStyle.trim();
  const soundscape = input.ambience.trim() ? ensurePeriod(toText(input.ambience)) : 'N/A';
  const shots = input.beats.map((beat, index) => {
    const lead = index === 0 ? '[Shot 1] ' : `[Shot ${index + 1}] At ${timestamp(beat.start)}，`;
    return `${lead}${keyframeLead(input, index + 1)}${ensurePeriod(toText(beat.text))}`;
  });
  if (input.mode === 'Reference') {
    const description = [style ? `画面风格：${style}。` : '', ...shots].filter(Boolean);
    return [
      `subject_definitions:\n${[...subjectDefinitions(input), ...voiceDefinitions(input)].join('\n')}`,
      `summary:\n${summaryLine(input, toText)}`,
      `retention_analysis:\n${retentionLines(input, labels).join('\n')}`,
      `detailed_description:\n${description.join('\n')}`,
      `overall_soundscape:\n${soundscape}`,
      'non_diegetic_music:\nN/A',
    ].join('\n\n');
  }
  const multimodal = [style ? `画面风格：${style}。` : '', ...shots].filter(Boolean).join(' ');
  return [
    keyframeInstruction(input),
    `integrated_multimodal_description: ${multimodal}`,
    `overall_soundscape: ${soundscape}`,
    'non_diegetic_music: N/A',
  ]
    .filter(Boolean)
    .join('\n\n');
}

/** 参考模式下角色、场景、道具记为 Subject，关键帧和故事板记为 Picture；其他模式统一按图片编号。 */
function referenceLabels(input: H3FixedInput) {
  const labels = new Map<string, string>();
  for (const reference of input.references)
    labels.set(
      reference.assetVersionId,
      input.mode === 'Reference' && !isPicture(reference)
        ? `<Subject ${reference.number}>`
        : `<Picture ${reference.number}>`,
    );
  return labels;
}

function isPicture(reference: H3FixedReference) {
  return reference.inputRole === 'storyboard' || FRAME_ROLES.includes(reference.inputRole);
}

/** Subject 也可表示环境；场景需明确标出类型，避免按角色理解。素材来源一律写成 <Picture N>。 */
function subjectDefinitions(input: H3FixedInput) {
  return input.references.map((reference) => {
    if (reference.inputRole === 'storyboard')
      return `<Picture ${reference.number}> 是宫格故事板，只参考其中的镜头设计、动作节奏、景别和运镜，禁止直接拼接或复制故事板画面。`;
    if (reference.inputRole === 'first_frame')
      return `<Picture ${reference.number}> 是 [Shot ${reference.shot ?? 1}] 的首帧。`;
    if (reference.inputRole === 'keyframe')
      return `<Picture ${reference.number}> 是 [Shot ${reference.shot}] 的关键帧。`;
    const summary = ensurePeriod(reference.summary);
    const content = SUBJECT_KINDS[reference.inputRole]?.(reference.name) ?? reference.name;
    return `<Subject ${reference.number}> 是 <Picture ${reference.number}> 中的${content}${summary ? `：${summary}` : '。'}`;
  });
}

/** 参考音频照 H3 指引写在主体定义里，编号与提交的音频顺序一致。 */
function voiceDefinitions(input: H3FixedInput) {
  return (input.voices ?? []).map((voice) => {
    const lead = `<Audio ${voice.audioNumber}> 是 <Subject ${voice.subjectNumber}>（${voice.speaker}）的音色参考`;
    const description = voice.description.trim();
    return description ? `${lead}：${ensurePeriod(description)}` : `${lead}。`;
  });
}

function hasKeyframes(input: H3FixedInput) {
  return input.references.some((reference) => FRAME_ROLES.includes(reference.inputRole));
}

function summaryLine(input: H3FixedInput, toText: (text: string) => string): string {
  const taskType = hasKeyframes(input)
    ? 'reference generation + keyframe completion'
    : 'reference generation';
  const story = input.summary.trim() ? ensurePeriod(toText(input.summary)) : '';
  return `[${taskType}] 生成 ${secondsText(input.seconds)} 秒、${input.beats.length} 个镜头的视频。${story}`;
}

/** 保留分析里“ - ”后面写的保留内容，按素材类型固定。 */
/**
 * 保留分析照 H3 指引的格式：<Subject N> (appears in [Shot 1], [Shot 2]): fully_preserved - 保留内容。
 * 镜头逐个列出，不写“全部镜头”这类概括；素材出现在哪些镜头按镜头文字里的 @ 引用判断，
 * “镜头外”句子里的点名不算出场；场景和没有被点名的素材按出现在全部镜头处理。图片条目照指引写 first frame / keyframe。
 */
function retentionLines(input: H3FixedInput, labels: Map<string, string>) {
  const shotList = (numbers: number[]) => numbers.map((number) => `[Shot ${number}]`).join(', ');
  const allShots = input.beats.map((_beat, index) => index + 1);
  return input.references.map((reference) => {
    const label = labels.get(reference.assetVersionId)!;
    if (reference.inputRole === 'storyboard')
      return `${label} (storyboard reference): weak_reference - 只参考镜头设计、景别和运镜，不复制画面。`;
    if (reference.inputRole === 'first_frame')
      return `${label} ([Shot ${reference.shot ?? 1}] first frame): fully_preserved - 镜头从这个画面开始，保留其构图、站位和光线。`;
    if (FRAME_ROLES.includes(reference.inputRole))
      return `${label} ([Shot ${reference.shot}] keyframe): fully_preserved - 这个镜头的画面以它为准，保留其构图、站位和光线。`;
    const mentioned = allShots.filter((number) => {
      const beat = input.beats[number - 1];
      return withoutOffCamera(beat.text).includes(`](${reference.assetVersionId})`);
    });
    const appears = reference.inputRole === 'scene' || !mentioned.length ? allShots : mentioned;
    const { level, note } = resolveReferenceRetention(reference.retention, reference.inputRole);
    return `${label} (appears in ${shotList(appears)}): ${level} - ${note}`;
  });
}

/** 关键帧只在所属镜头开头引用一次：首帧写“从它开始”，其他写“关键帧对应它”。 */
function keyframeLead(input: H3FixedInput, shotNumber: number) {
  if (input.mode !== 'Reference') return '';
  const frame = input.references.find(
    (reference) => FRAME_ROLES.includes(reference.inputRole) && reference.shot === shotNumber,
  );
  if (!frame) return '';
  return frame.inputRole === 'first_frame'
    ? `镜头从 <Picture ${frame.number}> 开始。`
    : `本镜头的关键帧对应 <Picture ${frame.number}>。`;
}

/** 首帧、尾帧模式在三个字段前加图片对齐说明，格式照 H3 写法指南。 */
function keyframeInstruction(input: H3FixedInput) {
  const first = input.references.find((reference) => reference.inputRole === 'first_frame');
  const last = input.references.find((reference) => reference.inputRole === 'last_frame');
  const end = secondsText(input.seconds);
  const lastShot = input.beats.length;
  if (input.mode === 'I2VA' && first)
    return `For the target video, at 0.00 seconds into the target video, <Picture ${first.number}> (from [Shot 1]) is fully referenced.`;
  if (input.mode === 'FL2VA' && first && last)
    return `How the reference pictures align with the target video — Picture ${first.number} (from Shot 1) aligns with the 0.00-second mark of the target video; Picture ${last.number} (from Shot ${lastShot}) aligns with the ${end}-second mark of the target video.`;
  if (input.mode === 'L2VA' && last)
    return `How the reference pictures align with the target video — <Picture ${last.number}> (from [Shot ${lastShot}]) aligns with the ${end}-second mark of the target video.`;
  return '';
}

function timestamp(seconds: number) {
  const totalMs = Math.round(seconds * 1000);
  const minutes = Math.floor(totalMs / 60000);
  const rest = totalMs - minutes * 60000;
  return `${String(minutes).padStart(2, '0')}:${(rest / 1000).toFixed(3).padStart(6, '0')}`;
}

function secondsText(seconds: number) {
  return seconds.toFixed(2);
}

function ensurePeriod(text: string) {
  const trimmed = text.trim();
  return !trimmed || /[。！？.!?]$/.test(trimmed) ? trimmed : `${trimmed}。`;
}
