/**
 * 整片监视器上的动态图文播放器：加载预渲染好的带 Alpha 透明通道的 VP9 WebM。
 * - 播放时调用原生 play() 并按 playbackRate 推进，仅在时钟漂移超过阈值时校正，避免频繁 seek 卡顿；
 * - 暂停或拖动时间轴时精确 seek 到 localUs 对应帧，保证与导出帧级一致。
 */
import { useEffect, useRef, type CSSProperties } from 'react';
import { mediaUrl } from '../../renderer/ui';

/** 播放时允许的最大时钟漂移（秒），超出才重新定位，避免打断原生流畅解码。 */
const PLAYING_DRIFT_SECONDS = 0.12;
/** 暂停/拖动时精确对齐阈值（秒）。 */
const PAUSED_SEEK_SECONDS = 0.02;

export function MotionGraphicStage({
  videoFileId,
  posterFileId,
  graphicId,
  localUs,
  playing,
  playbackRate = 1,
  style,
}: {
  videoFileId: string;
  posterFileId?: string;
  graphicId: string;
  localUs: number;
  playing: boolean;
  playbackRate?: number;
  style: CSSProperties;
}) {
  const videoRef = useRef<HTMLVideoElement>(null);
  const targetSeconds = Math.max(0, localUs / 1e6);

  function clampTime(element: HTMLVideoElement, seconds: number) {
    if (!Number.isFinite(element.duration) || element.duration <= 0) return seconds;
    return Math.min(seconds, Math.max(0, element.duration - 0.001));
  }

  useEffect(() => {
    const element = videoRef.current;
    if (!element) return;
    element.playbackRate = playbackRate;
    if (element.readyState < 1) return;
    const clamped = clampTime(element, targetSeconds);
    const tolerance = playing ? PLAYING_DRIFT_SECONDS : PAUSED_SEEK_SECONDS;
    if (Math.abs(element.currentTime - clamped) > tolerance) {
      element.currentTime = clamped;
    }
    if (playing) {
      if (element.paused && !element.ended) {
        void element.play().catch(() => {});
      }
    } else if (!element.paused) {
      element.pause();
    }
  }, [targetSeconds, playing, playbackRate]);

  function syncOnLoaded() {
    const element = videoRef.current;
    if (!element) return;
    element.playbackRate = playbackRate;
    element.currentTime = clampTime(element, targetSeconds);
    if (playing && !element.ended) {
      void element.play().catch(() => {});
    }
  }

  return (
    <video
      ref={videoRef}
      className="edit-program-image"
      data-graphic={graphicId}
      src={mediaUrl(videoFileId)}
      poster={posterFileId ? mediaUrl(posterFileId) : undefined}
      muted
      playsInline
      preload="auto"
      style={style}
      onLoadedMetadata={syncOnLoaded}
    />
  );
}
