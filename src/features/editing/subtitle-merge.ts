/**
 * 自动生成字幕的合并规则：界面和外部 agent 共用，保证两边写进剪辑工程的结果一致。
 * 识别结果整体替换字幕轨；带第二行语言时建立译文轨，没有时去掉旧译文轨。
 */
import { normalizeSubtitleStyle } from './subtitle-style';
import type { EditSubtitle } from './subtitles';
import { editContent, type EditDocument } from './types';

/** 识别结果（EditingService.transcribe 的返回值中与合并有关的部分）。 */
export interface TranscribedSubtitles {
  subtitles: EditSubtitle[];
  translationTrack?: { language: string };
}

/**
 * 把识别结果合并进剪辑工程，返回新文档；识别为空或内容没有变化时返回 undefined，
 * 调用方据此决定是否写入（界面不记撤销步，后台不保存）。
 * 新建的译文轨沿用已有译文轨样式；没有时继承原声样式，但不继承位置，避免两行重叠。
 */
export function mergeTranscribedSubtitles<T extends EditDocument>(
  current: T,
  result: TranscribedSubtitles,
): T | undefined {
  const nextDocument: T = {
    ...current,
    subtitles: result.subtitles,
    translationTrack: result.translationTrack
      ? {
          language: result.translationTrack.language,
          style: current.translationTrack
            ? current.translationTrack.style
            : normalizeSubtitleStyle({
                ...current.subtitleStyle,
                positionX: undefined,
                positionY: undefined,
              }),
        }
      : undefined,
  };
  if (!result.subtitles.length || editContent(nextDocument) === editContent(current))
    return undefined;
  return nextDocument;
}
