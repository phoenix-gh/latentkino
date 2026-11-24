import { uiText } from '../../renderer/i18n/text';
import type { Mode, Settings, VideoGenerationTarget } from '../../shared/domain';
import { Badge } from '../../components/ui/badge';
import { NativeSelect } from '../../components/ui/native-select';
import {
  resolveVideoTarget,
  videoModelChoices,
  videoModelModes,
  videoTargetFromKey,
  videoTargetKey,
} from '../../shared/video-generation';
import './video-generation-picker.css';

type VideoGenerationPickerProps = {
  settings: Settings;
  value?: VideoGenerationTarget;
  onChange: (target: VideoGenerationTarget | undefined) => void;
  mode?: Mode;
  inheritLabel?: string;
  ariaLabel?: string;
  disabled?: boolean;
  id?: string;
  'aria-describedby'?: string;
};

/** 目标的能力和来源由共享规则解析，选择器只负责分组展示与交互。 */
export function VideoGenerationPicker({
  settings,
  value,
  onChange,
  mode,
  inheritLabel,
  ariaLabel = uiText('视频生成方案'),
  disabled,
  id,
  'aria-describedby': describedBy,
}: VideoGenerationPickerProps) {
  const selected = resolveVideoTarget(settings, value);
  const selectionKey = videoTargetKey(value);
  const models = videoModelChoices(settings);
  const workflows = settings.workflows.filter(
    (workflow) => workflow.enabled && workflow.outputType === 'video',
  );
  const unavailable = !!value && !selected;
  const incompatible = !!mode && !!selected && !selected.modes.includes(mode);
  const selectionName = unavailable
    ? uiText('方案已不可用')
    : (selected?.name ?? inheritLabel ?? uiText('选择视频模型或工作流'));
  const selectionDescription = unavailable
    ? uiText('原方案已不可用，请重新选择。')
    : selected
      ? `${selected.name} · ${selected.provider?.name ?? uiText('ComfyUI 工作流')}`
      : inheritLabel;

  return (
    <div
      className="video-target-picker"
      data-inherited={!value || undefined}
      data-invalid={unavailable || incompatible || undefined}
    >
      <NativeSelect
        id={id}
        aria-describedby={describedBy}
        aria-label={ariaLabel}
        aria-invalid={unavailable || incompatible || undefined}
        className="video-target-trigger"
        value={selectionKey}
        disabled={disabled}
        title={selectionDescription}
        selectedLabel={
          <span className="video-target-value">
            <span className="video-target-name">{selectionName}</span>
            {selected && <Badge variant="secondary">{selected.provider ? 'API' : 'ComfyUI'}</Badge>}
          </span>
        }
        onChange={(event) => onChange(videoTargetFromKey(event.target.value))}
      >
        <option value="">{inheritLabel ?? uiText('选择视频模型或工作流')}</option>
        {unavailable && (
          <option value={selectionKey}>{uiText('原方案已不可用，请重新选择')}</option>
        )}
        <optgroup label={uiText('LLM 提供商 · 视频模型')}>
          {!models.length && (
            <option value="unavailable-models" disabled>
              {uiText('请在 LLM 提供商中配置视频模型')}
            </option>
          )}
          {models.map(({ provider, model }) => {
            const target: VideoGenerationTarget = {
              source: 'openai',
              modelRef: { providerId: provider.id, modelId: model.id },
            };
            const supported = !mode || videoModelModes(model).includes(mode);
            return (
              <option
                key={videoTargetKey(target)}
                value={videoTargetKey(target)}
                disabled={!supported}
              >
                <span className="video-target-option">
                  <span>{model.name || model.model}</span>
                  <span className="video-target-option-detail">
                    {' '}
                    {supported ? provider.name : uiText('{0} · 不支持此生成方式', provider.name)}
                  </span>
                </span>
              </option>
            );
          })}
        </optgroup>
        <optgroup label={uiText('ComfyUI · 工作流')}>
          {!workflows.length && (
            <option value="unavailable-workflows" disabled>
              {uiText('请在 ComfyUI 中配置视频工作流')}
            </option>
          )}
          {workflows.map((workflow) => {
            const target: VideoGenerationTarget = { source: 'workflow', workflowId: workflow.id };
            const supported = !mode || workflow.modes.includes(mode);
            return (
              <option key={workflow.id} value={videoTargetKey(target)} disabled={!supported}>
                <span className="video-target-option">
                  <span>{workflow.name}</span>
                  <span className="video-target-option-detail">
                    {' '}
                    {supported ? uiText('ComfyUI 工作流') : uiText('不支持此生成方式')}
                  </span>
                </span>
              </option>
            );
          })}
        </optgroup>
      </NativeSelect>
    </div>
  );
}
