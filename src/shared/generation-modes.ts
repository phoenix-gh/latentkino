import { assert, type Mode, type AssetRef } from './domain';
import { resolveKeyframes } from '../features/jobs/keyframes';
export const GENERATION_MODES: [Mode, string][] = [
  ['T2VA', '文生视频'],
  ['I2VA', '首帧图生视频'],
  ['FL2VA', '首尾帧生成视频'],
  ['L2VA', '尾帧生成视频'],
  ['Reference', '参考素材生成视频'],
];
export const MODE_REQUIREMENTS: Record<Mode, string> = {
  T2VA: 'T2VA 文生视频：本次无参考图、无首帧、无尾帧。H3 正文直接从 integrated_multimodal_description 开始，不输出图片编号、Picture 标签、fully referenced 或首尾帧图片对齐指令。指南中 I2VA、FL2VA、L2VA、Reference 的图片示例不属于本次输入，不可套用。仅根据文字建立完整视听画面。明确主体外观、场景、构图、动作、镜头运动和声音，不写“如参考图所示”，不假设提供图片。引用图片不作为本次模型输入。',
  I2VA: '以指定首帧为视频起点，保持首帧主体、构图和场景一致，描述从首帧开始向后发展的动作、镜头变化和声音。不要重新设计首帧，不将图片当成尾帧。',
  FL2VA:
    '明确指定首帧和尾帧，在当前段落时长内描述两帧之间合理的动作与镜头过程。起点对齐首帧、终点对齐尾帧，保持主体与场景一致，不交换首尾帧，不扩展到本段之外。',
  L2VA: '以指定尾帧为视频终点，设计合理的开场与动作路径，在本段结束时收束到尾帧的主体、构图和场景。不要把尾帧写成起点。',
  Reference:
    '按输入顺序使用参考图编号，明确每张图约束的角色、场景或道具，保持外观和风格一致。只引用实际提供的编号，不将普通参考图强制解释为首尾帧。描述动作、镜头、声音及参考内容出现的位置。',
};
export function assertMode(mode: unknown): asserts mode is Mode {
  assert(
    GENERATION_MODES.some(([key]) => key === mode),
    'MODE_REQUIRED',
    '请选择合法的段落生成类型。',
  );
}
export function modeInputError(mode: Mode, refs: AssetRef[]): string | undefined {
  if (mode === 'T2VA') return;
  const count = new Set(refs.map((r) => r.assetVersionId)).size;
  if (count < (mode === 'FL2VA' ? 2 : 1))
    return mode === 'FL2VA'
      ? '首尾帧生成需要两张不同的图片，请选择首帧和尾帧。'
      : '当前生成类型需要选择图片素材。';
  if (
    refs.filter((r) => r.role === 'first_frame').length > 1 ||
    refs.filter((r) => r.role === 'last_frame').length > 1
  )
    return '首帧和尾帧各只能指定一张图片，请调整素材用途。';
  if (mode === 'I2VA' && refs.every((r) => r.role === 'last_frame'))
    return '首帧图生视频缺少首帧，所选图片仅标记为尾帧。';
  if (mode === 'L2VA' && refs.every((r) => r.role === 'first_frame'))
    return '尾帧生成缺少尾帧，所选图片仅标记为首帧。';
  if (mode === 'FL2VA') {
    const { first, last } = resolveKeyframes(refs);
    if (first === last || refs[first]?.assetVersionId === refs[last]?.assetVersionId)
      return '首帧和尾帧必须是不同的图片。';
  }
}
export function assertModeInputs(mode: Mode, refs: AssetRef[]) {
  assertMode(mode);
  const error = modeInputError(mode, refs);
  assert(!error, 'MISSING_INPUT', error);
}

export function modeReferences(mode: Mode, refs: AssetRef[]): AssetRef[] {
  if (mode === 'T2VA') return [];
  if (mode === 'Reference') return refs;
  const { first, last } = resolveKeyframes(refs),
    indices = mode === 'I2VA' ? [first] : mode === 'L2VA' ? [last] : [first, last];
  return indices.filter((i) => i >= 0).map((i, slot) => ({ ...refs[i], slot }));
}
