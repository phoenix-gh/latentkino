import { uiText } from '../../renderer/i18n/text';
import { ColorPicker, SliderField } from './GraphicProperties';
import {
  MASK_BACKGROUNDS,
  MASK_DEFAULTS,
  MAX_FEATHER,
  maskBackground,
  MASK_SHAPES,
  normalizeMask,
  type ClipMask,
  type MaskShape,
} from './clip-mask';

const SHAPES = Object.keys(MASK_SHAPES) as MaskShape[];
const percent = (value: number) => `${Math.round(value * 100)}%`;

/**
 * 属性面板里的片段遮罩：形状（无即去掉遮罩）、位置、大小、羽化、圆角，V1 片段还有形状外的底色。
 * 位置也可以在节目监视器上直接拖动遮罩轮廓。
 */
export function MaskProperties({
  mask,
  baseTrack,
  busy,
  onChange,
}: {
  mask?: ClipMask;
  // V1 下面没有画面，形状外显示底色；上层轨道形状外露出下层画面，不显示底色设置。
  baseTrack: boolean;
  busy: boolean;
  onChange: (next: ClipMask | undefined) => void;
}) {
  function changeShape(shape: MaskShape | undefined) {
    if (!shape) return onChange(undefined);
    if (mask?.shape === shape) return;
    // 换形状时保留位置，其余用这个形状的默认值。
    const base = MASK_DEFAULTS[shape];
    onChange(
      normalizeMask(mask ? { ...base, centerX: mask.centerX, centerY: mask.centerY } : base),
    );
  }

  function patch(values: Partial<ClipMask>) {
    if (mask) onChange(normalizeMask({ ...mask, ...values }));
  }

  return (
    <div className="graphic-editor mask-editor">
      <div className="graphic-segments" role="radiogroup" aria-label={uiText('遮罩形状')}>
        <button
          type="button"
          role="radio"
          aria-checked={!mask}
          disabled={busy}
          onClick={() => changeShape(undefined)}
        >
          {uiText('无')}
        </button>
        {SHAPES.map((shape) => (
          <button
            key={shape}
            type="button"
            role="radio"
            aria-checked={mask?.shape === shape}
            disabled={busy}
            onClick={() => changeShape(shape)}
          >
            {uiText(MASK_SHAPES[shape].label)}
          </button>
        ))}
      </div>
      {mask && (
        <>
          <p className="mask-hint">
            {baseTrack
              ? uiText('形状外显示底色。可在监视器里拖动轮廓移动。')
              : uiText('形状外透明，露出下层画面。可在监视器里拖动轮廓移动。')}
          </p>
          {baseTrack && <MaskBackground mask={mask} busy={busy} onPick={patch} />}
          <SliderField
            label={uiText('水平位置')}
            ariaLabel={uiText('遮罩水平位置')}
            value={mask.centerX}
            min={0}
            max={1}
            disabled={busy}
            format={percent}
            onChange={(centerX) => patch({ centerX })}
          />
          <SliderField
            label={uiText('垂直位置')}
            ariaLabel={uiText('遮罩垂直位置')}
            value={mask.centerY}
            min={0}
            max={1}
            disabled={busy}
            format={percent}
            onChange={(centerY) => patch({ centerY })}
          />
          <SliderField
            label={mask.shape === 'circle' ? uiText('大小') : uiText('宽度')}
            ariaLabel={mask.shape === 'circle' ? uiText('遮罩大小') : uiText('遮罩宽度')}
            value={mask.width}
            min={0.02}
            max={1}
            disabled={busy}
            format={percent}
            onChange={(width) => patch({ width })}
          />
          {mask.shape !== 'circle' && (
            <SliderField
              label={uiText('高度')}
              ariaLabel={uiText('遮罩高度')}
              value={mask.height}
              min={0.02}
              max={1}
              disabled={busy}
              format={percent}
              onChange={(height) => patch({ height })}
            />
          )}
          <SliderField
            label={uiText('羽化')}
            ariaLabel={uiText('遮罩羽化')}
            value={mask.feather}
            min={0}
            max={MAX_FEATHER}
            disabled={busy}
            format={percent}
            onChange={(feather) => patch({ feather })}
          />
          {mask.shape === 'rounded' && (
            <SliderField
              label={uiText('圆角')}
              ariaLabel={uiText('遮罩圆角')}
              value={mask.radius ?? 0}
              min={0}
              max={0.5}
              disabled={busy}
              format={percent}
              onChange={(radius) => patch({ radius })}
            />
          )}
        </>
      )}
    </div>
  );
}

/** 形状外的底色：预设色块加自定义取色器。 */
function MaskBackground({
  mask,
  busy,
  onPick,
}: {
  mask: ClipMask;
  busy: boolean;
  onPick: (values: Partial<ClipMask>) => void;
}) {
  const background = maskBackground(mask);
  const isPreset = MASK_BACKGROUNDS.some((preset) => preset.value === background);
  return (
    <div className="graphic-background-row">
      <span className="graphic-background-label">{uiText('底色')}</span>
      <div className="graphic-swatches" role="radiogroup" aria-label={uiText('遮罩底色')}>
        {MASK_BACKGROUNDS.map((preset) => (
          <button
            key={preset.value}
            type="button"
            role="radio"
            aria-checked={background === preset.value}
            aria-label={uiText(preset.label)}
            title={uiText(preset.label)}
            disabled={busy}
            style={{ background: preset.value }}
            onClick={() => onPick({ background: preset.value })}
          />
        ))}
        <ColorPicker
          className={`graphic-swatch-custom ${isPreset ? '' : 'picked'}`}
          role="radio"
          checked={!isPreset}
          label={uiText('自定义遮罩底色')}
          value={background}
          disabled={busy}
          style={isPreset ? undefined : { background }}
          onPick={(color) => onPick({ background: color })}
        />
      </div>
    </div>
  );
}
