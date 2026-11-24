/** 双视频共用时间轴，以左侧为时钟校正右侧；缓冲和关闭时同时暂停，避免各自播放。 */
import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { Pause, Play, RotateCcw } from 'lucide-react';
import { Button, Modal, unwrap } from '../../renderer/ui';
import { NativeSelect } from '../../components/ui/native-select';
import type { ToolHistoryItem } from './types';

export function ToolVideoComparison({
  items,
  onClose,
  onNotice,
}: {
  items: [ToolHistoryItem, ToolHistoryItem];
  onClose: () => void;
  onNotice: (message: string) => void;
}) {
  const [sources, setSources] = useState<string[]>([]);
  const [durations, setDurations] = useState([0, 0]);
  const [position, setPosition] = useState(0);
  const [playing, setPlaying] = useState(false);
  const [failed, setFailed] = useState(false);
  const [speed, setSpeed] = useState('1');
  const [audioSource, setAudioSource] = useState('none');
  const leftRef = useRef<HTMLVideoElement>(null);
  const rightRef = useRef<HTMLVideoElement>(null);
  const wantsPlayback = useRef(false);
  const playSequence = useRef(0);
  const duration = Math.min(...durations);
  const ready = duration > 0 && !failed;

  useEffect(() => {
    let live = true;
    void Promise.all(
      items.map((item) => unwrap(window.studio.media.preview({ fileId: item.results[0].fileId }))),
    )
      .then((previews) => {
        if (live) setSources(previews.map((preview) => preview.url));
      })
      .catch((error) => {
        if (!live) return;
        setFailed(true);
        onNotice(error instanceof Error ? error.message : String(error));
      });
    return () => {
      live = false;
    };
  }, [items, onNotice]);

  useEffect(() => {
    const left = leftRef.current;
    const right = rightRef.current;
    return () => {
      wantsPlayback.current = false;
      playSequence.current++;
      for (const video of [left, right]) {
        if (!video) continue;
        video.pause();
        video.removeAttribute('src');
        video.load();
      }
    };
  }, []);

  useEffect(() => {
    for (const video of [leftRef.current, rightRef.current]) {
      if (video) video.playbackRate = Number(speed);
    }
  }, [speed, sources]);

  useEffect(() => {
    if (!playing) return;
    let frame = 0;
    function synchronize() {
      const left = leftRef.current;
      const right = rightRef.current;
      if (!left || !right || !wantsPlayback.current) return;
      if (left.currentTime >= duration || right.currentTime >= duration) {
        pause();
        seek(duration);
        return;
      }
      // 小偏差交给媒体时钟；只有明显漂移才 seek，避免不断打断解码。
      if (Math.abs(right.currentTime - left.currentTime) > 0.08)
        right.currentTime = left.currentTime;
      setPosition(left.currentTime);
      frame = requestAnimationFrame(synchronize);
    }
    frame = requestAnimationFrame(synchronize);
    return () => cancelAnimationFrame(frame);
  }, [playing, duration]);

  function pause() {
    wantsPlayback.current = false;
    playSequence.current++;
    leftRef.current?.pause();
    rightRef.current?.pause();
    setPlaying(false);
  }

  function seek(time: number) {
    const clamped = Math.max(0, Math.min(time, duration));
    for (const video of [leftRef.current, rightRef.current]) {
      if (video && video.readyState >= 1) video.currentTime = clamped;
    }
    setPosition(clamped);
  }

  async function play() {
    const left = leftRef.current;
    const right = rightRef.current;
    if (!ready || !left || !right) return;
    if (position >= duration - 0.01) seek(0);
    wantsPlayback.current = true;
    const sequence = ++playSequence.current;
    try {
      await Promise.all([left.play(), right.play()]);
      if (sequence === playSequence.current && wantsPlayback.current) setPlaying(true);
    } catch (error) {
      if (sequence !== playSequence.current) return;
      pause();
      onNotice(error instanceof Error ? error.message : uiText('无法同步播放视频。'));
    }
  }

  function handleWaiting() {
    // 一路缓冲就冻结另一路；两路可播后从同一位置继续。
    if (!wantsPlayback.current) return;
    playSequence.current++;
    leftRef.current?.pause();
    rightRef.current?.pause();
    setPlaying(false);
  }

  function handleCanPlay() {
    if (!wantsPlayback.current || !leftRef.current || !rightRef.current) return;
    if (!leftRef.current.paused && !rightRef.current.paused) return;
    if (leftRef.current.readyState >= 3 && rightRef.current.readyState >= 3) {
      if (Math.abs(leftRef.current.currentTime - rightRef.current.currentTime) > 0.01)
        seek(Math.min(leftRef.current.currentTime, rightRef.current.currentTime));
      void play();
    }
  }

  function handleError() {
    pause();
    setFailed(true);
    onNotice(uiText('对比视频无法读取，请检查生成文件是否仍存在。'));
  }

  return (
    <Modal title={uiText('视频同步对比')} wide onClose={onClose}>
      <div className="h3-video-comparison">
        <div className="h3-comparison-screens">
          {items.map((item, index) => (
            <section
              key={item.id}
              aria-label={index === 0 ? uiText('左侧视频') : uiText('右侧视频')}
            >
              <h3>
                {index === 0 ? uiText('视频 A') : uiText('视频 B')}{' '}
                <small>
                  {new Date(item.createdAt).toLocaleString(getInterfaceLanguage())} ·{' '}
                  {item.snapshot.videoSpec.resolution}
                </small>
              </h3>
              <video
                ref={index === 0 ? leftRef : rightRef}
                src={sources[index]}
                preload="auto"
                playsInline
                muted={audioSource !== String(index)}
                aria-label={index === 0 ? uiText('对比视频 A') : uiText('对比视频 B')}
                onLoadedMetadata={(event) => {
                  const seconds = event.currentTarget.duration;
                  if (!Number.isFinite(seconds) || seconds <= 0) {
                    handleError();
                    return;
                  }
                  setDurations((current) =>
                    current.map((value, currentIndex) =>
                      currentIndex === index ? seconds : value,
                    ),
                  );
                }}
                onWaiting={handleWaiting}
                onCanPlay={handleCanPlay}
                onEnded={() => {
                  pause();
                  seek(duration);
                }}
                onError={handleError}
              />
            </section>
          ))}
        </div>
        <div className="h3-comparison-controls">
          <Button
            disabled={!ready}
            onClick={() => (playing || wantsPlayback.current ? pause() : play())}
          >
            {playing ? <Pause size={16} /> : <Play size={16} />}
            {playing ? uiText('同步暂停') : uiText('同步播放')}
          </Button>
          <Button
            disabled={!ready}
            onClick={() => {
              pause();
              seek(0);
            }}
          >
            <RotateCcw size={16} />
            {uiText('回到开头')}
          </Button>
          <label>
            {uiText('倍速')}
            <NativeSelect
              aria-label={uiText('对比播放倍速')}
              value={speed}
              onChange={(event) => setSpeed(event.target.value)}
            >
              {['0.5', '1', '1.5', '2'].map((value) => (
                <option key={value} value={value}>
                  {value}×
                </option>
              ))}
            </NativeSelect>
          </label>
          <label>
            {uiText('声音')}
            <NativeSelect
              aria-label={uiText('对比声音来源')}
              value={audioSource}
              onChange={(event) => setAudioSource(event.target.value)}
            >
              <option value="none">{uiText('静音')}</option>
              <option value="0">{uiText('视频 A')}</option>
              <option value="1">{uiText('视频 B')}</option>
            </NativeSelect>
          </label>
        </div>
        <label className="h3-comparison-progress">
          <span>{uiText('{0} / {1} 秒', position.toFixed(2), duration.toFixed(2))}</span>
          <input
            type="range"
            aria-label={uiText('同步播放进度')}
            min={0}
            max={duration || 1}
            step={0.01}
            value={position}
            disabled={!ready}
            onChange={(event) => seek(Number(event.target.value))}
          />
        </label>
        <p className="muted">
          {failed
            ? uiText('视频读取失败，请关闭后重新选择。')
            : !ready
              ? uiText('正在读取两条视频…')
              : uiText('两侧共用时间轴，在较短视频结束处一起暂停。')}
        </p>
      </div>
    </Modal>
  );
}
