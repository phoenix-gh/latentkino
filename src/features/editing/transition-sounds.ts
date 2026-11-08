/**
 * 内置转场音效的 ffmpeg 合成滤镜（输出标签 [out]，48kHz 立体声）。
 * 用噪声和正弦波现场合成，不依赖外部音频素材，没有版权问题。
 */
import type { TransitionSound } from './types';

export const TRANSITION_SOUND_FILTERS: Record<TransitionSound, string> = {
  // 嗖：0.45 秒粉噪声，带通滤掉过低过高的部分，先渐强再快速衰减。
  whoosh:
    'anoisesrc=d=0.45:c=pink:r=48000:a=0.6,highpass=f=350,lowpass=f=5000,' +
    'afade=t=in:st=0:d=0.2:curve=qsin,afade=t=out:st=0.2:d=0.25:curve=exp,' +
    'aformat=sample_fmts=fltp:channel_layouts=stereo[out]',
  // 叮：0.6 秒高音正弦加一个泛音，指数衰减。
  ding:
    'sine=f=1568:d=0.6:r=48000[base];sine=f=3136:d=0.6:r=48000,volume=0.3[over];' +
    '[base][over]amix=inputs=2:normalize=0,volume=0.5,' +
    'afade=t=out:st=0.02:d=0.58:curve=exp,aformat=sample_fmts=fltp:channel_layouts=stereo[out]',
};
