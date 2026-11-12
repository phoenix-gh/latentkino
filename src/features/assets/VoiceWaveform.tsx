/**
 * 音色波形：用 media.waveform 的峰值画竖条，供音色卡片缩略图和截取弹窗使用。
 * selection 给出时，选区外的竖条变淡，表示不会被截取。
 */
import { useEffect, useState } from 'react';
import { unwrap } from '../../renderer/ui';

interface WaveformData {
  peaksPerSecond: number;
  peaks: number[];
}

// 每个媒体文件只请求一次；失败的请求移出缓存，下次重新生成。
const waveformRequests = new Map<string, Promise<WaveformData>>();

function requestWaveform(fileId: string) {
  let pending = waveformRequests.get(fileId);
  if (!pending) {
    pending = unwrap(window.studio.media.waveform({ fileId }));
    pending.catch(() => waveformRequests.delete(fileId));
    waveformRequests.set(fileId, pending);
  }
  return pending;
}

/** 波形最多画这么多根竖条，长音频按区间取最大值合并。 */
const MAX_BARS = 160;

function barHeights(peaks: number[]): number[] {
  if (peaks.length <= MAX_BARS) return peaks;
  const bucketSize = peaks.length / MAX_BARS;
  const heights: number[] = [];
  for (let bar = 0; bar < MAX_BARS; bar += 1) {
    const start = Math.floor(bar * bucketSize);
    const end = Math.max(start + 1, Math.floor((bar + 1) * bucketSize));
    heights.push(Math.max(...peaks.slice(start, end)));
  }
  return heights;
}

export function VoiceWaveform({
  fileId,
  className,
  selection,
}: {
  fileId: string;
  className?: string;
  /** 选区占总时长的比例，0–1。 */
  selection?: { start: number; end: number };
}) {
  const [heights, setHeights] = useState<number[]>([]);
  useEffect(() => {
    let cancelled = false;
    void requestWaveform(fileId)
      .then((waveform) => {
        if (!cancelled) setHeights(barHeights(waveform.peaks));
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [fileId]);
  const barWidth = heights.length ? 100 / heights.length : 0;
  return (
    <svg
      className={['voice-waveform', className].filter(Boolean).join(' ')}
      viewBox="0 0 100 40"
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {heights.map((height, index) => {
        const position = (index + 0.5) / heights.length;
        const outside = selection && (position < selection.start || position > selection.end);
        const barHeight = Math.max(1, height * 38);
        return (
          <rect
            key={index}
            x={index * barWidth + barWidth * 0.15}
            y={20 - barHeight / 2}
            width={barWidth * 0.7}
            height={barHeight}
            className={outside ? 'voice-waveform-bar is-outside' : 'voice-waveform-bar'}
          />
        );
      })}
    </svg>
  );
}

/** 时长显示为 m:ss，例如 0:05。 */
export function formatVoiceDuration(seconds: number | undefined): string {
  if (seconds === undefined || !Number.isFinite(seconds)) return '--:--';
  const rounded = Math.round(seconds);
  const minutes = Math.floor(rounded / 60);
  const rest = rounded % 60;
  return `${minutes}:${String(rest).padStart(2, '0')}`;
}
