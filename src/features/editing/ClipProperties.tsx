import { ArrowLeft, ArrowRight, Volume2 } from 'lucide-react';
import { NativeSelect } from '../../components/ui/native-select';
import { Button } from '../../renderer/ui';
import { PropertyFact, PropertySection, SecondsField } from './PropertyFields';
import { sourceLabel } from './source-library';
import { isOverlayTrack, isVideoTrack, type EditClip, type EditSource } from './types';

const seconds = (us: number) => `${(us / 1e6).toFixed(2)} 秒`;

/**
 * 属性面板里的素材片段：素材区间（入点、出点）、在时间轴上的位置、声音，V1 片段还可前后调换。
 * 字段校验在这里做，不合法的输入恢复原值；V1 的开始时间由前面片段的长度决定，只读。
 */
export function ClipProperties({
  clip,
  source,
  busy,
  isFirstMain,
  isLastMain,
  onPatch,
  onMove,
}: {
  /** 已按时间轴排好位置的片段（startUs 有效）。 */
  clip: EditClip;
  source: EditSource;
  busy: boolean;
  isFirstMain: boolean;
  isLastMain: boolean;
  onPatch: (patch: Partial<EditClip>) => void;
  onMove: (direction: number) => void;
}) {
  const video = isVideoTrack(clip.track);
  const lengthUs = clip.outUs - clip.inUs;
  const positionLabel = video && !isOverlayTrack(clip.track) ? '时间轴位置' : '开始时间（秒）';

  return (
    <>
      <p className="edit-property-name" title={sourceLabel(source)}>
        {sourceLabel(source)}
      </p>
      <PropertySection title="素材区间">
        <div className="edit-property-grid">
          <SecondsField
            label="入点（秒）"
            ariaLabel="素材入点（秒）"
            valueUs={clip.inUs}
            disabled={busy}
            onCommit={(inUs) => {
              if (inUs >= clip.outUs) return false;
              onPatch({ inUs });
            }}
          />
          <SecondsField
            label="出点（秒）"
            ariaLabel="素材出点（秒）"
            valueUs={clip.outUs}
            disabled={busy}
            onCommit={(outUs) => {
              if (outUs <= clip.inUs || outUs > source.durationUs) return false;
              onPatch({ outUs });
            }}
          />
        </div>
        <PropertyFact label="片段时长" value={seconds(lengthUs)} />
      </PropertySection>
      <PropertySection title="时间轴">
        {video && !isOverlayTrack(clip.track) ? (
          <PropertyFact
            label={positionLabel}
            value={`${(clip.startUs / 1e6).toFixed(2)} – ${((clip.startUs + lengthUs) / 1e6).toFixed(2)} 秒`}
          />
        ) : (
          <>
            <SecondsField
              label={positionLabel}
              ariaLabel={video ? '上层片段开始时间（秒）' : '音频开始时间（秒）'}
              valueUs={clip.startUs}
              disabled={busy}
              onCommit={(startUs) => onPatch({ startUs })}
            />
            <PropertyFact label="结束时间" value={seconds(clip.startUs + lengthUs)} />
          </>
        )}
        {clip.track === 'video' && (
          <div className="edit-property-actions">
            <Button small disabled={busy || isFirstMain} onClick={() => onMove(-1)}>
              <ArrowLeft size={14} />
              前移
            </Button>
            <Button small disabled={busy || isLastMain} onClick={() => onMove(1)}>
              后移
              <ArrowRight size={14} />
            </Button>
          </div>
        )}
      </PropertySection>
      <PropertySection title="声音">
        {!video && (
          <label className="edit-property-field">
            <span>音轨</span>
            <NativeSelect
              aria-label="音轨"
              disabled={busy}
              value={clip.track}
              onChange={(event) => onPatch({ track: event.target.value as 'music' | 'sfx' })}
            >
              <option value="music">配乐</option>
              <option value="sfx">音效</option>
            </NativeSelect>
          </label>
        )}
        <label className="edit-property-field">
          <span className="edit-property-volume">
            <Volume2 size={14} />
            音量
            <strong>{Math.round(clip.volume * 100)}%</strong>
          </span>
          <input
            aria-label="片段音量"
            type="range"
            min={0}
            max={2}
            step={0.05}
            disabled={busy}
            value={clip.volume}
            onChange={(event) => onPatch({ volume: Number(event.target.value) })}
          />
        </label>
      </PropertySection>
    </>
  );
}
