// 素材监视器：直接播放单个原始素材（不经过成片渲染），标记入点和出点后
// 把这段区间插入到时间轴，或替换时间轴上选中的视频片段。
// 入出点按输出帧率对齐，和视频轨的量化规则一致；保存时服务端仍会再次量化校验。
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRightToLine,
  ArrowLeftToLine,
  Pause,
  Play,
  Replace,
  SkipBack,
  SkipForward,
} from 'lucide-react';
import { Button } from '../../renderer/ui';
import { usePlayableUrl } from './ProgramMonitor';
import { sourceLabel, type ClipRange } from './source-library';
import type { EditSource } from './types';

interface Props {
  source: EditSource;
  fps: number;
  busy: boolean;
  // 时间轴上选中的是视频片段时才能替换。
  canReplace: boolean;
  onInsert: (range: ClipRange) => void;
  onReplace: (range: ClipRange) => void;
  // 打开时预设的入出点（如剪辑占位推荐的片段）；缺省用素材的默认区间。
  initialRange?: { inUs: number; outUs: number };
  // 入出点变化时回报，拖到剪辑占位块上时用这段。
  onRangeChange?: (range: ClipRange) => void;
}

export function formatMonitorTime(seconds: number) {
  const safeSeconds = Math.max(0, seconds);
  const minutes = String(Math.floor(safeSeconds / 60)).padStart(2, '0');
  const rest = (safeSeconds % 60).toFixed(2).padStart(5, '0');
  return `${minutes}:${rest}`;
}

