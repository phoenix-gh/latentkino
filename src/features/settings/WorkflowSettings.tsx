import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { confirmAction } from '../../renderer/dialogs';
import React, { useEffect, useRef, useState } from 'react';
import { resolveComfyServiceId } from '../../shared/comfy-service-selection';
import { Download, Globe, Play, Plus, TriangleAlert, Upload } from 'lucide-react';
import type { Project, Settings, Workflow, Workspace } from '../../shared/domain';
import { Button, Empty, unwrap, type ViewProps } from '../../renderer/ui';
import { formatDependencySummary, WebWorkflowBrowserDialog } from '../comfy/WebHubDialogs';
import { WorkflowEditor } from '../workflows/WorkflowEditor';
import {
  buildWorkflowExportFileName,
  parsePortableWorkflow,
  serializePortableWorkflow,
  type PortableWorkflowDraft,
} from '../workflows/portable-workflow';
import { InspectionDetails } from '../workflows/WorkflowWarning';
import { SettingsSectionHeading } from './SettingsSectionHeading';
import { WorkflowTrialDialog } from './WorkflowTrialDialog';

export interface PendingHubWorkflowImport {
  slug: string;
  sourceUrl?: string;
}

type WorkflowSettingsProps = ViewProps & {
  settings: Settings;
  project?: Project;
  workspace?: Workspace;
  pendingHubImport?: PendingHubWorkflowImport;
  onHubImportHandled?: () => void;
  onNotice: (message: string) => void;
};

