import { ExecutionTarget } from '../cloud/ExecutionTarget';
import { WorkflowWarning } from '../workflows/WorkflowWarning';
import { resolveVideoGenerationSettings } from '../../shared/video-settings';
import { NativeSelect } from '../../components/ui/native-select';
import React, { useState } from 'react';
import type { Mode, Workspace, Settings } from '../../shared/domain';
import { GENERATION_MODES, modeInputError, modeReferences } from '../../shared/generation-modes';
import { Button, Field, Modal } from '../../renderer/ui';
export interface GenerationChoice {
  mode: Mode;
  workflowId: string;
  workflowIds: Partial<Record<Mode, string>>;
}
export function GenerationDialog({
  workspace,
  settings,
  scope,
  segmentId,
  busy,
  onClose,
  onSubmit,
}: {
  workspace: Workspace;
  settings?: Settings;
  scope: 'current' | 'batch';
  segmentId?: string;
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
            <p className="inline-error">没有支持 {mode} 的视频工作流，请先在设置中添加。</p>
          )}
        </React.Fragment>
      ))}
      {errors.map((error, i) => (
        <p key={i} className="inline-error">
          {error}
        </p>
      ))}
      <ExecutionTarget settings={settings} workflowId={selected(modes[0])?.id} />
      <div className="modal-actions">
        <Button disabled={busy} onClick={onClose}>
          取消
        </Button>
        {modes.map((mode) => (
          <WorkflowWarning key={mode} workflowId={selected(mode)?.id} settings={settings} />
        ))}
        <Button
          primary
          disabled={
            busy || !modes.length || errors.length > 0 || modes.some((mode) => !selected(mode))
          }
          onClick={() =>
            onSubmit({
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
