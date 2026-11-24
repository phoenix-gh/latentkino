import { uiText } from '../../renderer/i18n/text';
import { PercentField, PropertySection } from './PropertyFields';
import { ColorPicker, SliderField } from './GraphicProperties';
import type { EditSubtitle } from './subtitles';
import {
  MIN_SUBTITLE_BACKGROUND_OPACITY,
  MIN_SUBTITLE_WIDTH,
  SUBTITLE_BACKGROUNDS,
  SUBTITLE_TEXT_COLORS,
  normalizeSubtitleStyle,
  resolveSubtitleStyle,
  type SubtitleStyle,
  type SubtitleStyleScope,
} from './subtitle-style';

// 单条字幕覆盖了哪些项，用于提示“这条不随默认变化”。
const STYLE_FIELD_LABELS: Record<keyof SubtitleStyle, string> = {
  maxWidth: '最大宽度',
  positionX: '水平位置',
  positionY: '垂直位置',
  color: '文字颜色',
  background: '背景',
  backgroundOpacity: '背景不透明度',
  backgroundRadius: '背景圆角',
};

/**
 * 字幕外观：最大宽度、文字颜色、背景和背景不透明度。
 * 默认设置应用于所选轨道；「只改这条」覆盖其中的对应项。已有单独设置的字幕优先打开该范围。
 */
