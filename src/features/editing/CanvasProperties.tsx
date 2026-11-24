import { NativeSelect } from '../../components/ui/native-select';
import { uiText } from '../../renderer/i18n/text';
import { Button } from '../../renderer/ui';
import type { VideoSpec } from '../../shared/domain';
import { PercentField, PropertyFact, PropertySection } from './PropertyFields';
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
