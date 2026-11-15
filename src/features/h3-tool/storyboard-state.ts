/** 分镜图只归属于当前工具草稿，采用关系与源内容签名一并进入视频快照。 */
import { assert } from '../../shared/domain';
import type {
  H3ToolInput,
  ToolBoardDraft,
  ToolBoardTarget,
  ToolBoardVersion,
  ToolMedia,
  ToolStoryboard,
} from './types';

export const emptyBoardDraft = (): ToolBoardDraft => ({ prompt: { zh: '', en: '' }, imports: [] });
export const emptyStoryboard = (sessionId: string): ToolStoryboard => ({
  sessionId,
  grid: emptyBoardDraft(),
  keyframes: {},
  lastFrame: emptyBoardDraft(),
});
export const boardTargetKey = (target: ToolBoardTarget) =>
  target.kind === 'keyframe' ? `keyframe:${target.shotId}` : target.kind;
export function storyboardTarget(input: H3ToolInput, target: ToolBoardTarget): ToolBoardDraft {
  return (
    (target.kind === 'grid'
      ? input.storyboard?.grid
      : target.kind === 'last_frame'
        ? input.storyboard?.lastFrame
        : input.storyboard?.keyframes[target.shotId]) ?? emptyBoardDraft()
  );
}
export function setStoryboardTarget(
  input: H3ToolInput,
  target: ToolBoardTarget,
  draft: ToolBoardDraft,
): H3ToolInput {
  assert(input.storyboard, 'MISSING_STORYBOARD', '请先打开分镜图。');
  const storyboard = structuredClone(input.storyboard);
  if (target.kind === 'grid') storyboard.grid = draft;
  else if (target.kind === 'last_frame') storyboard.lastFrame = draft;
  else storyboard.keyframes[target.shotId] = draft;
  return { ...input, storyboard };
}
export function storyboardReferenceMedia(input: H3ToolInput): ToolMedia[] {
  const all = [
    ...input.references.filter((media) => media.kind === 'image'),
    ...[input.firstFrame, input.lastFrame].filter((media): media is ToolMedia => !!media),
  ];
  return all.filter(
    (media, index) => all.findIndex((item) => item.fileId === media.fileId) === index,
  );
}
export function boardSignature(input: H3ToolInput, target: ToolBoardTarget): string {
  const selected =
    target.kind === 'grid'
      ? (input.shots ?? [])
      : target.kind === 'last_frame'
        ? (input.shots?.slice(-1) ?? [])
        : (input.shots?.filter((shot) => shot.id === target.shotId) ?? []);
  return JSON.stringify({
    target,
    prompt: input.prompt,
    shots: selected.map(({ id, start, end, text }) => ({ id, start, end, text })),
    seconds: target.kind === 'grid' ? input.seconds : undefined,
    aspectRatio: input.aspectRatio,
    references: storyboardReferenceMedia(input).map((media) => media.fileId),
  });
}
export function adoptedBoardVersions(input: H3ToolInput) {
  const versions: {
    target: ToolBoardTarget;
    version: ToolBoardVersion;
    role?: 'first' | 'last';
  }[] = [];
  if (input.storyboard?.grid.adopted)
    versions.push({ target: { kind: 'grid' }, version: input.storyboard.grid.adopted });
  for (const shot of input.shots ?? []) {
    if (shot.enabled === false) continue;
    const draft = input.storyboard?.keyframes[shot.id];
    if (draft?.adopted)
      versions.push({
        target: { kind: 'keyframe', shotId: shot.id },
        version: draft.adopted,
        role: draft.role,
      });
  }
  if (input.storyboard?.lastFrame.adopted && input.shots?.at(-1)?.enabled !== false)
    versions.push({
      target: { kind: 'last_frame' },
      version: input.storyboard.lastFrame.adopted,
      role: input.storyboard.lastFrame.role,
    });
  return versions;
}
export function toolFrame(input: H3ToolInput, role: 'first' | 'last'): ToolMedia | undefined {
  const manual = role === 'first' ? input.firstFrame : input.lastFrame;
  const adopted = adoptedBoardVersions(input).find((item) => item.role === role)?.version;
  return (
    manual ?? (adopted ? { fileId: adopted.fileId, name: adopted.name, kind: 'image' } : undefined)
  );
}
export function validateBoardAdoptions(input: H3ToolInput) {
  for (const item of adoptedBoardVersions(input)) {
    const used =
      input.mode === 'Reference' ||
      (['I2VA', 'FL2VA'].includes(input.mode) && item.role === 'first' && !input.firstFrame) ||
      (['L2VA', 'FL2VA'].includes(input.mode) && item.role === 'last' && !input.lastFrame);
    if (used)
      assert(
        item.version.signature === boardSignature(input, item.target),
        'STALE_STORYBOARD',
        '分镜图对应的内容或素材已变化，请重新生成并采用。',
      );
  }
}
export function adoptBoardVersion(
  input: H3ToolInput,
  target: ToolBoardTarget,
  version: ToolBoardVersion,
  role?: 'first' | 'last',
): H3ToolInput {
  assert(
    version.signature === boardSignature(input, target),
    'STALE_STORYBOARD',
    '图片对应的内容已变化，请重新生成或导入。',
  );
  let next = structuredClone(input);
  // 切换到参考方式或用作首尾帧时保留用户原选图片，避免采用图片反过来改变素材来源。
  const frames = [next.firstFrame, next.lastFrame].filter((media): media is ToolMedia => !!media);
  next.references = [
    ...next.references,
    ...frames.filter((media) => !next.references.some((item) => item.fileId === media.fileId)),
  ];
  if (role && next.storyboard) {
    for (const draft of [...Object.values(next.storyboard.keyframes), next.storyboard.lastFrame])
      if (draft.role === role) draft.role = undefined;
  }
  next = setStoryboardTarget(next, target, {
    ...storyboardTarget(next, target),
    adopted: version,
    role,
  });
  if (role === 'first') {
    next.firstFrame = undefined;
    next.mode = toolFrame(next, 'last') ? 'FL2VA' : 'I2VA';
  } else if (role === 'last') {
    next.lastFrame = undefined;
    next.mode = toolFrame(next, 'first') ? 'FL2VA' : 'L2VA';
  } else next.mode = 'Reference';
  return next;
}
