import { uiText } from '../../renderer/i18n/text';
import type { Settings } from '../../shared/domain';
import { resolveComfyServiceId } from '../../shared/comfy-service-selection';
import { NativeSelect } from '../../components/ui/native-select';

/** 本次执行位置由调用方随任务提交；选择时不修改工作流绑定或系统默认服务。 */
export function ExecutionTarget({
  settings,
  workflowId,
  serviceId,
  onServiceChange,
  inheritLabel,
  compact = false,
}: {
  settings?: Settings;
  workflowId?: string;
  serviceId?: string;
  onServiceChange: (serviceId: string | undefined) => void;
  inheritLabel?: string;
  compact?: boolean;
}) {
  if (!settings) return null;
  const workflow = settings.workflows.find((item) => item.id === workflowId);
  const inheritedId = resolveComfyServiceId(settings.activeComfyServiceId, workflow?.serviceId);
  const resolvedId = resolveComfyServiceId(
    settings.activeComfyServiceId,
    workflow?.serviceId,
    serviceId,
  );
  const service = settings.services.find((item) => item.id === resolvedId);
  const inheritedService = settings.services.find((item) => item.id === inheritedId);
  return (
    <div className="execution-target">
      <label>
        <span>{compact ? uiText('执行') : uiText('执行位置')}</span>
        <NativeSelect
          selectedLabel={
            compact
              ? serviceId
                ? (service?.name ?? uiText('不可用'))
                : (inheritedService?.name ?? uiText('默认'))
              : undefined
          }
          aria-label={uiText('本次执行位置')}
          value={serviceId ?? ''}
          onChange={(event) => onServiceChange(event.target.value || undefined)}
        >
          <option value="">
            {inheritLabel ??
              `${workflow?.serviceId ? uiText('使用工作流指定服务') : uiText('使用系统默认服务')} · ${inheritedService?.name ?? uiText('尚未配置可用服务')}`}
          </option>
          {serviceId &&
            !settings.services.some((item) => item.id === serviceId && item.enabled) && (
              <option value={serviceId}>{uiText('本次指定服务不可用')}</option>
            )}
          {settings.services
            .filter((item) => item.enabled)
            .map((item) => (
              <option key={item.id} value={item.id}>
                {item.cloud || item.runningHub ? '☁ ' : ''}
                {item.name}
              </option>
            ))}
        </NativeSelect>
      </label>
      {service?.cloud && <small>{uiText('提交时按需开机，等待 ComfyUI 就绪后生成')}</small>}
      {service?.runningHub && (
        <small>{uiText('提交到 RunningHub 排队执行，按任务计费，无需开机')}</small>
      )}
    </div>
  );
}
