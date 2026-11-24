import { uiText } from '../../renderer/i18n/text';
import type { Settings } from '../../shared/domain';
import { Button, unwrap, type ViewProps } from '../../renderer/ui';
import { SettingsSectionHeading } from './SettingsSectionHeading';

export function SpeechGenerationSettings({
  settings,
  onNotice,
  ...view
}: ViewProps & { settings: Settings; onNotice: (message: string) => void }) {
  const workflows = settings.workflows.filter(
    (workflow) => workflow.enabled && workflow.outputType === 'audio',
  );
  function setDefault(workflowId: string) {
    return view.run(async () => {
      await unwrap(window.studio.settings.setSpeechWorkflow({ workflowId }));
      await view.refresh();
      onNotice(uiText('默认语音工作流已保存。'));
    });
  }
  return (
    <>
      <SettingsSectionHeading
        title={uiText('语音生成')}
        description={uiText('选择默认使用的语音工作流。工作流统一在「ComfyUI 工作流」中配置。')}
      />
      <section className="panel" aria-label={uiText('语音生成设置')}>
        {workflows.map((workflow) => (
          <div className="row" key={workflow.id}>
            <strong>{workflow.name}</strong>
            <span className="muted">
              {settings.services.find((service) => service.id === workflow.serviceId)?.name ??
                uiText('默认 ComfyUI 服务')}
            </span>
            <Button
              small
              disabled={view.busy || settings.speechWorkflowId === workflow.id}
              onClick={() => setDefault(workflow.id)}
            >
              {settings.speechWorkflowId === workflow.id
                ? uiText('默认工作流')
                : uiText('设为默认')}
            </Button>
          </div>
        ))}
        {!workflows.length && (
          <p className="muted">
            {uiText('请先在「ComfyUI 工作流」中添加输出类型为「语音/音频」的工作流。')}
          </p>
        )}
      </section>
    </>
  );
}
