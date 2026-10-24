import React, { useState } from 'react';
import type { Settings } from '../../shared/domain';
import { NativeSelect } from '../../components/ui/native-select';
import { unwrap } from '../../renderer/ui';

export function ExecutionTarget({
  settings,
  workflowId,
}: {
  settings?: Settings;
  workflowId?: string;
}) {
  const [pending, setPending] = useState(false),
    [error, setError] = useState('');
  if (!settings) return null;
  const workflow = settings.workflows.find((w) => w.id === workflowId),
    id = settings.activeComfyServiceId || workflow?.serviceId || '',
    service = settings.services.find((s) => s.id === id);
  return (
    <div className="execution-target">
      <label>
        执行位置
        <NativeSelect
          aria-label="本次执行位置"
          value={id}
          disabled={pending}
          onChange={async (e) => {
            setPending(true);
            setError('');
            try {
              await unwrap(
                window.studio.settings.setActiveComfyService({
                  serviceId: e.target.value || undefined,
                }),
              );
            } catch (e) {
              setError(e instanceof Error ? e.message : String(e));
            } finally {
              setPending(false);
            }
          }}
        >
          <option value="">按工作流绑定的服务</option>
          {settings.services
            .filter((s) => s.enabled)
            .map((s) => (
              <option key={s.id} value={s.id}>
                {s.cloud ? '☁ ' : ''}
                {s.name}
              </option>
            ))}
        </NativeSelect>
      </label>
      {service?.cloud && <small>提交时按需开机，等待 ComfyUI 就绪后生成</small>}
      {error && <small className="inline-error">{error}</small>}
    </div>
  );
}
