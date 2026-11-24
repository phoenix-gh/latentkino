// 素材监视器：直接播放单个原始素材（不经过成片渲染），标记入点和出点后
// 把这段区间插入到时间轴，或替换时间轴上选中的视频片段。
// 画面下方是控制区：进度条（选区带可拖动的入出点把手、区间里写选区长度），
// 下面一行左边入出点、中间播放、右边替换和插入。
// 入出点按输出帧率对齐，和视频轨的量化规则一致；保存时服务端仍会再次量化校验。
import { uiText } from '../../renderer/i18n/text';
import React, { useEffect, useRef, useState } from 'react';
import {
  ArrowRightToLine,
  ArrowLeftToLine,
  ListPlus,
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

  // I / O 设入出点，空格播放或暂停素材（素材监视器打开时成片的空格播放不生效）。
  // 输入框里打字时不拦截；焦点在按钮上时空格交给按钮自己。
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      const target = event.target as HTMLElement | null;
      if (target?.closest('input,textarea,select,[contenteditable=true]')) return;
      if (event.ctrlKey || event.metaKey || event.altKey) return;
      const key = event.key.toLowerCase();
      if (event.key === ' ' && !target?.closest('button')) {
        event.preventDefault();
        togglePlay();
      } else if (key === 'i') {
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

  // 拖动入点、出点把手：入点不越过出点前一帧，出点不早于入点后一帧。
  function moveIn(us: number) {
    setInUs(Math.min(snapToFrame(us), snapToFrame(outUs - frameUs)));
  }

  function moveOut(us: number) {
    setOutUs(Math.max(snapToFrame(us), snapToFrame(inUs + frameUs)));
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

  // 指针在进度条上的位置换算成素材时间（微秒，尚未对齐到帧）。
  function pointerUs(event: React.PointerEvent) {
    const bar = scrubber.current;
    if (!bar) return currentUs;
    const box = bar.getBoundingClientRect();
    return Math.max(0, Math.min(1, (event.clientX - box.left) / box.width)) * durationUs;
  }

  function currentRange(): ClipRange {
    return { sourceId: source.id, inUs, outUs };
  }

  const percent = (us: number) => `${(us / durationUs) * 100}%`;

  // 入点、出点把手：可以拖动，也可以聚焦后用方向键逐帧移动。
  function renderHandle(edge: 'in' | 'out') {
    const valueUs = edge === 'in' ? inUs : outUs;
    const move = edge === 'in' ? moveIn : moveOut;
    return (
      <span
        className={`edit-source-handle ${edge}`}
        role="slider"
        aria-label={edge === 'in' ? uiText('入点位置') : uiText('出点位置')}
        aria-valuemin={0}
        aria-valuemax={durationUs / 1e6}
        aria-valuenow={valueUs / 1e6}
        aria-valuetext={formatMonitorTime(valueUs / 1e6)}
        tabIndex={0}
        style={{ left: percent(valueUs) }}
        onPointerDown={(event) => {
          event.stopPropagation();
          event.currentTarget.setPointerCapture(event.pointerId);
        }}
        onPointerMove={(event) => {
          if (event.currentTarget.hasPointerCapture(event.pointerId)) move(pointerUs(event));
        }}
        onKeyDown={(event) => {
          if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
          event.preventDefault();
          event.stopPropagation();
          move(valueUs + (event.key === 'ArrowLeft' ? -frameUs : frameUs));
        }}
      />
    );
  }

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
      <div className="edit-source-deck">
        <div
          ref={scrubber}
          className="edit-source-scrubber"
          role="slider"
          aria-label={uiText('素材播放位置')}
          aria-valuemin={0}
          aria-valuemax={durationUs / 1e6}
          aria-valuenow={currentUs / 1e6}
          aria-valuetext={formatMonitorTime(currentUs / 1e6)}
          tabIndex={0}
          onPointerDown={(event) => {
            event.currentTarget.setPointerCapture(event.pointerId);
            seek(pointerUs(event));
          }}
          onPointerMove={(event) => {
            if (event.currentTarget.hasPointerCapture(event.pointerId)) seek(pointerUs(event));
          }}
          onKeyDown={(event) => {
            if (event.key === 'ArrowLeft') seek(currentUs - frameUs);
            else if (event.key === 'ArrowRight') seek(currentUs + frameUs);
          }}
        >
          <span
            className="edit-source-range"
            title={uiText(
              '选区 {0} – {1}',
              formatMonitorTime(inUs / 1e6),
              formatMonitorTime(outUs / 1e6),
            )}
            style={{ left: percent(inUs), width: percent(Math.max(0, outUs - inUs)) }}
          >
            <span className="edit-source-range-length" aria-label={uiText('选区长度')}>
              {uiText('{0} 秒', selectionSeconds.toFixed(2))}
            </span>
          </span>
          {renderHandle('in')}
          {renderHandle('out')}
          <span className="edit-source-playhead" style={{ left: percent(currentUs) }} />
        </div>

        <div className="edit-source-controls">
          <div className="edit-source-marks" role="group" aria-label={uiText('入点和出点')}>
            <button
              type="button"
              className="edit-source-mark"
              title={uiText('把播放头位置设为入点（I）')}
              onClick={markIn}
            >
              <ArrowRightToLine size={14} aria-hidden="true" />
              <span>{uiText('入点')}</span>
              <time aria-label={uiText('入点时间')}>{formatMonitorTime(inUs / 1e6)}</time>
            </button>
            <button
              type="button"
              className="edit-source-mark"
              title={uiText('把播放头位置设为出点（O）')}
              onClick={markOut}
            >
              <ArrowLeftToLine size={14} aria-hidden="true" />
              <span>{uiText('出点')}</span>
              <time aria-label={uiText('出点时间')}>{formatMonitorTime(outUs / 1e6)}</time>
            </button>
          </div>

          <div className="edit-source-transport">
            <button
              type="button"
              className="edit-source-step"
              aria-label={uiText('素材上一帧')}
              title={uiText('上一帧（←）')}
              onClick={() => seek(currentUs - frameUs)}
            >
              <SkipBack size={15} />
            </button>
            <button
              type="button"
              className="edit-source-play"
              aria-label={playing ? uiText('暂停素材') : uiText('播放素材')}
              title={playing ? uiText('暂停（空格）') : uiText('播放（空格）')}
              onClick={togglePlay}
            >
              {playing ? <Pause size={16} /> : <Play size={16} />}
            </button>
            <button
              type="button"
              className="edit-source-step"
              aria-label={uiText('素材下一帧')}
              title={uiText('下一帧（→）')}
              onClick={() => seek(currentUs + frameUs)}
            >
              <SkipForward size={15} />
            </button>
            <span className="edit-source-clock">
              {formatMonitorTime(currentUs / 1e6)}
              <span> / {formatMonitorTime(durationUs / 1e6)}</span>
            </span>
          </div>

          <div className="edit-source-actions">
            <Button
              small
              disabled={busy || !canReplace || !rangeValid}
              title={
                canReplace
                  ? uiText('用这段替换时间轴上选中的视频片段')
                  : uiText('先在时间轴上选中一个视频片段')
              }
              onClick={() => onReplace(currentRange())}
            >
              <Replace size={14} />
              {uiText('替换选中片段')}
            </Button>
            <Button
              small
              primary
              disabled={busy || !rangeValid}
              title={uiText('插入到选中片段之后；未选中时追加到视频轨末尾')}
              aria-label={uiText('插入到时间轴：{0}', uiText(sourceLabel(source)))}
              onClick={() => onInsert(currentRange())}
            >
              <ListPlus size={14} />
              {uiText('插入到时间轴')}
            </Button>
          </div>
        </div>
      </div>
    </div>
  );
}
