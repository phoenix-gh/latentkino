// 时间轴片段的内容预览：视频片段铺一排缩略图（取自 media.filmstrip 的长条图），
// 音频片段画波形（media.waveform 的峰值）。只显示片段裁剪区间 [inUs, outUs) 对应的部分。
// 长条图或波形还没生成好、或生成失败时什么都不画，片段保持纯色。
import React, { useEffect, useLayoutEffect, useRef, useState } from 'react';
import { mediaUrl, unwrap } from '../../renderer/ui';
import { clipLengthUs, clipSourceUs, type EditClip, type EditSource } from './types';

interface Filmstrip {
  fileId: string;
  frameWidth: number;
  frameHeight: number;
  intervalUs: number;
  frames: number;
}

interface Waveform {
  peaksPerSecond: number;
  peaks: number[];
}

interface Props {
  clip: EditClip;
  source: EditSource;
  // 时间轴缩放：每秒对应的像素。
  pixelsPerSecond: number;
}

// 每个素材文件只请求一次；失败的请求移出缓存，下次重新生成。
const filmstrips = new Map<string, Promise<Filmstrip>>();
const waveforms = new Map<string, Promise<Waveform>>();

function cachedRequest<T>(
  cache: Map<string, Promise<T>>,
  fileId: string,
  request: () => Promise<T>,
) {
  let pending = cache.get(fileId);
  if (!pending) {
    pending = request();
    pending.catch(() => cache.delete(fileId));
    cache.set(fileId, pending);
  }
  return pending;
}

function useMediaData<T>(
  cache: Map<string, Promise<T>>,
  fileId: string,
  request: () => Promise<T>,
) {
  const [data, setData] = useState<T>();
  useEffect(() => {
    let cancelled = false;
    void cachedRequest(cache, fileId, request)
      .then((next) => {
        if (!cancelled) setData(next);
      })
      .catch(() => {});
    return () => {
      cancelled = true;
    };
  }, [fileId]);
  return data;
}

// 波形每根竖线大约占的像素，避免长音频画出成千上万条线。
const WAVEFORM_BAR_PIXELS = 3;

function VideoStrip({ clip, source, pixelsPerSecond }: Props) {
  const container = useRef<HTMLDivElement>(null);
  const [heightPx, setHeightPx] = useState(0);
  const strip = useMediaData(filmstrips, source.fileId, () =>
    unwrap(window.studio.media.filmstrip({ fileId: source.fileId })),
  );
  // 缩略图按片段实际高度等比缩放，需要先量出高度。
  useLayoutEffect(() => {
    setHeightPx(container.current?.clientHeight ?? 0);
  }, []);
  const widthPx = (clipLengthUs(clip) / 1e6) * pixelsPerSecond;
  const tiles: React.ReactNode[] = [];
  if (strip && heightPx > 0) {
    const tileWidth = strip.frameWidth * (heightPx / strip.frameHeight);
    const count = Math.max(1, Math.ceil(widthPx / tileWidth));
    for (let index = 0; index < count; index += 1) {
      // 每格显示它左边缘那一刻的画面。
      const tileUs = clipSourceUs(clip, ((index * tileWidth) / pixelsPerSecond) * 1e6);
      const frame = Math.min(strip.frames - 1, Math.floor(tileUs / strip.intervalUs));
      tiles.push(
        <div
          key={index}
          style={{
            left: index * tileWidth,
            width: tileWidth,
            backgroundImage: `url("${mediaUrl(strip.fileId)}")`,
            backgroundSize: `${strip.frames * tileWidth}px ${heightPx}px`,
            backgroundPosition: `${-frame * tileWidth}px 0`,
          }}
        />,
      );
    }
  }
  return (
    <div ref={container} className="edit-clip-filmstrip" aria-hidden="true">
      {tiles}
    </div>
  );
}

function AudioStrip({ clip, source, pixelsPerSecond }: Props) {
  const waveform = useMediaData(waveforms, source.fileId, () =>
    unwrap(window.studio.media.waveform({ fileId: source.fileId })),
  );
  if (!waveform || !waveform.peaks.length) return null;
  const first = Math.floor((clip.inUs / 1e6) * waveform.peaksPerSecond);
  const last = Math.min(
    waveform.peaks.length,
    Math.ceil((clip.outUs / 1e6) * waveform.peaksPerSecond),
  );
  const peaks = waveform.peaks.slice(first, last);
  if (!peaks.length) return null;
  const widthPx = (clipLengthUs(clip) / 1e6) * pixelsPerSecond;
  const barCount = Math.max(1, Math.min(peaks.length, Math.floor(widthPx / WAVEFORM_BAR_PIXELS)));
  const bars: number[] = [];
  for (let bar = 0; bar < barCount; bar += 1) {
    const start = Math.floor((bar * peaks.length) / barCount);
    const end = Math.max(start + 1, Math.floor(((bar + 1) * peaks.length) / barCount));
    bars.push(Math.max(...peaks.slice(start, end)));
  }
  return (
    <svg
      className="edit-clip-waveform"
      viewBox={`0 0 ${barCount} 100`}
      preserveAspectRatio="none"
      aria-hidden="true"
    >
      {bars.map((peak, index) => (
        <line
          key={index}
          x1={index + 0.5}
          x2={index + 0.5}
          y1={50 - Math.max(peak, 0.02) * 48}
          y2={50 + Math.max(peak, 0.02) * 48}
          vectorEffect="non-scaling-stroke"
        />
      ))}
    </svg>
  );
}

export function ClipStrip(props: Props) {
  return props.source.kind === 'video' ? <VideoStrip {...props} /> : <AudioStrip {...props} />;
}
