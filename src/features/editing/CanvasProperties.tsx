import { useEffect, useState } from 'react';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import { uiText } from '../../renderer/i18n/text';
import { Button } from '../../renderer/ui';
import type { VideoSpec } from '../../shared/domain';
import { PropertyFact, PropertySection } from './PropertyFields';
import {
  CANVAS_RATIOS,
  DEFAULT_CANVAS,
  MAX_CANVAS_SCALE,
  MIN_CANVAS_SCALE,
  defaultPlacement,
  outputFrame,
  videoRect,
  type OutputCanvas,
} from './output-canvas';

/** 百分比输入在离开或回车时提交一次，保留输入中间态和单步撤销。 */
function PercentField({
  label,
  value,
  min,
  max,
  disabled,
  onChange,
}: {
  label: string;
  value: number;
  min: number;
  max: number;
  disabled: boolean;
  onChange: (value: number) => void;
}) {
  const formatted = String(Math.round(value * 100));
  const [draft, setDraft] = useState(formatted);
  useEffect(() => setDraft(formatted), [formatted]);
  function commit() {
    const percent = Number(draft);
    if (!draft.trim() || !Number.isInteger(percent) || percent < min || percent > max) {
      setDraft(formatted);
      return;
    }
    setDraft(String(percent));
    if (percent !== Number(formatted)) onChange(percent / 100);
  }
  return (
    <label className="edit-property-field">
      <span>{label}</span>
      <Input
        type="number"
        min={min}
        max={max}
        step={1}
        disabled={disabled}
        aria-label={label}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        onBlur={commit}
        onKeyDown={(event) => {
          if (event.key === 'Enter') event.currentTarget.blur();
          if (event.key === 'Escape') setDraft(formatted);
        }}
      />
    </label>
  );
}

export function CanvasProperties({
  spec,
  canvas = DEFAULT_CANVAS,
  busy,
  onChange,
}: {
  spec: VideoSpec;
  canvas?: OutputCanvas;
  busy: boolean;
  onChange: (canvas: OutputCanvas) => void;
}) {
  const frame = outputFrame({ spec, canvas });
  const rect = videoRect(spec, frame, canvas);
  return (
    <>
      <PropertySection title={uiText('输出画幅')}>
        <NativeSelect
          autoFocus
          aria-label={uiText('输出画幅')}
          value={canvas.ratio}
          disabled={busy}
          onChange={(event) =>
            onChange({ ...canvas, ratio: event.target.value as OutputCanvas['ratio'] })
          }
        >
          {CANVAS_RATIOS.map((ratio) => (
            <option key={ratio} value={ratio}>
              {ratio === 'source' ? uiText('跟随制作画幅（{0}）', spec.aspectRatio) : ratio}
            </option>
          ))}
        </NativeSelect>
        <PropertyFact label="输出尺寸" value={`${frame.width} × ${frame.height}`} />
      </PropertySection>
      <PropertySection title={uiText('视频画面')}>
        <div className="edit-property-grid">
          <PercentField
            label={uiText('缩放（%）')}
            value={canvas.scale}
            min={MIN_CANVAS_SCALE * 100}
            max={MAX_CANVAS_SCALE * 100}
            disabled={busy}
            onChange={(scale) => onChange({ ...canvas, scale })}
          />
          <PercentField
            label={uiText('水平位置（%）')}
            value={canvas.x}
            min={0}
            max={100}
            disabled={busy || rect.width === frame.width}
            onChange={(x) => onChange({ ...canvas, x })}
          />
          <PercentField
            label={uiText('垂直位置（%）')}
            value={canvas.y}
            min={0}
            max={100}
            disabled={busy || rect.height === frame.height}
            onChange={(y) => onChange({ ...canvas, y })}
          />
        </div>
        <div className="edit-property-actions">
          <Button
            small
            disabled={busy || defaultPlacement(canvas)}
            onClick={() => onChange({ ...DEFAULT_CANVAS, ratio: canvas.ratio })}
          >
            {uiText('重置大小和位置')}
          </Button>
        </div>
      </PropertySection>
    </>
  );
}
