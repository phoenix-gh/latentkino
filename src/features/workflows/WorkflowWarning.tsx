import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { resolveComfyServiceId } from '../../shared/comfy-service-selection';
import React, { useEffect, useState } from 'react';
import { TriangleAlert } from 'lucide-react';
import type { Settings } from '../../shared/domain';
import { Modal, unwrap } from '../../renderer/ui';
import type { WorkflowInspection } from './inspection';

export function InspectionDetails({ report }: { report: WorkflowInspection }) {
  return (
    <div className="inspection-details">
      <p className="muted">
        {uiText(
          '检查时间：{0} · 节点类型 {1} · 模型输入 {2}',
          new Date(report.checkedAt).toLocaleString(getInterfaceLanguage()),
          report.nodeCount,
          report.modelCount,
        )}
      </p>
      {report.issues.length ? (
        <ul>
          {report.issues.map((issue, i) => (
            <li key={i}>{issue.message}</li>
          ))}
        </ul>
      ) : (
        <p className="success-text">{uiText('所检查的节点与模型均可用。')}</p>
      )}
      <p className="muted">{uiText('检查仅作提示，不影响保存或提交。结果由下次手动检查更新。')}</p>
    </div>
  );
}
export function WorkflowWarning({
  workflowId,
  serviceId: taskServiceId,
  settings: provided,
}: {
  workflowId?: string;
  serviceId?: string;
  settings?: Settings;
}) {
  const [loaded, setLoaded] = useState<Settings>();
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (provided || !workflowId) return;
    let live = true;
    const refresh = () =>
      void unwrap(window.studio.settings.list())
        .then((s) => {
          if (live) setLoaded(s);
        })
        .catch(() => {});
    refresh();
    const unsub = window.studio.subscribe((e) => {
      if (['workflow.inspected', 'cloud.updated', 'settings.updated'].includes(e.type)) refresh();
    });
    return () => {
      live = false;
      unsub();
    };
  }, [provided, workflowId]);
  const settings = provided ?? loaded;
  const workflow = settings?.workflows.find((item) => item.id === workflowId);
  const serviceId = resolveComfyServiceId(
    settings?.activeComfyServiceId,
    workflow?.serviceId,
    taskServiceId,
  );
  const report = settings?.inspections?.find(
    (r) => r.workflowId === workflowId && r.serviceId === serviceId,
  );
  if (!report?.issues.length) return null;
  const title = report.issues.map((i) => i.message).join('\n');
  return (
    <>
      <button
        type="button"
        className="workflow-warning"
        aria-label={uiText('查看工作流环境警示')}
        title={title}
        onClick={() => setOpen(true)}
      >
        <TriangleAlert size={19} />
      </button>
      {open && (
        <Modal title={uiText('工作流环境警示')} onClose={() => setOpen(false)}>
          <h3>{workflow?.name}</h3>
          <InspectionDetails report={report} />
        </Modal>
      )}
    </>
  );
}