export function SourceMonitor({
  source,
  fps,
  busy,
  canReplace,
  onInsert,
  onReplace,
  initialRange,
  onRangeChange,
}: Props) {
  const frameUs = 1e6 / fps;
  const durationUs = source.durationUs;
  const [currentUs, setCurrentUs] = useState(initialRange?.inUs ?? source.defaultInUs);
  const [playing, setPlaying] = useState(false);
  const [inUs, setInUs] = useState(initialRange?.inUs ?? source.defaultInUs);
  const [outUs, setOutUs] = useState(initialRange?.outUs ?? source.defaultOutUs);
  const player = useRef<HTMLVideoElement>(null);
  // 浏览器不支持的编码由 media.preview 转成代理文件后再播放。
  const playableUrl = usePlayableUrl(source.fileId);
  const scrubber = useRef<HTMLDivElement>(null);

  const rangeValid = outUs - inUs >= frameUs - 1;

  useEffect(() => {
    if (rangeValid) onRangeChange?.({ sourceId: source.id, inUs, outUs });
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [source.id, inUs, outUs, rangeValid]);
  const selectionSeconds = (outUs - inUs) / 1e6;

  // I / O 设入出点；输入框里打字时不拦截。
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if ((event.target as HTMLElement)?.closest('input,textarea,select,[contenteditable=true]'))
        return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'i') {
        event.preventDefault();
        markIn();
      } else if (key === 'o') {
        event.preventDefault();
        markOut();
      }
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  });

  function snapToFrame(us: number) {
    const snapped = Math.round(Math.round(us / frameUs) * frameUs);
    return Math.max(0, Math.min(durationUs, snapped));
  }

  function seek(us: number) {
    const target = snapToFrame(us);
    setCurrentUs(target);
    if (player.current) player.current.currentTime = target / 1e6;
  }

  function markIn() {
    const point = snapToFrame(currentUs);
    setInUs(point);
    // 入点越过出点时，出点挪到素材末尾，避免出现空选区。
    if (point >= outUs) setOutUs(durationUs);
  }

  function markOut() {
    const point = snapToFrame(currentUs);
    setOutUs(point);
    if (point <= inUs) setInUs(0);
  }

  function togglePlay() {
    const video = player.current;
    if (!video) return;
    if (playing) {
      video.pause();
      return;
    }
    if (video.currentTime * 1e6 >= durationUs - frameUs) video.currentTime = inUs / 1e6;
    void video.play().catch(() => {});
  }

  function seekFromPointer(event: React.PointerEvent<HTMLDivElement>) {
    const bar = scrubber.current;
    if (!bar) return;
    const box = bar.getBoundingClientRect();
    const ratio = Math.max(0, Math.min(1, (event.clientX - box.left) / box.width));
    seek(ratio * durationUs);
  }

  function currentRange(): ClipRange {
    return { sourceId: source.id, inUs, outUs };
  }

  const percent = (us: number) => `${(us / durationUs) * 100}%`;

  return (
    <div className="edit-source-monitor">
      <div className="edit-monitor">
        <video
          ref={player}
          src={playableUrl || undefined}
          preload="auto"
          onLoadedMetadata={() => {
            if (player.current) player.current.currentTime = currentUs / 1e6;
          }}
          onTimeUpdate={() => setCurrentUs(Math.round((player.current?.currentTime ?? 0) * 1e6))}
          onPlay={() => setPlaying(true)}
          onPause={() => setPlaying(false)}
          onEnded={() => setPlaying(false)}
        />
      </div>
      <div
        ref={scrubber}
        className="edit-source-scrubber"
        role="slider"
        aria-label="素材播放位置"
        aria-valuemin={0}
        aria-valuemax={durationUs / 1e6}
        aria-valuenow={currentUs / 1e6}
        tabIndex={0}
        onPointerDown={(event) => {
          event.currentTarget.setPointerCapture(event.pointerId);
          seekFromPointer(event);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) seekFromPointer(event);
        }}
        onKeyDown={(event) => {
          if (event.key === 'ArrowLeft') seek(currentUs - frameUs);
          else if (event.key === 'ArrowRight') seek(currentUs + frameUs);
        }}
      >
        <span
          className="edit-source-range"
          style={{ left: percent(inUs), width: percent(Math.max(0, outUs - inUs)) }}
        />
        <span className="edit-source-playhead" style={{ left: percent(currentUs) }} />
      </div>
      <div className="edit-transport edit-source-transport">
        <Button small aria-label="素材上一帧" onClick={() => seek(currentUs - frameUs)}>
          <SkipBack size={15} />
        </Button>
        <Button aria-label={playing ? '暂停素材' : '播放素材'} onClick={togglePlay}>
          {playing ? <Pause size={18} /> : <Play size={18} />}
        </Button>
        <Button small aria-label="素材下一帧" onClick={() => seek(currentUs + frameUs)}>
          <SkipForward size={15} />
        </Button>
        <span className="edit-time">
          {formatMonitorTime(currentUs / 1e6)} <span>/ {formatMonitorTime(durationUs / 1e6)}</span>
        </span>
      </div>
      <div className="edit-source-marks">
        <Button small title="设为入点（I）" onClick={markIn}>
          <ArrowRightToLine size={14} />
          入点
        </Button>
        <Button small title="设为出点（O）" onClick={markOut}>
          <ArrowLeftToLine size={14} />
          出点
        </Button>
        <span className="edit-source-selection" aria-label="素材选区">
          {formatMonitorTime(inUs / 1e6)} – {formatMonitorTime(outUs / 1e6)} ·{' '}
          {selectionSeconds.toFixed(2)} 秒
        </span>
        <Button
          small
          disabled={busy || !canReplace || !rangeValid}
          title={canReplace ? '用这段替换时间轴上选中的视频片段' : '先在时间轴上选中一个视频片段'}
          onClick={() => onReplace(currentRange())}
        >
          <Replace size={14} />
          替换选中片段
        </Button>
        <Button
          small
          primary
          disabled={busy || !rangeValid}
          title="插入到选中片段之后；未选中时追加到视频轨末尾"
          aria-label={`插入到时间轴：${sourceLabel(source)}`}
          onClick={() => onInsert(currentRange())}
        >
          插入到时间轴
        </Button>
      </div>
    </div>
  );
}
