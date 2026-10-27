import { confirmAction } from '../../renderer/dialogs';
import React, { useState } from 'react';
import { resolveComfyServiceId } from '../../shared/comfy-service-selection';
import { Play, Plus, TriangleAlert } from 'lucide-react';
import type { Project, Settings, Workflow, Workspace } from '../../shared/domain';
import { Button, Empty, unwrap, type ViewProps } from '../../renderer/ui';
import { WorkflowEditor } from '../workflows/WorkflowEditor';
import { InspectionDetails } from '../workflows/WorkflowWarning';
import { GenerationDefaults } from './GenerationDefaults';
import { SettingsSectionHeading } from './SettingsSectionHeading';
import { WorkflowTrialDialog } from './WorkflowTrialDialog';

type WorkflowSettingsProps = ViewProps & {
  settings: Settings;
  project?: Project;
  workspace?: Workspace;
  onDirtyChange: (dirty: boolean) => void;
  onNotice: (message: string) => void;
};

/** 工作流管理独立维护列表操作和编辑弹窗，页面外壳只负责分类导航。 */
export function WorkflowSettings({
  settings,
  project,
  workspace,
  onDirtyChange,
  onNotice,
  ...view
}: WorkflowSettingsProps) {
  const [editingWorkflow, setEditingWorkflow] = useState<Workflow | null | undefined>();
  const [trialWorkflow, setTrialWorkflow] = useState<Workflow>();
  const [showRemoved, setShowRemoved] = useState(false);

  const visibleWorkflows = (showRemoved ? (settings.removedWorkflows ?? []) : settings.workflows)
    .slice()
    .reverse();

  async function removeWorkflow(workflow: Workflow) {
    const confirmed = await confirmAction(
      `移除工作流“${workflow.name}”？将从生成选择中移除，并清除项目中的默认绑定。历史记录和已有任务保留，可在已移除列表恢复。`,
    );
    if (!confirmed) return;
    return view.run(async () => {
      await unwrap(
        window.studio.workflows.remove({ workflowId: workflow.id, revision: workflow.revision }),
      );
      await view.refresh();
      onNotice(`已移除 ${workflow.name}，可在“查看已移除工作流”中恢复。`);
    });
  }

  function restoreWorkflow(workflow: Workflow) {
    return view.run(async () => {
      await unwrap(
        window.studio.workflows.restore({ workflowId: workflow.id, revision: workflow.revision }),
      );
      await view.refresh();
      onNotice(`已恢复 ${workflow.name}，如需作为项目默认工作流，请重新选择。`);
    });
  }

  function checkWorkflow(workflow: Workflow) {
    return view.run(async () => {
      const report = await unwrap(window.studio.workflows.check({ workflowId: workflow.id }));
      await view.refresh();
      const result = report.issues.length
        ? `发现 ${report.issues.length} 项提示，请查看检查详情。`
        : '节点与模型检查通过。';
      onNotice(`${workflow.name}：${result}`);
    });
  }

  return (
    <>
      <SettingsSectionHeading
        title="工作流"
        description="配置生成工作流、参数映射与全局视频默认设置。"
      >
        <Button primary onClick={() => setEditingWorkflow(null)}>
          <Plus size={17} />
          新增工作流
        </Button>
      </SettingsSectionHeading>
      <GenerationDefaults settings={settings} onDirtyChange={onDirtyChange} {...view} />
      <div className="section-heading">
        <h3>{showRemoved ? '已移除工作流' : '已配置工作流'}</h3>
        <label className="check-row">
          <input
            type="checkbox"
            checked={showRemoved}
            onChange={(event) => setShowRemoved(event.target.checked)}
          />
          查看已移除工作流
        </label>
      </div>
      {!visibleWorkflows.length ? (
        <Empty
          title={showRemoved ? '暂无已移除工作流' : '导入生成工作流'}
          description={
            showRemoved
              ? '移除的工作流可在这里恢复。'
              : '为图片与视频工作流设置统一参数映射，再绑定到项目。'
          }
        >
          <Button primary onClick={() => setEditingWorkflow(null)}>
            新增工作流
          </Button>
        </Empty>
      ) : (
        <div className="settings-list">
          {visibleWorkflows.map((workflow) => (
            <WorkflowSettingsCard
              key={workflow.id}
              workflow={workflow}
              settings={settings}
              busy={view.busy}
              canTrial={!!project}
              onEdit={() => setEditingWorkflow(workflow)}
              onRemove={() => removeWorkflow(workflow)}
              onRestore={() => restoreWorkflow(workflow)}
              onCheck={() => checkWorkflow(workflow)}
              onTrial={() => setTrialWorkflow(workflow)}
            />
          ))}
        </div>
      )}
      {editingWorkflow !== undefined && (
        <WorkflowEditor
          workflow={editingWorkflow ?? undefined}
          settings={settings}
          onClose={() => setEditingWorkflow(undefined)}
          {...view}
        />
      )}
      {trialWorkflow && project && (
        <WorkflowTrialDialog
          key={trialWorkflow.id}
          workflow={trialWorkflow}
          settings={settings}
          project={project}
          workspace={workspace}
          onClose={() => setTrialWorkflow(undefined)}
          {...view}
        />
      )}
    </>
  );
}