/** 工作流管理独立维护列表操作和编辑弹窗，页面外壳只负责分类导航。 */
export function WorkflowSettings({
  settings,
  project,
  workspace,
  pendingHubImport,
  onHubImportHandled,
  onNotice,
  ...view
}: WorkflowSettingsProps) {
  const [editingWorkflow, setEditingWorkflow] = useState<Workflow | null | undefined>();
  const [importedWorkflowDraft, setImportedWorkflowDraft] = useState<PortableWorkflowDraft>();
  const [browsingWebWorkflows, setBrowsingWebWorkflows] = useState(false);
  const [trialWorkflow, setTrialWorkflow] = useState<Workflow>();
  const handledImportRef = useRef<PendingHubWorkflowImport | undefined>(undefined);
  const visibleWorkflows = settings.workflows.slice().reverse();

  useEffect(() => {
    if (!pendingHubImport || handledImportRef.current === pendingHubImport) return;
    handledImportRef.current = pendingHubImport;
    void view.run(async () => {
      try {
        const fetched = await unwrap(
          window.studio.hub.fetchWorkflow({
            slug: pendingHubImport.slug,
            baseUrl: pendingHubImport.sourceUrl,
          }),
        );
        const applied = await unwrap(
          window.studio.hub.applyWorkflowDependencies({
            plugins: fetched.draft.pluginDependencies,
            modelSources: fetched.draft.modelSources,
          }),
        );
        await view.refresh();
        setImportedWorkflowDraft(fetched.draft);
        setEditingWorkflow(null);
        const depSummary = formatDependencySummary(applied);
        onNotice(
          depSummary
            ? uiText(
                '已从在线库载入工作流“{0}”，并自动添加 {1}；核对后点击保存即可完成导入。',
                fetched.draft.name || fetched.item.name,
                depSummary,
              )
            : uiText(
                '已从在线库载入工作流“{0}”，核对后点击保存即可完成导入。',
                fetched.draft.name || fetched.item.name,
              ),
        );
      } finally {
        onHubImportHandled?.();
      }
    });
  }, [pendingHubImport]);

  function exportWorkflow(workflow: Workflow) {
    return view.run(async () => {
      const selected = await unwrap(
        window.studio.desktop.chooseFiles({
          title: uiText('导出工作流'),
          kind: 'save',
          extensions: ['json'],
          defaultName: buildWorkflowExportFileName(workflow.name),
        }),
      );
      if (!selected) return;
      const content = serializePortableWorkflow(workflow, {
        registeredModels: settings.registeredModels ?? [],
      });
      await unwrap(
        window.studio.desktop.writeJson({
          path: selected.paths[0],
          content,
          overwrite: selected.overwrite,
        }),
      );
      onNotice(uiText('已导出工作流“{0}”。', workflow.name));
    });
  }

  function importWorkflowPackage() {
    return view.run(async () => {
      const selected = await unwrap(
        window.studio.desktop.chooseFiles({
          title: uiText('导入工作流 JSON'),
          kind: 'open',
          extensions: ['json'],
        }),
      );
      if (!selected) return;
      const text = await unwrap(window.studio.desktop.readJson({ path: selected.paths[0] }));
      const portable = parsePortableWorkflow(text);
      if (!portable) {
        throw new Error(
          uiText('该文件不是 MK 工作流导出包；如果是原始 ComfyUI JSON，请点击「新增工作流」导入。'),
        );
      }
      let depSummary = '';
      if (portable.pluginDependencies?.length || portable.modelSources?.length) {
        const applied = await unwrap(
          window.studio.hub.applyWorkflowDependencies({
            plugins: portable.pluginDependencies,
            modelSources: portable.modelSources,
          }),
        );
        await view.refresh();
        depSummary = formatDependencySummary(applied);
      }
      setImportedWorkflowDraft(portable);
      setEditingWorkflow(null);
      onNotice(
        depSummary
          ? uiText(
              '已载入工作流“{0}”，并自动添加 {1}；核对后点击保存即可完成导入。',
              portable.name || '未命名',
              depSummary,
            )
          : uiText('已载入工作流“{0}”，核对后点击保存即可完成导入。', portable.name || '未命名'),
      );
    });
  }

  async function removeWorkflow(workflow: Workflow) {
    const confirmed = await confirmAction(
      uiText('删除工作流“{0}”？删除后无法恢复，相关默认绑定将一并清除。', workflow.name),
    );
    if (!confirmed) return;
    return view.run(async () => {
      await unwrap(
        window.studio.workflows.remove({ workflowId: workflow.id, revision: workflow.revision }),
      );
      await view.refresh();
      onNotice(uiText('已删除 {0}。', workflow.name));
    });
  }

  function checkWorkflow(workflow: Workflow) {
    return view.run(async () => {
      const report = await unwrap(window.studio.workflows.check({ workflowId: workflow.id }));
      await view.refresh();
      const result = report.issues.length
        ? uiText('发现 {0} 项提示，请查看检查详情。', report.issues.length)
        : uiText('节点与模型检查通过。');
      onNotice(`${workflow.name}：${result}`);
    });
  }

  return (
    <>
      <SettingsSectionHeading
        title={uiText('工作流')}
        description={uiText('配置生成工作流与参数映射。')}
      >
        <div className="row">
          <Button disabled={view.busy} onClick={() => setBrowsingWebWorkflows(true)}>
            <Globe size={16} />
            {uiText('从在线库导入')}
          </Button>
          <Button disabled={view.busy} onClick={importWorkflowPackage}>
            <Upload size={16} />
            {uiText('导入工作流')}
          </Button>
          <Button
            primary
            onClick={() => {
              setImportedWorkflowDraft(undefined);
              setEditingWorkflow(null);
            }}
          >
            <Plus size={17} />
            {uiText('新增工作流')}
          </Button>
        </div>
      </SettingsSectionHeading>
      <div className="section-heading">
        <h3>{uiText('已配置工作流')}</h3>
      </div>
      {!visibleWorkflows.length ? (
        <Empty
          title={uiText('导入生成工作流')}
          description={uiText('统一配置图片、视频与语音工作流及参数映射。')}
        >
          <div className="row">
            <Button disabled={view.busy} onClick={() => setBrowsingWebWorkflows(true)}>
              <Globe size={16} />
              {uiText('从在线库导入')}
            </Button>
            <Button disabled={view.busy} onClick={importWorkflowPackage}>
              <Upload size={16} />
              {uiText('导入工作流')}
            </Button>
            <Button
              primary
              onClick={() => {
                setImportedWorkflowDraft(undefined);
                setEditingWorkflow(null);
              }}
            >
              {uiText('新增工作流')}
            </Button>
          </div>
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
              onEdit={() => {
                setImportedWorkflowDraft(undefined);
                setEditingWorkflow(workflow);
              }}
              onExport={() => exportWorkflow(workflow)}
              onRemove={() => removeWorkflow(workflow)}
              onCheck={() => checkWorkflow(workflow)}
              onTrial={() => setTrialWorkflow(workflow)}
            />
          ))}
        </div>
      )}
      {browsingWebWorkflows && (
        <WebWorkflowBrowserDialog
          onNotice={onNotice}
          onClose={() => setBrowsingWebWorkflows(false)}
          onImported={async ({ draft, applied }) => {
            await view.refresh();
            setBrowsingWebWorkflows(false);
            setImportedWorkflowDraft(draft);
            setEditingWorkflow(null);
            const depSummary = formatDependencySummary(applied);
            onNotice(
              depSummary
                ? uiText(
                    '已从在线库载入工作流“{0}”，并自动添加 {1}；核对后点击保存即可完成导入。',
                    draft.name || '未命名',
                    depSummary,
                  )
                : uiText(
                    '已从在线库载入工作流“{0}”，核对后点击保存即可完成导入。',
                    draft.name || '未命名',
                  ),
            );
          }}
        />
      )}
      {editingWorkflow !== undefined && (
        <WorkflowEditor
          workflow={editingWorkflow ?? undefined}
          importedDraft={importedWorkflowDraft}
          settings={settings}
          onClose={() => {
            setEditingWorkflow(undefined);
            setImportedWorkflowDraft(undefined);
          }}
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
  onExport,
  onRemove,
  onCheck,
  onTrial,
}: {
  workflow: Workflow;
  settings: Settings;
  busy: boolean;
  canTrial: boolean;
  onEdit: () => void;
  onExport: () => Promise<void>;
  onRemove: () => void | Promise<void>;
  onCheck: () => Promise<void>;
  onTrial: () => void;
}) {
  const serviceId = resolveComfyServiceId(settings.activeComfyServiceId, workflow.serviceId);
  const serviceName = settings.services.find((service) => service.id === serviceId)?.name;
  const inspections = (settings.inspections ?? []).filter(
    (report) => report.workflowId === workflow.id && report.serviceId === serviceId,
  );

  return (
    <section
      className="panel settings-workflow-card"
      aria-label={uiText('工作流：{0}', workflow.name)}
    >
      <div className="section-heading">
        <div>
          <h2>{workflow.name}</h2>
          <p className="muted">
            {workflow.outputType === 'audio'
              ? uiText('语音')
              : workflow.outputType === 'image'
                ? uiText('图片')
                : uiText('视频')}{' '}
            ·{' '}
            {workflow.serviceId
              ? uiText('指定服务：{0}', serviceName ?? uiText('服务不可用'))
              : uiText('系统默认：{0}', serviceName ?? uiText('尚未设置'))}{' '}
            · {new Date(workflow.createdAt).toLocaleString(getInterfaceLanguage())}
          </p>
        </div>
        <div className="row">
          <Button small disabled={busy} onClick={onEdit}>
            {uiText('编辑')}
          </Button>
          <Button small disabled={busy} onClick={onExport}>
            <Download size={14} />
            {uiText('导出')}
          </Button>
          <Button small disabled={busy} onClick={onRemove}>
            {uiText('删除')}
          </Button>
          <Button small disabled={busy} onClick={onCheck}>
            {uiText('检查节点与模型')}
          </Button>
          <Button small disabled={busy || !canTrial} onClick={onTrial}>
            <Play size={14} />
            {uiText('试运行')}
          </Button>
        </div>
      </div>
      <div className="workflow-summary">
        <span>{uiText('{0} 项参数映射', workflow.mappings.length)}</span>
        <span>{uiText('{0} 个成品输出节点', workflow.outputNodes.length)}</span>
        {workflow.outputType === 'video' && (
          <span>{uiText('单次最长 {0} 秒', workflow.maxSeconds)}</span>
        )}
        <span>{uiText('最多 {0} 张参考图', workflow.maxReferences)}</span>
      </div>
      {inspections.map((report) => (
        <details key={report.id} className="workflow-inspection">
          <summary>
            {report.issues.length ? (
              <>
                <TriangleAlert size={14} /> {report.issues.length} {uiText('项检查提示')}
              </>
            ) : (
              uiText('节点与模型检查通过')
            )}{' '}
            {uiText('· 查看详情')}
          </summary>
          <InspectionDetails report={report} />
        </details>
      ))}
    </section>
  );
}
