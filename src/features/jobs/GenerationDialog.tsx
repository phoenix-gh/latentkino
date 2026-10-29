import { ExecutionTarget } from '../cloud/ExecutionTarget';
import { resolveComfyServiceId } from '../../shared/comfy-service-selection';
import { WorkflowWarning } from '../workflows/WorkflowWarning';
import { resolveSelectableVideoGenerationTarget } from '../../shared/video-settings';
import { VideoGenerationPicker } from '../settings/VideoGenerationPicker';
import { NativeSelect } from '../../components/ui/native-select';
import React, { useState } from 'react';
import type { Mode, Workspace, Settings, VideoGenerationTarget } from '../../shared/domain';
import { GENERATION_MODES, modeInputError, modeReferences } from '../../shared/generation-modes';
import { Button, Field, Modal } from '../../renderer/ui';

export interface GenerationChoice {
  serviceId?: string;
  mode: Mode;
  workflowId?: string;
  workflowIds: Partial<Record<Mode, string>>;
  videoGeneration: VideoGenerationTarget;
  videoGenerations: Partial<Record<Mode, VideoGenerationTarget>>;
}

export function GenerationDialog({
  workspace,
  settings,
  scope,
  segmentId,
  initialServiceId,
  busy,
  onClose,
  onSubmit,
}: {
  workspace: Workspace;
  settings?: Settings;
  scope: 'current' | 'batch';
  segmentId?: string;
  initialServiceId?: string;
  busy: boolean;
  onClose: () => void;
  onSubmit: (choice: GenerationChoice) => void;
}) {
  const [taskServiceId, setTaskServiceId] = useState(initialServiceId);
  const [choices, setChoices] = useState<Partial<Record<Mode, VideoGenerationTarget>>>({});

  const segments =
    scope === 'current'
      ? workspace.segments.filter((segment) => segment.id === segmentId)
      : workspace.segments;
  const modes = [...new Set(segments.map((segment) => segment.generationMode ?? 'T2VA'))];

  function selectedTarget(mode: Mode) {
    return resolveSelectableVideoGenerationTarget(
      workspace.video,
      workspace.project,
      settings ?? { workflows: [] },
      choices[mode],
      mode,
    );
  }

  const hasWorkflow = modes.some((mode) => !!selectedTarget(mode)?.workflow);
  const errors = segments.flatMap((segment) => {
    const mode = segment.generationMode ?? 'T2VA';
    const inputError = modeInputError(mode, segment.references);
    const target = selectedTarget(mode);
    if (inputError) return [`${segment.title}：${inputError}`];
    if (
      target &&
      (modeReferences(mode, segment.references).length > target.maxReferences ||
        segment.plannedSeconds > target.maxSeconds ||
        segment.plannedSeconds < target.minSeconds ||
        (target.durationOptions.length > 0 &&
          !target.durationOptions.includes(segment.plannedSeconds)))
    )
      return [`${segment.title}：时长或图片数量不符合所选生成方案要求。`];
    return [];
  });

  function submitGeneration() {
    const first = selectedTarget(modes[0]);
    if (!first) return;
    onSubmit({
      serviceId: hasWorkflow ? taskServiceId : undefined,
      mode: modes[0],
      workflowId: first.workflow?.id,
      workflowIds: Object.fromEntries(
        modes.flatMap((mode) => {
          const workflow = selectedTarget(mode)?.workflow;
          return workflow ? [[mode, workflow.id]] : [];
        }),
      ),
      videoGeneration: first.target,
      videoGenerations: Object.fromEntries(
        modes.map((mode) => [mode, selectedTarget(mode)!.target]),
      ),
    });
  }

  return (
    <Modal title="本次视频生成" onClose={onClose}>
      <p className="muted">
        {scope === 'current' ? '生成当前段落' : '生成全部需要更新的段落'}
        。使用各段落已保存的生成类型，切换类型请返回段落编辑区。
      </p>
      {modes.map((mode) => {
        const selected = selectedTarget(mode);
        return (
          <React.Fragment key={mode}>
            <Field label={modes.length === 1 ? '本次生成方式' : `${mode} 生成类型`}>
              <NativeSelect value={mode} disabled>
                {GENERATION_MODES.map(([key, label]) => (
                  <option key={key} value={key}>
                    {key} · {label}
                  </option>
                ))}
              </NativeSelect>
            </Field>
            {settings && (
              <Field label={modes.length === 1 ? '本次视频方案' : `${mode} 视频方案`}>
                <VideoGenerationPicker
                  settings={settings}
                  value={selected?.target ?? choices[mode]}
                  mode={mode}
                  disabled={busy}
                  ariaLabel={modes.length === 1 ? '本次视频方案' : `${mode} 视频方案`}
                  onChange={(target) => setChoices({ ...choices, [mode]: target })}
                />
              </Field>
            )}
            {!selected && <p className="inline-error">请选择支持 {mode} 的视频模型或工作流。</p>}
            {modes.length > 1 && selected && (
              <div className="muted">
                执行服务：
                <span aria-label={`${mode} 执行服务`}>
                  {selected.provider?.name ??
                    settings?.services.find(
                      (service) =>
                        service.id ===
                        resolveComfyServiceId(
                          settings.activeComfyServiceId,
                          selected.workflow?.serviceId,
                          taskServiceId,
                        ),
                    )?.name ??
                    '尚未配置可用服务'}
                </span>
              </div>
            )}
          </React.Fragment>
        );
      })}
      {errors.map((error, index) => (
        <p key={index} className="inline-error">
          {error}
        </p>
      ))}
      {hasWorkflow && (
        <ExecutionTarget
          settings={settings}
          workflowId={modes.length === 1 ? selectedTarget(modes[0])?.workflow?.id : undefined}
          inheritLabel={modes.length > 1 ? '按各工作流指定或系统默认服务执行' : undefined}
          serviceId={taskServiceId}
          onServiceChange={setTaskServiceId}
        />
      )}
      <div className="modal-actions">
        <Button disabled={busy} onClick={onClose}>
          取消
        </Button>
        {modes.map((mode) => (
          <WorkflowWarning
            key={mode}
            workflowId={selectedTarget(mode)?.workflow?.id}
            settings={settings}
            serviceId={taskServiceId}
          />
        ))}
        <Button
          primary
          disabled={
            busy ||
            !modes.length ||
            errors.length > 0 ||
            modes.some((mode) => !selectedTarget(mode))
          }
          onClick={submitGeneration}
        >
          确认生成
        </Button>
      </div>
    </Modal>
  );
}
