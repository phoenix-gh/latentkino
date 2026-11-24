import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import type { Mode, ModelConfig } from '../../shared/domain';
import { videoModelModes, videoModelTimeoutMs } from '../../shared/video-generation';
import { Input } from '../../components/ui/input';
import { Field } from '../../renderer/ui';

/** Videos 的请求能力明确配置，不根据模型名称猜测首尾帧或多参考协议。 */
export function VideoModelOptionsEditor({
  model,
  onChange,
}: {
  model: ModelConfig;
  onChange: (changes: Partial<ModelConfig>) => void;
}) {
  const [sizesText, setSizesText] = useState(model.videoOptions?.sizes?.join(', ') ?? '');
  const [durationsText, setDurationsText] = useState(
    model.videoOptions?.durationOptions?.join(', ') ?? '',
  );
  const options = model.videoOptions ?? {};
  const modes = videoModelModes(model);

  function changeSizes(text: string) {
    setSizesText(text);
    const sizes = [...new Set(text.split(/[\s,，]+/).filter(Boolean))];
    onChange({ videoOptions: { ...options, sizes: sizes.length ? sizes : undefined } });
  }

  function changeDurations(text: string) {
    setDurationsText(text);
    const durations = [
      ...new Set(
        text
          .split(/[\s,，]+/)
          .filter(Boolean)
          .map(Number),
      ),
    ];
    onChange({
      videoOptions: { ...options, durationOptions: durations.length ? durations : undefined },
    });
  }

  function changeMode(mode: Mode, enabled: boolean) {
    const nextModes = enabled ? [...modes, mode] : modes.filter((selected) => selected !== mode);
    if (nextModes.length) onChange({ videoOptions: { ...options, modes: nextModes } });
  }

  return (
    <div className="image-model-options">
      <Field
        label={uiText('视频接口')}
        hint={uiText(
          '服务需提供兼容的 /videos 创建、状态查询及成品下载接口。当前支持文生视频与单张首帧图片。',
        )}
      >
        <Input readOnly value={uiText('OpenAI 兼容 Videos')} />
      </Field>
      <fieldset className="field model-capabilities">
        <legend>{uiText('支持的生成方式')}</legend>
        <div className="model-capability-options">
          {(
            [
              ['T2VA', uiText('文生视频')],
              ['I2VA', uiText('首帧图生视频')],
            ] as const
          ).map(([mode, label]) => (
            <label className="check-row" key={mode}>
              <input
                type="checkbox"
                checked={modes.includes(mode)}
                disabled={modes.includes(mode) && modes.length === 1}
                onChange={(event) => changeMode(mode, event.target.checked)}
              />
              {uiText(label)}
            </label>
          ))}
        </div>
      </fieldset>
      <div className="form-grid">
        <Field
          label={uiText('支持的视频尺寸')}
          hint={uiText('使用逗号或空格分隔；留空使用 1280x720、720x1280。')}
        >
          <Input
            value={sizesText}
            onChange={(event) => changeSizes(event.target.value)}
            placeholder="1280x720, 720x1280"
          />
        </Field>
        <Field
          label={uiText('支持的视频时长（秒）')}
          hint={uiText('填写服务实际支持的整数时长；留空使用 4、8、12 秒。')}
        >
          <Input
            value={durationsText}
            onChange={(event) => changeDurations(event.target.value)}
            placeholder="4, 8, 12"
          />
        </Field>
        <Field
          label={uiText('视频接口请求超时（秒）')}
          hint={uiText('控制单次提交、查询与下载请求，不限制远端任务的生成总时长。')}
        >
          <Input
            type="number"
            min={1}
            max={1200}
            value={videoModelTimeoutMs(model) / 1000}
            onChange={(event) =>
              onChange({
                videoOptions: { ...options, timeoutMs: Number(event.target.value) * 1000 },
              })
            }
          />
        </Field>
      </div>
    </div>
  );
}