export function SubtitleStyleFields({
  subtitle,
  trackDefault,
  bilingual,
  busy,
  scope,
  onScopeChange,
  onStyleChange,
}: {
  subtitle: EditSubtitle;
  trackDefault?: SubtitleStyle;
  bilingual: boolean;
  busy: boolean;
  scope: SubtitleStyleScope;
  onScopeChange: (scope: SubtitleStyleScope) => void;
  onStyleChange: (style: SubtitleStyle | undefined) => void;
}) {
  const own = normalizeSubtitleStyle(subtitle.style);
  const editable = scope === 'track' ? trackDefault : own;
  const look = resolveSubtitleStyle(trackDefault, scope === 'subtitle' ? own : undefined);
  const overridden = Object.keys(own ?? {}) as (keyof SubtitleStyle)[];
  const hasBackground = look.background !== 'none';

  // 把改动写到当前轨道或选中的这一句。
  function patch(change: SubtitleStyle) {
    onStyleChange(normalizeSubtitleStyle({ ...editable, ...change }));
  }

  return (
    <div className="graphic-background subtitle-style">
      <div className="graphic-segments" role="radiogroup" aria-label={uiText('字幕样式范围')}>
        <button
          type="button"
          role="radio"
          aria-checked={scope === 'track'}
          disabled={busy}
          onClick={() => onScopeChange('track')}
        >
          {bilingual ? uiText('本轨默认') : uiText('本视频默认')}
        </button>
        <button
          type="button"
          role="radio"
          aria-checked={scope === 'subtitle'}
          disabled={busy}
          onClick={() => onScopeChange('subtitle')}
        >
          {uiText('只改这条')}
        </button>
      </div>
      {scope === 'track' && overridden.length > 0 && (
        <span className="graphic-background-hint">
          {uiText(
            '这条字幕单独设置了{0}，这些项不随默认变化。',
            overridden.map((field) => uiText(STYLE_FIELD_LABELS[field])).join('、'),
          )}
        </span>
      )}

      <PropertySection title={uiText('字幕位置')}>
        <div
          className="edit-property-grid"
          title={uiText('相对于成片画布的水平中心和文字下沿，可在预览中拖动选中的字幕。')}
        >
          <PercentField
            label={uiText('水平位置（%）')}
            value={look.positionX}
            min={0}
            max={100}
            disabled={busy}
            onChange={(positionX) => patch({ positionX })}
            onClear={() => patch({ positionX: undefined })}
          />
          <PercentField
            label={uiText('垂直位置（%）')}
            value={look.positionY}
            min={0}
            max={100}
            disabled={busy}
            onChange={(positionY) => patch({ positionY })}
            onClear={() => patch({ positionY: undefined })}
          />
        </div>
        <button
          type="button"
          className="graphic-text-auto"
          disabled={
            busy || (editable?.positionX === undefined && editable?.positionY === undefined)
          }
          onClick={() => patch({ positionX: undefined, positionY: undefined })}
        >
          {uiText('重置位置')}
        </button>
      </PropertySection>
      <SliderField
        label={uiText('最大宽度')}
        ariaLabel={uiText('字幕最大宽度')}
        value={look.maxWidth}
        min={MIN_SUBTITLE_WIDTH}
        max={1}
        disabled={busy}
        format={(value) => uiText('画面的 {0}%', Math.round(value * 100))}
        onChange={(maxWidth) => patch({ maxWidth })}
      />

      <div className="graphic-background-row">
        <span className="graphic-background-label">{uiText('文字')}</span>
        <div className="graphic-swatches" role="radiogroup" aria-label={uiText('字幕颜色')}>
          {SUBTITLE_TEXT_COLORS.map((color) => (
            <button
              key={color.value}
              type="button"
              role="radio"
              aria-checked={look.color === color.value}
              aria-label={uiText(color.label)}
              title={uiText(color.label)}
              disabled={busy}
              style={{ background: color.value }}
              onClick={() => patch({ color: color.value })}
            />
          ))}
          <ColorPicker
            className={`graphic-swatch-custom ${isCustom(look.color, SUBTITLE_TEXT_COLORS) ? 'picked' : ''}`}
            role="radio"
            checked={isCustom(look.color, SUBTITLE_TEXT_COLORS)}
            label={uiText('自定义字幕颜色')}
            value={look.color}
            disabled={busy}
            style={
              isCustom(look.color, SUBTITLE_TEXT_COLORS) ? { background: look.color } : undefined
            }
            onPick={(color) => patch({ color })}
          />
        </div>
      </div>

      <div className="graphic-background-row">
        <span className="graphic-background-label">{uiText('背景')}</span>
        <div className="graphic-swatches" role="radiogroup" aria-label={uiText('字幕背景')}>
          <button
            type="button"
            role="radio"
            className="subtitle-swatch-none"
            aria-checked={!hasBackground}
            aria-label={uiText('无背景')}
            title={uiText('无背景')}
            disabled={busy}
            onClick={() => patch({ background: 'none' })}
          />
          {SUBTITLE_BACKGROUNDS.map((color) => (
            <button
              key={color.value}
              type="button"
              role="radio"
              aria-checked={look.background === color.value}
              aria-label={uiText(color.label)}
              title={uiText(color.label)}
              disabled={busy}
              style={{ background: color.value }}
              onClick={() => patch({ background: color.value })}
            />
          ))}
          <ColorPicker
            className={`graphic-swatch-custom ${hasBackground && isCustom(look.background, SUBTITLE_BACKGROUNDS) ? 'picked' : ''}`}
            role="radio"
            checked={hasBackground && isCustom(look.background, SUBTITLE_BACKGROUNDS)}
            label={uiText('自定义字幕背景颜色')}
            value={hasBackground ? look.background : '#000000'}
            disabled={busy}
            style={
              hasBackground && isCustom(look.background, SUBTITLE_BACKGROUNDS)
                ? { background: look.background }
                : undefined
            }
            onPick={(background) => patch({ background })}
          />
        </div>
      </div>
      {hasBackground && (
        <SliderField
          label={uiText('背景不透明度')}
          ariaLabel={uiText('字幕背景不透明度')}
          value={look.backgroundOpacity}
          min={MIN_SUBTITLE_BACKGROUND_OPACITY}
          max={1}
          disabled={busy}
          format={(value) => `${Math.round(value * 100)}%`}
          onChange={(backgroundOpacity) => patch({ backgroundOpacity })}
        />
      )}
      {hasBackground && (
        <SliderField
          label={uiText('背景圆角')}
          ariaLabel={uiText('字幕背景圆角')}
          value={look.backgroundRadius}
          min={0}
          max={1}
          disabled={busy}
          format={(value) =>
            value === 0
              ? uiText('直角')
              : value === 1
                ? uiText('两端半圆')
                : `${Math.round(value * 100)}%`
          }
          onChange={(backgroundRadius) => patch({ backgroundRadius })}
        />
      )}

      {scope === 'subtitle' && own && (
        <button
          type="button"
          className="graphic-text-auto"
          disabled={busy}
          onClick={() => onStyleChange(undefined)}
        >
          {bilingual ? uiText('恢复为本轨默认') : uiText('恢复为本视频默认')}
        </button>
      )}
    </div>
  );
}

function isCustom(color: string, presets: { value: string }[]) {
  return !presets.some((preset) => preset.value === color);
}
