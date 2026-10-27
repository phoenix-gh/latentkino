import { ExecutionTarget } from '../cloud/ExecutionTarget';
import { resolveComfyServiceId } from '../../shared/comfy-service-selection';
import { WorkflowWarning } from '../workflows/WorkflowWarning';
import { resolveVideoGenerationSettings } from '../../shared/video-settings';
import { NativeSelect } from '../../components/ui/native-select';
import React, { useState } from 'react';
import type { Mode, Workspace, Settings } from '../../shared/domain';
import { GENERATION_MODES, modeInputError, modeReferences } from '../../shared/generation-modes';
import { Button, Field, Modal } from '../../renderer/ui';
export interface GenerationChoice {
  serviceId?: string;
  mode: Mode;
  workflowId: string;
  workflowIds: Partial<Record<Mode, string>>;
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
  const segments =
      scope === 'current'
        ? workspace.segments.filter((s) => s.id === segmentId)
        : workspace.segments,
    modes = [...new Set(segments.map((s) => s.generationMode ?? 'T2VA'))],
    workflows = settings?.workflows.filter((w) => w.enabled && w.outputType === 'video') ?? [];
  const [taskServiceId, setTaskServiceId] = useState(initialServiceId);
  const [choices, setChoices] = useState<Partial<Record<Mode, string>>>({});
  const selected = (mode: Mode) => {
    const compatible = workflows.filter((w) => w.modes.includes(mode));
    return (
      compatible.find((w) => w.id === choices[mode]) ??
      compatible.find(
        (w) =>
          w.id ===
          resolveVideoGenerationSettings(
            workspace.video,
            workspace.project,
            settings ?? { workflows: [] },
          ).workflowId,
      ) ??
      compatible[0]
    );
  };
  const errors = segments.flatMap((s) => {
    const error = modeInputError(s.generationMode ?? 'T2VA', s.references),
      workflow = selected(s.generationMode ?? 'T2VA');
    return error
      ? [`${s.title}：${error}`]
      : workflow &&
          (modeReferences(s.generationMode ?? 'T2VA', s.references).length >
            workflow.maxReferences ||
            s.plannedSeconds > workflow.maxSeconds ||
            s.plannedSeconds < (workflow.minSeconds ?? 0) ||
            (workflow.durationOptions.length &&
              !workflow.durationOptions.includes(s.plannedSeconds)))
        ? [`${s.title}：时长或图片数量不符合所选工作流要求。`]
        : [];
  });
  return (
    <Modal title="本次视频生成" onClose={onClose}>
      <p className="muted">
        {scope === 'current' ? '生成当前段落' : '生成全部需要更新的段落'}
        。使用各段落已保存的生成类型，切换类型请返回段落编辑区。
      </p>
      {modes.map((mode) => (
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
          <Field label={modes.length === 1 ? '本次视频工作流' : `${mode} 视频工作流`}>
            <NativeSelect
              value={selected(mode)?.id ?? ''}
              disabled={busy}
              onChange={(e) => setChoices({ ...choices, [mode]: e.target.value })}
            >
              <option value="">请选择兼容工作流</option>
              {workflows
                .filter((w) => w.modes.includes(mode))
                .map((w) => (
                  <option key={w.id} value={w.id}>
                    {w.name}
                  </option>
                ))}
            </NativeSelect>
          </Field>
          {!selected(mode) && (
            <p className="inline-error">没有支持 {mode} 的视频工作流，请先在 ComfyUI 中添加。</p>
          )}
          {modes.length > 1 && (
            <div className="muted">
              执行服务：
              <span aria-label={`${mode} 执行服务`}>
                {settings?.services.find(
                  (service) =>
                    service.id ===
                    resolveComfyServiceId(
                      settings.activeComfyServiceId,
                      selected(mode)?.serviceId,
                      taskServiceId,
                    ),
                )?.name ?? '尚未配置可用服务'}
              </span>
            </div>
          )}
        </React.Fragment>
      ))}
      {errors.map((error, i) => (
        <p key={i} className="inline-error">
          {error}
        </p>
      ))}
      <ExecutionTarget
        settings={settings}
        workflowId={modes.length === 1 ? selected(modes[0])?.id : undefined}
        inheritLabel={modes.length > 1 ? '按各工作流指定或系统默认服务执行' : undefined}
        serviceId={taskServiceId}
        onServiceChange={setTaskServiceId}
      />
      <div className="modal-actions">
        <Button disabled={busy} onClick={onClose}>
          取消
        </Button>
        {modes.map((mode) => (
          <WorkflowWarning
            key={mode}
            workflowId={selected(mode)?.id}
            settings={settings}
            serviceId={taskServiceId}
          />
        ))}
        <Button
          primary
          disabled={
            busy || !modes.length || errors.length > 0 || modes.some((mode) => !selected(mode))
          }
          onClick={() =>
            onSubmit({
              serviceId: taskServiceId,
              mode: modes[0],
              workflowId: selected(modes[0])!.id,
              workflowIds: Object.fromEntries(modes.map((mode) => [mode, selected(mode)!.id])),
            })
          }
        >
          确认生成
        </Button>
      </div>
    </Modal>
  );
}
