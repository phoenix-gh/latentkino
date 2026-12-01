/**
 * 截取参考音频：导入文件和从视频截取共用。来源已由 voices.prepare 准备成媒体文件，
 * 这里只负责选出起止时间、试听选区，确认后交给调用方生成音色版本。
 * 建议时长 5–30 秒；超出只提示，不阻止保存。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { AlertTriangle, Pause, Play } from 'lucide-react';
import { Button, Modal, mediaUrl } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { VoiceWaveform, formatVoiceDuration } from './VoiceWaveform';
import { clipTotalSeconds } from './voice-clip-range';

export interface VoiceClipSource {
  fileId: string;
  durationSeconds: number;
  /** 视频来源同时显示画面，便于确认是谁在说话。 */
  isVideo: boolean;
}

export interface VoiceClipRange {
  startSeconds: number;
  endSeconds: number;
}

const RECOMMENDED_MIN_SECONDS = 5;
const RECOMMENDED_MAX_SECONDS = 30;

function roundTenth(value: number) {
  return Math.round(value * 10) / 10;
}

export function VoiceClipDialog({
  source,
  title,
  recommendRange = true,
  onConfirm,
  onClose,
}: {
  source: VoiceClipSource;
  /** 弹窗标题；音色默认「截取参考音频」，BGM/音效传入「截取音频」。 */
  title?: string;
  /** 音色需要 5–30 秒参考建议；BGM 与音效不限制推荐时长。 */
  recommendRange?: boolean;
  onConfirm: (range: VoiceClipRange) => Promise<void>;
  onClose: () => void;
}) {
  const totalSeconds = clipTotalSeconds(source.durationSeconds);
  const [startSeconds, setStartSeconds] = useState(0);
  const [endSeconds, setEndSeconds] = useState(() =>
    recommendRange ? Math.min(totalSeconds, RECOMMENDED_MAX_SECONDS) : totalSeconds,
  );
  const [playing, setPlaying] = useState(false);
  const [saving, setSaving] = useState(false);
  const mediaElement = useRef<HTMLMediaElement | null>(null);

  const clipSeconds = roundTenth(endSeconds - startSeconds);
  const rangeValid = startSeconds >= 0 && endSeconds > startSeconds && endSeconds <= totalSeconds;
  const outsideRecommendation =
    recommendRange &&
    rangeValid &&
    (clipSeconds < RECOMMENDED_MIN_SECONDS || clipSeconds > RECOMMENDED_MAX_SECONDS);
  const selection = totalSeconds
    ? { start: startSeconds / totalSeconds, end: endSeconds / totalSeconds }
    : undefined;

  // 播放到选区终点自动停止，只试听要截取的部分。
  useEffect(() => {
    const element = mediaElement.current;
    if (!element) return;
    function stopAtEnd() {
      if (element && element.currentTime >= endSeconds) {
        element.pause();
        setPlaying(false);
      }
    }
    element.addEventListener('timeupdate', stopAtEnd);
    return () => element.removeEventListener('timeupdate', stopAtEnd);
  }, [endSeconds]);

  function togglePreview() {
    const element = mediaElement.current;
    if (!element) return;
    if (playing) {
      element.pause();
      setPlaying(false);
      return;
    }
    element.currentTime = startSeconds;
    void element.play();
    setPlaying(true);
  }

  function updateStart(value: number) {
    if (Number.isFinite(value)) setStartSeconds(Math.max(0, roundTenth(value)));
  }

  function updateEnd(value: number) {
    if (Number.isFinite(value)) setEndSeconds(roundTenth(value));
  }

  async function confirm() {
    setSaving(true);
    try {
      await onConfirm({ startSeconds, endSeconds });
    } finally {
      setSaving(false);
    }
  }

  return (
    <Modal title={title ?? uiText('截取参考音频')} wide onClose={onClose}>
      <div className="voice-clip-dialog">
        {source.isVideo ? (
          <video
            ref={(element) => {
              mediaElement.current = element;
            }}
            className="voice-clip-video"
            src={mediaUrl(source.fileId)}
            onPause={() => setPlaying(false)}
          />
        ) : (
          <audio
            ref={(element) => {
              mediaElement.current = element;
            }}
            src={mediaUrl(source.fileId)}
            onPause={() => setPlaying(false)}
          />
        )}
        <VoiceWaveform
          fileId={source.fileId}
          className="voice-clip-waveform"
          selection={selection}
        />
        <div className="voice-clip-sliders">
          <input
            type="range"
            aria-label={uiText('起点滑块')}
            min={0}
            max={totalSeconds}
            step={0.1}
            value={startSeconds}
            onChange={(event) => updateStart(Number(event.target.value))}
          />
          <input
            type="range"
            aria-label={uiText('终点滑块')}
            min={0}
            max={totalSeconds}
            step={0.1}
            value={endSeconds}
            onChange={(event) => updateEnd(Number(event.target.value))}
          />
        </div>
        <div className="voice-clip-fields">
          <label>
            {uiText('起点（秒）')}
            <Input
              type="number"
              aria-label={uiText('起点（秒）')}
              min={0}
              max={totalSeconds}
              step={0.1}
              value={startSeconds}
              onChange={(event) => updateStart(Number(event.target.value))}
            />
          </label>
          <label>
            {uiText('终点（秒）')}
            <Input
              type="number"
              aria-label={uiText('终点（秒）')}
              min={0}
              max={totalSeconds}
              step={0.1}
              value={endSeconds}
              onChange={(event) => updateEnd(Number(event.target.value))}
            />
          </label>
          <span className="voice-clip-length">
            {uiText(
              '选区 {0} / 总长 {1}',
              formatVoiceDuration(clipSeconds),
              formatVoiceDuration(totalSeconds),
            )}
          </span>
        </div>
        <div className="voice-clip-actions">
          <Button onClick={togglePreview} disabled={!rangeValid}>
            {playing ? <Pause size={16} /> : <Play size={16} />}
            {playing ? uiText('停止试听') : uiText('试听选区')}
          </Button>
          <span className="voice-clip-confirm">
            {outsideRecommendation && (
              <span
                className="voice-clip-warning"
                role="img"
                aria-label={uiText('时长超出建议')}
                title={uiText(
                  '建议截取 {0}–{1} 秒干净的单人说话片段，当前 {2} 秒。',
                  RECOMMENDED_MIN_SECONDS,
                  RECOMMENDED_MAX_SECONDS,
                  clipSeconds,
                )}
              >
                <AlertTriangle size={16} />
              </span>
            )}
            <Button primary disabled={!rangeValid || saving} onClick={() => void confirm()}>
              {saving ? uiText('处理中…') : uiText('确认截取')}
            </Button>
          </span>
        </div>
      </div>
    </Modal>
  );
}
