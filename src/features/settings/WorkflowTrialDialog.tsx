import { uiText } from '../../renderer/i18n/text';
import { ExecutionTarget } from '../cloud/ExecutionTarget';
import React, { useEffect, useRef, useState } from 'react';
import type {
  AssetRef,
  GenerationResult,
  Job,
  Project,
  Settings,
  Workflow,
  Workspace,
} from '../../shared/domain';
import { Textarea } from '../../components/ui/textarea';
import { NoticeToast } from '../../renderer/NoticeToast';
import { Button, Field, Modal, Status, unwrap, type ViewProps } from '../../renderer/ui';
import { AssetPicker } from '../assets/AssetLibrary';
import { PreviewModal } from '../history/HistoryDrawer';
import { WorkflowWarning } from '../workflows/WorkflowWarning';
import { videoResolution } from '../../shared/video-resolution';

type WorkflowTrialDialogProps = ViewProps & {
  workflow: Workflow;
  settings: Settings;
  project: Project;
  workspace?: Workspace;
  onClose: () => void;
};

/** 试运行只提交独立任务，不修改当前视频；关闭窗口后停止接收任务查询结果。 */
export function WorkflowTrialDialog({
  workflow,
  settings,
  project,
  workspace,
  onClose,
  ...view
}: WorkflowTrialDialogProps) {
  const [parametersText, setParametersText] = useState(() =>
    JSON.stringify(
      {
        prompt: '清晨阳光照进森林，镜头缓慢前进。',
        resolution: videoResolution(project.defaultSpec),
        width: project.defaultSpec.width,
        height: project.defaultSpec.height,
        fps: project.defaultSpec.fps,
        durationSeconds: Math.min(5, workflow.maxSeconds),
      },
      null,
      2,
    ),
  );
  const [taskServiceId, setTaskServiceId] = useState<string>();
  const [references, setReferences] = useState<AssetRef[]>([]);
  const [pickerOpen, setPickerOpen] = useState(false);
  const [trialJob, setTrialJob] = useState<Job>();
  const [results, setResults] = useState<GenerationResult[]>([]);
  const [previewResultId, setPreviewResultId] = useState<string>();
  const [notice, setNotice] = useState('');
  const mounted = useRef(true);

  const jobId = trialJob?.id;
  const trialRunning =
    !!trialJob && !['succeeded', 'failed', 'interrupted'].includes(trialJob.status);

  useEffect(() => {
    mounted.current = true;
    return () => {
      mounted.current = false;
    };
  }, []);

  useEffect(() => {
    if (!jobId) return;
    const activeJobId = jobId;
    let active = true;
    let latestRequest = 0;

    async function refreshTrial() {
      const requestNumber = ++latestRequest;
      try {
        const snapshot = await unwrap(window.studio.jobs.get({ jobId: activeJobId }));
        // 同一任务的查询也可能乱序完成，只采用最新请求，卸载或切换任务后忽略迟到结果。
        if (!active || requestNumber !== latestRequest) return;
        setTrialJob(snapshot.job);
        setResults(snapshot.results);
      } catch (error) {
        if (!active || requestNumber !== latestRequest) return;
        setNotice(error instanceof Error ? error.message : String(error));
      }
    }

    const unsubscribe = window.studio.subscribe((event) => {
      if (event.type === 'job.updated' && event.entityId === activeJobId) void refreshTrial();
    });
    // 先订阅再读取，补上提交完成到建立订阅之间已经发生的状态更新。
    void refreshTrial();
    return () => {
      active = false;
      unsubscribe();
    };
  }, [jobId]);

  function startTrial() {
    return view.run(async () => {
      const parameters = JSON.parse(parametersText);
      const submittedJob = await unwrap(
        window.studio.jobs.trial({
          projectId: project.id,
          workflowId: workflow.id,
          serviceId: taskServiceId,
          parameters,
          references,
        }),
      );
      if (!mounted.current) return;
      setResults([]);
      setTrialJob(submittedJob);
    });
  }

  return (
    <>
      <NoticeToast message={notice} />
      <Modal title={uiText('工作流试运行')} wide onClose={onClose}>
        <p className="muted">
          {uiText(
            '将实际提交到 {0}。试运行使用当前项目的素材，不改变视频编辑内容。',
            workflow.name,
          )}
        </p>
        <ExecutionTarget
          settings={settings}
          workflowId={workflow.id}
          serviceId={taskServiceId}
          onServiceChange={setTaskServiceId}
        />
        <Field label={uiText('统一参数（JSON）')}>
          <Textarea
            className="code-input"
            rows={8}
            value={parametersText}
            onChange={(event) => setParametersText(event.target.value)}
          />
        </Field>
        <div className="row">
          <Button disabled={!workspace} onClick={() => setPickerOpen(true)}>
            {uiText('选择参考图 · {0}', references.length)}
          </Button>
          <WorkflowWarning workflowId={workflow.id} settings={settings} serviceId={taskServiceId} />
          <Button primary disabled={view.busy || trialRunning} onClick={startTrial}>
            {uiText('确认并试运行')}
          </Button>
        </div>
        {trialJob && (
          <div className="trial-status">
            <Status value={trialJob.status} />
            {trialJob.error && <p className="inline-error">{trialJob.error}</p>}
            {results.map((result) => (
              <Button key={result.id} onClick={() => setPreviewResultId(result.id)}>
                {uiText('预览输出')}
              </Button>
            ))}
          </div>
        )}
      </Modal>
      {pickerOpen && workspace && (
        <AssetPicker
          workspace={workspace}
          selected={references}
          onApply={setReferences}
          onClose={() => setPickerOpen(false)}
        />
      )}
      {previewResultId && (
        <PreviewModal
          resultId={previewResultId}
          run={view.run}
          onClose={() => setPreviewResultId(undefined)}
        />
      )}
    </>
  );
}
