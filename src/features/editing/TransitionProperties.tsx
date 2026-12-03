import { uiText } from '../../renderer/i18n/text';
import { Play } from 'lucide-react';
import { NativeSelect } from '../../components/ui/native-select';
import { SecondsField } from './PropertyFields';
import { MotionPropsSection, SliderField } from './GraphicProperties';
import type { GraphicMotion } from './graphic-motion';
import { listMotionPresets } from './motion-presets';
import {
  DEFAULT_SOUND_VOLUME,
  MAX_TRANSITION_US,
  MIN_TRANSITION_US,
  TRANSITION_DEFAULTS,
  TRANSITION_SOUNDS,
} from './transitions';
import type { EditTransition, TransitionSound, TransitionType } from './types';

const BUILTIN_TYPES: Exclude<TransitionType, 'motion'>[] = [
  'flash',
  'dip',
  'zoom',
  'dissolve',
  'slide',
  'wipe',
];
const SOUNDS = Object.keys(TRANSITION_SOUNDS) as TransitionSound[];
const TRANSITION_PRESETS = listMotionPresets('transition');

/**
 * 属性面板里的转场：类型（无即删除）、时长、音效与音量。
 * 转场作用在这个片段与下一个片段的接缝上，不改变片段位置和成片时长。
 */
export function TransitionProperties({
  transition,
  last,
  busy,
  soundUrls,
  onChange,
  onApplyMotionPreset,
  onChangeMotion,
}: {
  transition?: EditTransition;
  /** 是 V1 最后一个片段：转场作用在成片结尾。 */
  last: boolean;
  busy: boolean;
  soundUrls: Partial<Record<TransitionSound, string>>;
  onChange: (next: EditTransition | undefined) => void;
  /** 选择或切换内置动态过场预设（0ms 即时生效）。 */
  onApplyMotionPreset?: (presetId: string) => void;
  /** 动态过场参数修改（0ms 即时生效）。 */
  onChangeMotion?: (nextMotion: GraphicMotion) => void;
}) {
  function changeType(type: Exclude<TransitionType, 'motion'> | undefined) {
    if (!type) return onChange(undefined);
    if (transition?.type === type) return;
    // 换回内置转场时清理动态过场字段，保留音效设置。
    const { motion: _motion, posterFileId: _poster, ...rest } = transition ?? {};
    onChange({ ...rest, type, durationUs: TRANSITION_DEFAULTS[type].durationUs });
  }

  function changeSound(sound: TransitionSound | undefined) {
    if (!transition) return;
    const { sound: _previous, soundVolume: _volume, ...rest } = transition;
    onChange(
      sound
        ? { ...rest, sound, soundVolume: transition.soundVolume ?? DEFAULT_SOUND_VOLUME }
        : rest,
    );
  }

  function preview(sound: TransitionSound) {
    const url = soundUrls[sound];
    if (!url) return;
    const audio = new Audio(url);
    audio.volume = transition?.soundVolume ?? DEFAULT_SOUND_VOLUME;
    void audio.play().catch(() => {});
  }

  return (
    <div className="graphic-editor transition-editor">
      <p className="transition-hint">
        {last
          ? uiText('作用在成片结尾：画面淡出。')
          : uiText('作用在这个片段和下一个片段的接缝上，片段位置和成片时长不变。')}
      </p>
      <div
        className="graphic-segments transition-type-grid"
        role="radiogroup"
        aria-label={uiText('转场类型')}
      >
        <button
          type="button"
          role="radio"
          aria-checked={!transition}
          disabled={busy}
          onClick={() => changeType(undefined)}
        >
          {uiText('无')}
        </button>
        {BUILTIN_TYPES.map((type) => (
          <button
            key={type}
            type="button"
            role="radio"
            aria-checked={transition?.type === type}
            disabled={busy}
            onClick={() => changeType(type)}
          >
            {uiText(TRANSITION_DEFAULTS[type].label)}
          </button>
        ))}
        {(transition?.type === 'motion' || onApplyMotionPreset) && (
          <button
            type="button"
            role="radio"
            aria-checked={transition?.type === 'motion'}
            title={transition?.motion?.name ?? uiText(TRANSITION_DEFAULTS.motion.label)}
            disabled={busy}
            onClick={() => {
              if (transition?.type !== 'motion' && TRANSITION_PRESETS[0] && onApplyMotionPreset) {
                onApplyMotionPreset(TRANSITION_PRESETS[0].id);
              }
            }}
          >
            {uiText(TRANSITION_DEFAULTS.motion.label)}
          </button>
        )}
      </div>
      {transition?.type === 'motion' && onApplyMotionPreset && (
        <label className="edit-property-field">
          <span>{uiText('动效预设')}</span>
          <NativeSelect
            aria-label={uiText('动效预设')}
            disabled={busy}
            value={
              TRANSITION_PRESETS.find((preset) => preset.name === transition.motion?.name)?.id ?? ''
            }
            onChange={(event) => {
              if (event.target.value) onApplyMotionPreset(event.target.value);
            }}
          >
            {!TRANSITION_PRESETS.some((preset) => preset.name === transition.motion?.name) && (
              <option value="">{transition.motion?.name ?? uiText('自定义动效')}</option>
            )}
            {TRANSITION_PRESETS.map((preset) => (
              <option key={preset.id} value={preset.id}>
                {uiText(preset.name)}
              </option>
            ))}
          </NativeSelect>
        </label>
      )}
      {transition?.type === 'motion' &&
        transition.motion?.propSchema &&
        transition.motion.propSchema.length > 0 &&
        onChangeMotion && (
          <MotionPropsSection motion={transition.motion} busy={busy} onChange={onChangeMotion} />
        )}
      {transition && (
        <>
          <SecondsField
            label={uiText('时长')}
            ariaLabel={uiText('转场时长（秒）')}
            valueUs={transition.durationUs}
            disabled={busy}
            suffix={uiText('秒')}
            onCommit={(durationUs) =>
              onChange({
                ...transition,
                durationUs: Math.min(MAX_TRANSITION_US, Math.max(MIN_TRANSITION_US, durationUs)),
              })
            }
          />
          <div className="graphic-segments" role="radiogroup" aria-label={uiText('转场音效')}>
            <button
              type="button"
              role="radio"
              aria-checked={!transition.sound}
              disabled={busy}
              onClick={() => changeSound(undefined)}
            >
              {uiText('无音效')}
            </button>
            {SOUNDS.map((sound) => (
              <button
                key={sound}
                type="button"
                role="radio"
                aria-checked={transition.sound === sound}
                disabled={busy}
                onClick={() => changeSound(sound)}
              >
                {uiText(TRANSITION_SOUNDS[sound].label)}
              </button>
            ))}
          </div>
          {transition.sound && (
            <div className="transition-sound-row">
              <SliderField
                label={uiText('音效音量')}
                ariaLabel={uiText('转场音效音量')}
                value={transition.soundVolume ?? DEFAULT_SOUND_VOLUME}
                min={0}
                max={1}
                disabled={busy}
                format={(value) => `${Math.round(value * 100)}%`}
                onChange={(soundVolume) => onChange({ ...transition, soundVolume })}
              />
              <button
                type="button"
                className="transition-listen"
                disabled={!soundUrls[transition.sound]}
                onClick={() => preview(transition.sound!)}
              >
                <Play size={12} aria-hidden="true" />
                {uiText('试听')}
              </button>
            </div>
          )}
        </>
      )}
    </div>
  );
}
