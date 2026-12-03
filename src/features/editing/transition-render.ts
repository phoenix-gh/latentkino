/**
 * 导出时 V1 片段上的转场滤镜：追加在片段视频、音频处理链的末尾（时间从片段开头 0 秒算起）。
 * before 是片段开头那个接缝（上一段的转场），after 是片段结尾那个接缝（本段的转场）。
 * 效果与节目监视器预览一致：闪白、黑场用 fade，推近用逐帧缩放再裁回画面大小。
 */
import { isBlendTransition, ZOOM_SCALE, type TransitionWindow } from './transitions';

// 有转场的接缝两侧原声各淡入淡出这么长，避免硬切时的爆音。
const AUDIO_FADE_SECONDS = 0.03;

function seconds(us: number) {
  return Number((us / 1e6).toFixed(3));
}

function trim(value: number) {
  return Number(value.toFixed(3));
}

/**
 * 推近：开头半程从放大缩回原大小，结尾半程从原大小放大；其余时间为 1。
 * time 是片段内时刻（秒）的表达式。
 */
function zoomExpression(
  beforeSeconds: number,
  afterSeconds: number,
  lengthSeconds: number,
  time: string,
) {
  const extra = trim(ZOOM_SCALE - 1);
  const tailStart = trim(lengthSeconds - afterSeconds);
  const tail = afterSeconds
    ? `if(gt(${time},${tailStart}),1+${extra}*(${time}-${tailStart})/${afterSeconds},1)`
    : '1';
  return beforeSeconds
    ? `if(lt(${time},${beforeSeconds}),1+${extra}*(1-${time}/${beforeSeconds}),${tail})`
    : tail;
}

export function clipTransitionFilters(input: {
  before?: TransitionWindow;
  after?: TransitionWindow;
  lengthSeconds: number;
  fps: number;
  width: number;
  height: number;
}): { video: string; audio: string } {
  const { before, after, lengthSeconds, fps, width, height } = input;
  const video: string[] = [];
  const audio: string[] = [];
  const headSeconds = before ? seconds(before.afterUs) : 0;
  const tailSeconds = after ? seconds(after.beforeUs) : 0;
  const zoomHead = before?.type === 'zoom' ? headSeconds : 0;
  const zoomTail = after?.type === 'zoom' ? tailSeconds : 0;
  if (zoomHead || zoomTail) {
    // zoompan 每帧按画面中心放大（与预览的 CSS 缩放一致），输出尺寸固定为成片尺寸；
    // 片段内时刻用帧序号 in 除以帧率得到。
    const factor = zoomExpression(zoomHead, zoomTail, lengthSeconds, `(in/${fps})`);
    video.push(
      `zoompan=z='${factor}':x='iw/2-iw/zoom/2':y='ih/2-ih/zoom/2':d=1:s=${width}x${height}:fps=${fps},setsar=1`,
    );
  }
  if (
    before &&
    before.type !== 'zoom' &&
    before.type !== 'motion' &&
    !isBlendTransition(before.type) &&
    headSeconds
  )
    video.push(
      `fade=t=in:st=0:d=${headSeconds}:color=${before.type === 'flash' ? 'white' : 'black'}`,
    );
  if (
    after &&
    after.type !== 'zoom' &&
    after.type !== 'motion' &&
    !isBlendTransition(after.type) &&
    tailSeconds
  )
    video.push(
      `fade=t=out:st=${trim(lengthSeconds - tailSeconds)}:d=${tailSeconds}:color=${after.type === 'flash' ? 'white' : 'black'}`,
    );
  if (before) audio.push(`afade=t=in:st=0:d=${AUDIO_FADE_SECONDS}`);
  if (after)
    audio.push(
      `afade=t=out:st=${trim(lengthSeconds - AUDIO_FADE_SECONDS)}:d=${AUDIO_FADE_SECONDS}`,
    );
  return {
    video: video.length ? ',' + video.join(',') : '',
    audio: audio.length ? ',' + audio.join(',') : '',
  };
}
