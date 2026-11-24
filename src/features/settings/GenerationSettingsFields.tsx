import { uiText } from '../../renderer/i18n/text';
import React from 'react';
import type { Settings, VideoGenerationSettings } from '../../shared/domain';
import { Field } from '../../renderer/ui';
import { VideoGenerationPicker } from './VideoGenerationPicker';
export function GenerationSettingsFields({
  value,
  onChange,
  settings,
  inheritLabel = uiText('继承默认设置'),
  workflowHint,
}: {
  value: VideoGenerationSettings;
  onChange: (value: VideoGenerationSettings) => void;
  settings: Settings;
  inheritLabel?: string;
  workflowHint?: React.ReactNode;
}) {
  const target =
    value.videoGeneration ??
    (value.videoWorkflowId
      ? { source: 'workflow' as const, workflowId: value.videoWorkflowId }
      : undefined);
  return (
    <>
      <div>
        <Field label={uiText('视频生成方案')}>
          <VideoGenerationPicker
            value={target}
            onChange={(target) =>
              onChange({
                ...value,
                videoGeneration: target,
                videoWorkflowId: target?.source === 'workflow' ? target.workflowId : undefined,
              })
            }
            settings={settings}
            inheritLabel={inheritLabel}
            ariaLabel={uiText('视频生成方案')}
          />
        </Field>
        {workflowHint}
      </div>
    </>
  );
}
