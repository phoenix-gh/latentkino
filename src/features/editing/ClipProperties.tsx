import { uiText } from '../../renderer/i18n/text';
import { ArrowLeft, ArrowRight, Volume2 } from 'lucide-react';
import { NativeSelect } from '../../components/ui/native-select';
import { Button } from '../../renderer/ui';
import { PropertyFact, PropertySection, SecondsField } from './PropertyFields';
import { sourceLabel } from './source-library';
import {
  CLIP_SPEED_PRESETS,
  clipLengthUs,
  clipSpeed,
  isOverlayTrack,
  isVideoTrack,
  MAX_CLIP_SPEED,
  MIN_CLIP_SPEED,
  type EditClip,
  type EditSource,
} from './types';
import { MaskProperties } from './MaskProperties';
import { SliderField } from './GraphicProperties';

const seconds = (us: number) => uiText('{0} 秒', (us / 1e6).toFixed(2));
const speedLabel = (speed: number) => `${Number(speed.toFixed(2))}×`;

/**
 * 属性面板里的素材片段：素材区间（入点、出点）、速度、在时间轴上的位置、声音，V1 片段还可前后调换。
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
  const lengthUs = clipLengthUs(clip);
  const speed = clipSpeed(clip);
  const positionLabel =
    video && !isOverlayTrack(clip.track) ? uiText('时间轴位置') : uiText('开始时间（秒）');

  return (
    <>
      <p className="edit-property-name" title={uiText(sourceLabel(source))}>
        {uiText(sourceLabel(source))}
      </p>
      <PropertySection title={uiText('素材区间')}>
        <div className="edit-property-grid">
          <SecondsField
            label={uiText('入点（秒）')}
            ariaLabel={uiText('素材入点（秒）')}
            valueUs={clip.inUs}
            disabled={busy}
            onCommit={(inUs) => {
              if (inUs >= clip.outUs) return false;
              onPatch({ inUs });
            }}
          />
          <SecondsField
            label={uiText('出点（秒）')}
            ariaLabel={uiText('素材出点（秒）')}
            valueUs={clip.outUs}
            disabled={busy}
            onCommit={(outUs) => {
              if (outUs <= clip.inUs || outUs > source.durationUs) return false;
              onPatch({ outUs });
            }}
          />
        </div>
        <PropertyFact label={uiText('片段时长')} value={seconds(lengthUs)} />
      </PropertySection>
      <PropertySection title={uiText('速度')}>
        <ClipSpeed speed={speed} busy={busy} onChange={(next) => onPatch({ speed: next })} />
      </PropertySection>
      <PropertySection title={uiText('时间轴')}>
        {video && !isOverlayTrack(clip.track) ? (
          <PropertyFact
            label={positionLabel}
            value={uiText(
              '{0} – {1} 秒',
              (clip.startUs / 1e6).toFixed(2),
              ((clip.startUs + lengthUs) / 1e6).toFixed(2),
            )}
          />
        ) : (
          <>
            <SecondsField
              label={positionLabel}
              ariaLabel={video ? uiText('上层片段开始时间（秒）') : uiText('音频开始时间（秒）')}
              valueUs={clip.startUs}
              disabled={busy}
              onCommit={(startUs) => onPatch({ startUs })}
            />
            <PropertyFact label={uiText('结束时间')} value={seconds(clip.startUs + lengthUs)} />
          </>
        )}
        {clip.track === 'video' && (
          <div className="edit-property-actions">
            <Button small disabled={busy || isFirstMain} onClick={() => onMove(-1)}>
              <ArrowLeft size={14} />
              {uiText('前移')}
            </Button>
            <Button small disabled={busy || isLastMain} onClick={() => onMove(1)}>
              {uiText('后移')}
              <ArrowRight size={14} />
            </Button>
          </div>
        )}
      </PropertySection>
      {video && (
        <PropertySection title={uiText('遮罩')}>
          <MaskProperties
            mask={clip.mask}
            baseTrack={clip.track === 'video'}
            busy={busy}
            onChange={(mask) => onPatch({ mask })}
          />
        </PropertySection>
      )}
      <PropertySection title={uiText('声音')}>
        {!video && (
          <label className="edit-property-field">
            <span>{uiText('音轨')}</span>
            <NativeSelect
              aria-label={uiText('音轨')}
              disabled={busy}
              value={clip.track}
              onChange={(event) => onPatch({ track: event.target.value as 'music' | 'sfx' })}
            >
              <option value="music">{uiText('配乐')}</option>
              <option value="sfx">{uiText('音效')}</option>
            </NativeSelect>
          </label>
        )}
        <label className="edit-property-field">
          <span className="edit-property-volume">
            <Volume2 size={14} />
            {uiText('音量')}
            <strong>{Math.round(clip.volume * 100)}%</strong>
          </span>
          <input
            aria-label={uiText('片段音量')}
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

/**
 * 片段速度：常用倍速按钮加滑杆（0.25×–4×）。改速度不动素材区间，时间轴上的长度随之变化，
 * V1 后面的片段跟着前移或后移。1× 时不写速度字段，保持原数据形态。
 */
function ClipSpeed({
  speed,
  busy,
  onChange,
}: {
  speed: number;
  busy: boolean;
  onChange: (speed: number | undefined) => void;
}) {
  function choose(next: number) {
    const rounded = Math.round(next * 100) / 100;
    if (rounded === speed) return;
    onChange(rounded === 1 ? undefined : rounded);
  }
  return (
    <div className="graphic-editor">
      <div className="graphic-segments" role="radiogroup" aria-label={uiText('片段速度')}>
        {CLIP_SPEED_PRESETS.map((preset) => (
          <button
            key={preset}
            type="button"
            role="radio"
            aria-checked={speed === preset}
            disabled={busy}
            onClick={() => choose(preset)}
          >
            {uiText(speedLabel(preset))}
          </button>
        ))}
      </div>
      <SliderField
        label={uiText('自定义')}
        ariaLabel={uiText('片段速度')}
        value={speed}
        min={MIN_CLIP_SPEED}
        max={MAX_CLIP_SPEED}
        disabled={busy}
        format={speedLabel}
        onChange={choose}
      />
    </div>
  );
}
