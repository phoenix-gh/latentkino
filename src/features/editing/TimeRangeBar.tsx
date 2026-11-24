import { uiText } from '../../renderer/i18n/text';
import { Crosshair } from 'lucide-react';
import { SecondsField } from './PropertyFields';

/**
 * 属性面板里的显示时间条：开始 ──→ 结束 │ 时长，放在一个浅底圆角条里，图文和字幕共用。
 * 数字就是输入框；改时长时开始不动、结束跟着变；开始、结束可一键对齐到播放头。
 * 是否接受新的时间段由调用方判断（canUse），不接受时输入框恢复原值。
 */
export function TimeRangeBar({
  startUs,
  endUs,
  playheadUs,
  disabled,
  labelPrefix,
  hint,
  canUse,
  onChange,
}: {
  startUs: number;
  endUs: number;
  playheadUs?: number;
  disabled: boolean;
  /** 输入框无障碍名称的前缀，如“图文”“字幕”（“图文开始时间（秒）”）。 */
  labelPrefix: string;
  /** 悬停在时间条上时的补充说明。 */
  hint?: string;
  canUse: (range: { startUs: number; endUs: number }) => boolean;
  onChange: (range: { startUs: number; endUs: number }) => void;
}) {
  function commit(range: { startUs: number; endUs: number }) {
    if (!canUse(range)) return false;
    onChange(range);
    return true;
  }
  return (
    <div className="graphic-timing" role="group" aria-label={uiText('显示时间')} title={hint}>
      <TimeCell
        label={uiText('开始')}
        ariaLabel={uiText('{0}开始时间（秒）', labelPrefix)}
        valueUs={startUs}
        playheadUs={playheadUs}
        disabled={disabled}
        onCommit={(next) => commit({ startUs: next, endUs })}
      />
      <span className="graphic-timing-span" aria-hidden="true" />
      <TimeCell
        label={uiText('结束')}
        ariaLabel={uiText('{0}结束时间（秒）', labelPrefix)}
        valueUs={endUs}
        playheadUs={playheadUs}
        disabled={disabled}
        onCommit={(next) => commit({ startUs, endUs: next })}
      />
      <TimeCell
        className="length"
        label={uiText('时长')}
        ariaLabel={uiText('{0}显示时长（秒）', labelPrefix)}
        valueUs={endUs - startUs}
        suffix={uiText('秒')}
        disabled={disabled}
        onCommit={(length) => commit({ startUs, endUs: startUs + length })}
      />
    </div>
  );
}

/**
 * 时间条里的一格：数字本身就是输入框（平时不显示边框），标签在数字下面；
 * 开始、结束格带“设为播放头位置”按钮，把时间对齐到当前播放头（取到 0.01 秒）。
 */
function TimeCell({
  label,
  ariaLabel,
  valueUs,
  playheadUs,
  suffix,
  className = '',
  disabled,
  onCommit,
}: {
  label: string;
  ariaLabel: string;
  valueUs: number;
  playheadUs?: number;
  suffix?: string;
  className?: string;
  disabled: boolean;
  onCommit: (valueUs: number) => boolean;
}) {
  return (
    <div className={`graphic-time-cell ${className}`}>
      <SecondsField
        className="graphic-time-value"
        label=""
        suffix={suffix}
        ariaLabel={ariaLabel}
        valueUs={valueUs}
        disabled={disabled}
        onCommit={onCommit}
      />
      <span className="graphic-time-caption">
        {uiText(label)}
        {playheadUs !== undefined && (
          <button
            type="button"
            aria-label={uiText('{0}设为播放头位置', uiText(label))}
            title={uiText('设为播放头位置')}
            disabled={disabled}
            onClick={() => onCommit(Math.round(playheadUs / 10_000) * 10_000)}
          >
            <Crosshair size={11} aria-hidden="true" />
          </button>
        )}
      </span>
    </div>
  );
}
