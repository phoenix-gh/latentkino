import React from 'react';
import type { Settings, VideoGenerationSettings } from '../../shared/domain';
import { NativeSelect } from '../../components/ui/native-select';
import { Field } from '../../renderer/ui';
export function GenerationSettingsFields({
  value,
  onChange,
  settings,
  inheritLabel = '继承默认设置',
  workflowHint,
  profileHint,
}: {
  value: VideoGenerationSettings;
  onChange: (value: VideoGenerationSettings) => void;
  settings: Settings;
  inheritLabel?: string;
  workflowHint?: React.ReactNode;
  profileHint?: React.ReactNode;
}) {
  const workflows = settings.workflows.filter((w) => w.enabled && w.outputType === 'video');
  return (
    <>
      <div>
        <Field label="视频生成工作流">
          <NativeSelect
            value={value.videoWorkflowId ?? ''}
            onChange={(event) =>
              onChange({ ...value, videoWorkflowId: event.target.value || undefined })
            }
          >
            <option value="">{inheritLabel}</option>
            {value.videoWorkflowId && !workflows.some((w) => w.id === value.videoWorkflowId) && (
              <option value={value.videoWorkflowId}>原工作流已不可用，请重新选择</option>
            )}
            {workflows.map((workflow) => (
              <option key={workflow.id} value={workflow.id}>
                {workflow.name}
              </option>
            ))}
          </NativeSelect>
        </Field>
        {workflowHint}
      </div>
      <div>
        <Field label="提示词规范">
          <NativeSelect
            value={value.promptProfileId ?? ''}
            onChange={(event) =>
              onChange({ ...value, promptProfileId: event.target.value || undefined })
            }
          >
            <option value="">{inheritLabel}</option>
            <option value="h3">MiniMax H3</option>
            <option value="generic-video">通用视频</option>
          </NativeSelect>
        </Field>
        {profileHint}
      </div>
    </>
  );
}
