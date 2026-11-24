import { uiText } from '../../renderer/i18n/text';
import { useId } from 'react';
import { Button } from '../../components/ui/button';
import './aspect-ratio-selector.css';

const STANDARD_RATIOS = ['16:9', '9:16', '1:1', '4:3', '3:4'];

/** 保留视频已有的非标准比例；项目锁定时只展示选择，不允许覆盖。 */
export function AspectRatioSelector({
  label = uiText('画幅比例'),
  value,
  originalRatio,
  disabled,
  locked,
  onChange,
}: {
  label?: string;
  value: string;
  originalRatio: string;
  disabled?: boolean;
  locked?: boolean;
  onChange: (ratio: string) => void;
}) {
  const labelId = useId();
  const hintId = useId();
  const ratios = [...new Set([...STANDARD_RATIOS, originalRatio])];

  return (
    <section className="vs-ratio-section" aria-labelledby={labelId}>
      <div className="vs-field-heading">
        <span id={labelId}>{uiText(label)}</span>
        {locked && <span id={hintId}>{uiText('项目集已锁定')}</span>}
      </div>
      <div
        className="vs-ratios"
        role="group"
        aria-labelledby={labelId}
        aria-describedby={locked ? hintId : undefined}
      >
        {ratios.map((ratio) => {
          const [width, height] = ratio.split(':').map(Number);
          const proportion = width > 0 && height > 0 ? width / height : 1;
          const frameWidth = Math.min(30, 22 * proportion);
          const frameHeight = Math.min(22, 30 / proportion);

          return (
            <Button
              key={ratio}
              variant="outline"
              className="vs-ratio"
              aria-pressed={value === ratio}
              disabled={disabled || locked}
              onClick={() => onChange(ratio)}
            >
              <span className="vs-ratio-preview" aria-hidden="true">
                <span style={{ width: frameWidth, height: frameHeight }} />
              </span>
              <span>{ratio}</span>
            </Button>
          );
        })}
      </div>
    </section>
  );
}
