import { uiText } from '../../renderer/i18n/text';
import React, { useEffect, useState } from 'react';
import { Info } from 'lucide-react';
import type { ImageGenerationTarget, Job, Project, Settings, VideoSpec } from '../../shared/domain';
import {
  imageModelChoices,
  resolveApiImageSize,
  selectImageGenerationTarget,
} from '../../shared/image-generation';
import { unwrap } from '../../renderer/ui';
import { WorkflowWarning } from '../workflows/WorkflowWarning';

type ImageGenerationProject = Pick<Project, 'imageGeneration' | 'imageWorkflowId'>;

export function canRetryImageDownload(job?: Job): job is Job {
  return (
    !!job?.snapshot.imageApi &&
    !job.followUpStoppedAt &&
    !!job.resultRecoveryNeeded &&
    (job.status === 'failed' || job.status === 'unknown')
  );
}

/** 共享库没有全局设置 props 时只读加载；工作台传入设置，避免每个控件重复请求。 */
export function useImageGenerationTarget(
  project: ImageGenerationProject,
  providedSettings?: Settings,
) {
  const [loadedSettings, setLoadedSettings] = useState<Settings>();

  useEffect(() => {
    if (providedSettings) return;
    let active = true;
    let requestNumber = 0;
    async function loadSettings() {
      const currentRequest = ++requestNumber;
      try {
        const settings = await unwrap(window.studio.settings.list());
        if (active && currentRequest === requestNumber) setLoadedSettings(settings);
      } catch {
        // 暂时无法读取配置时保留当前展示，真正提交仍由后端校验。
      }
    }
    void loadSettings();
    const unsubscribe = window.studio.subscribe((event) => {
      if (['settings.updated', 'workflow.inspected', 'cloud.updated'].includes(event.type)) {
        void loadSettings();
      }
    });
    return () => {
      active = false;
      unsubscribe();
    };
  }, [providedSettings]);

  const settings = providedSettings ?? loadedSettings;
  const target = selectImageGenerationTarget(project, settings ?? {});
  const available = !!settings && isImageGenerationAvailable(target, settings);

  return { settings, target, available };
}

function isImageGenerationAvailable(target: ImageGenerationTarget | undefined, settings: Settings) {
  if (!target) return false;
  if (target.source === 'workflow') {
    return settings.workflows.some(
      (workflow) =>
        workflow.id === target.workflowId && workflow.enabled && workflow.outputType === 'image',
    );
  }
  return imageModelChoices(settings).some(
    ({ provider, model }) =>
      provider.id === target.modelRef.providerId && model.id === target.modelRef.modelId,
  );
}

/** 生图配置说明放在固定图标中；切换配置或任务状态不会向编辑区插入说明行。 */
export function ImageGenerationHint({
  project,
  settings: providedSettings,
  target: explicitTarget,
  spec,
  manualApi,
}: {
  project: ImageGenerationProject;
  settings?: Settings;
  target?: ImageGenerationTarget;
  spec?: Pick<VideoSpec, 'width' | 'height'>;
  manualApi?: { providerId: string; model: string; size: string };
}) {
  const resolved = useImageGenerationTarget(project, providedSettings);
  const settings = resolved.settings;
  const target = explicitTarget ?? resolved.target;

  if (!manualApi && target?.source === 'workflow') {
    return <WorkflowWarning workflowId={target.workflowId} settings={settings} />;
  }

  let description = settings
    ? uiText(
        '尚未配置可用的图片生成方式，请在「设置 → 图片生成」中选择生图模型或 ComfyUI 图片工作流。',
      )
    : uiText('正在读取图片生成配置。');
  if (manualApi) {
    const provider = settings?.providers.find((item) => item.id === manualApi.providerId);
    description = uiText(
      '线上 API：{0} / {1}\n尺寸：{2}\n手动模型仅按本次参数提交。',
      provider?.name ?? uiText('未选择服务'),
      manualApi.model || uiText('未填写模型'),
      manualApi.size,
    );
  } else if (target?.source === 'openai' && settings) {
    const choice = imageModelChoices(settings).find(
      ({ provider, model }) =>
        provider.id === target.modelRef.providerId && model.id === target.modelRef.modelId,
    );
    if (choice) {
      let size = target.size ?? uiText('按画幅自动匹配');
      try {
        if (spec) size = resolveApiImageSize(choice.model, spec, target.size);
      } catch {
        size = uiText('所选尺寸已不可用，请重新选择');
      }
      const references = choice.model.imageOptions?.supportsReferences
        ? uiText('支持参考图，最多 {0} 张', choice.model.imageOptions.maxReferences ?? 1)
        : uiText('不支持参考图');
      description = uiText(
        '线上 API：{0} / {1}\n模型：{2}\n尺寸：{3}\n{4}',
        choice.provider.name,
        choice.model.name || choice.model.model,
        choice.model.model,
        size,
        references,
      );
    } else {
      description = uiText('所选图片模型已停用或移除，请在生图设置中重新选择。');
    }
  }

  return (
    <span
      className="icon-button"
      role="img"
      tabIndex={0}
      title={description}
      aria-label={description}
    >
      <Info size={18} />
    </span>
  );
}
