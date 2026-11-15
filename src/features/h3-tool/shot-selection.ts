/** 启停只改变提交副本，不重写草稿中的镜头时间或文本。 */
import { assert } from '../../shared/domain';
import { normalizeBeats, setBeatEnd } from '../storyboard/shot-beats';
import type { H3ToolInput, ToolShot } from './types';

export function toolGenerationSeconds(shots: ToolShot[] | undefined, seconds: number): number {
  if (!shots?.some((shot) => shot.enabled === false)) return seconds;
  const selected = shots.filter((shot) => shot.enabled !== false);
  if (!selected.length) return 0;
  const duration = selected.reduce((total, shot) => total + shot.end - shot.start, 0);
  return Math.round(duration * 100) / 100;
}

export function toolGenerationShots(shots: ToolShot[]): ToolShot[] {
  if (!shots.some((shot) => shot.enabled === false)) return shots;
  return normalizeBeats(shots.filter((shot) => shot.enabled !== false));
}

/** 只修改指定镜头的持续时间；其余镜头保持各自时长，起始位置自动顺延。 */
export function setToolShotDuration(
  shots: ToolShot[],
  shotId: string,
  duration: number,
): ToolShot[] {
  const index = shots.findIndex((shot) => shot.id === shotId);
  const shot = shots[index];
  if (!shot || !Number.isFinite(duration) || duration < 0.5) return shots;
  return setBeatEnd(shots, index, shot.start + duration);
}

export function toolGenerationInput(input: H3ToolInput): H3ToolInput {
  if (!input.shots?.some((shot) => shot.enabled === false)) return input;
  const selected = input.shots.filter((shot) => shot.enabled !== false);
  assert(selected.length, 'NO_ENABLED_SHOTS', '请至少启用一个镜头后生成。');
  assert(
    selected.every(
      (shot) => Number.isFinite(shot.start) && Number.isFinite(shot.end) && shot.end > shot.start,
    ),
    'INVALID_SHOT_TIMELINE',
    '请填写启用镜头的有效时间。',
  );
  const seconds = toolGenerationSeconds(input.shots, input.seconds);
  const shots = toolGenerationShots(input.shots);
  // 段尾帧属于原来的末镜头，不能在过滤后误挂到新的末镜头上；草稿仍保留采用关系。
  const storyboard =
    input.storyboard && input.shots.at(-1)?.enabled === false
      ? {
          ...input.storyboard,
          lastFrame: { ...input.storyboard.lastFrame, adopted: undefined, role: undefined },
        }
      : input.storyboard;
  return { ...input, shots, seconds, storyboard };
}