function WorkflowSettingsCard({
  workflow,
  settings,
  busy,
  canTrial,
  onEdit,
  onRemove,
  onRestore,
  onCheck,
  onTrial,
}: {
  workflow: Workflow;
  settings: Settings;
  busy: boolean;
  canTrial: boolean;
  onEdit: () => void;
  onRemove: () => void | Promise<void>;
  onRestore: () => Promise<void>;
  onCheck: () => Promise<void>;
  onTrial: () => void;
}) {
  const serviceId = resolveComfyServiceId(settings.activeComfyServiceId, workflow.serviceId);
  const serviceName = settings.services.find((service) => service.id === serviceId)?.name;
  const inspections = (settings.inspections ?? []).filter(
    (report) => report.workflowId === workflow.id && report.serviceId === serviceId,
  );

  return (
    <section className="panel settings-workflow-card" aria-label={`工作流：${workflow.name}`}>
      <div className="section-heading">
        <div>
          <h2>{workflow.name}</h2>
          <p className="muted">
            {workflow.outputType === 'image' ? '图片' : '视频'} ·{' '}
            {workflow.serviceId
              ? `指定服务：${serviceName ?? '服务不可用'}`
              : `系统默认：${serviceName ?? '尚未设置'}`}{' '}
            · {new Date(workflow.createdAt).toLocaleString()}
          </p>
        </div>
        <div className="row">
          {workflow.enabled ? (
            <>
              <Button small disabled={busy} onClick={onEdit}>
                编辑
              </Button>
              <Button small disabled={busy} onClick={onRemove}>
                移除
              </Button>
            </>
          ) : (
            <Button small disabled={busy} onClick={onRestore}>
              恢复
            </Button>
          )}
          <Button small disabled={busy || !workflow.enabled} onClick={onCheck}>
            检查节点与模型
          </Button>
          <Button small disabled={!canTrial || !workflow.enabled} onClick={onTrial}>
            <Play size={14} />
            试运行
          </Button>
        </div>
      </div>
      <div className="workflow-summary">
        <span>{workflow.mappings.length} 项参数映射</span>
        <span>{workflow.outputNodes.length} 个成品输出节点</span>
        {workflow.outputType === 'video' && <span>单次最长 {workflow.maxSeconds} 秒</span>}
        <span>最多 {workflow.maxReferences} 张参考图</span>
      </div>
      {inspections.map((report) => (
        <details key={report.id} className="workflow-inspection">
          <summary>
            {report.issues.length ? (
              <>
                <TriangleAlert size={14} /> {report.issues.length} 项检查提示
              </>
            ) : (
              '节点与模型检查通过'
            )}{' '}
            · 查看详情
          </summary>
          <InspectionDetails report={report} />
        </details>
      ))}
    </section>
  );
}
