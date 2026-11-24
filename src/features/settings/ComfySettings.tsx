import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { Check, Cloud, Plus, Server, Trash2 } from 'lucide-react';
import type { ComfyService, Settings } from '../../shared/domain';
import { Badge } from '../../components/ui/badge';
import { Button, Empty, unwrap, type ViewProps } from '../../renderer/ui';
import { INSTANCE_STATUS } from '../cloud/types';
import { ComfyServiceEditor } from './ProviderEditor';
import { RemoveComfyConnectionDialog } from './RemoveComfyConnectionDialog';
import { SettingsSectionHeading } from './SettingsSectionHeading';

type ComfySettingsProps = ViewProps & {
  settings: Settings;
  onCloud?: () => void;
  onNotice: (message: string) => void;
};

export function ComfySettings({ settings, onCloud, onNotice, ...view }: ComfySettingsProps) {
  const [editingService, setEditingService] = useState<ComfyService | null>();
  const [removingService, setRemovingService] = useState<ComfyService>();
  const activeService = settings.services.find(
    (service) => service.id === settings.activeComfyServiceId,
  );

  function toggleDefaultService(service: ComfyService) {
    return view.run(async () => {
      const serviceId = settings.activeComfyServiceId === service.id ? undefined : service.id;
      await unwrap(window.studio.settings.setActiveComfyService({ serviceId }));
      await view.refresh();
      onNotice(
        serviceId
          ? uiText(
              '已将 {0} 设为默认 ComfyUI，继承默认的工作流将在新任务中使用此服务。',
              service.name,
            )
          : uiText('已取消系统默认服务，继承默认的工作流需重新设置默认服务后生成。'),
      );
    });
  }

  function testServiceConnection(service: ComfyService) {
    return view.run(async () => {
      const result = await unwrap(window.studio.settings.testComfy({ serviceId: service.id }));
      onNotice(uiText('{0} 连接成功，读取到 {1} 类节点。', service.name, result.nodeCount));
    });
  }

  return (
    <>
      <SettingsSectionHeading
        title={uiText('ComfyUI 服务')}
        description={uiText('连接本机或远程服务，为新任务选择执行位置。')}
      >
        <Button primary onClick={() => setEditingService(null)}>
          <Plus size={16} />
          {uiText('新增服务')}
        </Button>
      </SettingsSectionHeading>
      <section className="settings-summary" aria-label={uiText('默认 ComfyUI 服务')}>
        <Server size={19} />
        <strong>{uiText('系统默认服务')}</strong>
        <span>{activeService ? activeService.name : uiText('尚未设置默认服务')}</span>
      </section>
      {!settings.services.length ? (
        <Empty
          title={uiText('连接 ComfyUI')}
          description={uiText('添加本机或远程服务，然后导入图片与视频工作流。')}
        />
      ) : (
        <div className="settings-list">
          {settings.services.map((service) => {
            const cloudConnection = settings.cloudConnections?.[service.id];
            const isDefault = settings.activeComfyServiceId === service.id;
            return (
              <section
                className="panel settings-service"
                key={service.id}
                aria-label={uiText('ComfyUI 服务：{0}', service.name)}
              >
                <div className="section-heading">
                  <div>
                    <h3>
                      {service.name}
                      {service.cloud && (
                        <Badge variant="secondary">
                          <Cloud size={13} />
                          {uiText('云 GPU · 仙宫云')}
                        </Badge>
                      )}
                      {service.runningHub && (
                        <Badge variant="secondary">
                          <Cloud size={13} />
                          {uiText('云 GPU · RunningHub')}
                        </Badge>
                      )}
                    </h3>
                    <p className="muted settings-endpoint">
                      {service.colab ? uiText('生成时自动连接 Colab 运行时') : service.baseUrl}
                    </p>
                  </div>
                  {service.cloud || service.runningHub || service.colab ? (
                    <Button small onClick={onCloud} disabled={!onCloud}>
                      {uiText('管理云 GPU')}
                    </Button>
                  ) : (
                    <Button small disabled={view.busy} onClick={() => setEditingService(service)}>
                      {uiText('编辑')}
                    </Button>
                  )}
                </div>
                {service.cloud && (
                  <div className="workflow-summary">
                    <span>
                      {uiText('账号：{0}', cloudConnection?.accountName ?? uiText('仙宫云'))}
                    </span>
                    <span>{uiText('实例：{0}', service.cloud.instanceId)}</span>
                    <span>GPU：{cloudConnection?.gpuModel ?? service.name}</span>
                    <span>
                      {uiText(INSTANCE_STATUS[cloudConnection?.status ?? '']) ??
                        uiText('尚未读取状态')}
                    </span>
                    <span>{uiText('由云 GPU 管理 · 只读')}</span>
                  </div>
                )}
                {service.runningHub && (
                  <div className="workflow-summary">
                    <span>{uiText('按任务排队计费，无需开机')}</span>
                    <span>{uiText('由云 GPU 管理 · 只读')}</span>
                  </div>
                )}
                <div className="settings-service-actions">
                  <Badge variant="secondary">
                    {service.enabled ? uiText('已启用') : uiText('已停用')}
                  </Badge>
                  <div className="row">
                    <Button
                      small
                      primary={isDefault}
                      disabled={view.busy || !service.enabled}
                      aria-pressed={isDefault}
                      title={
                        isDefault
                          ? uiText('取消系统默认服务')
                          : uiText('供使用系统默认服务的工作流执行新任务')
                      }
                      onClick={() => toggleDefaultService(service)}
                    >
                      {isDefault ? (
                        <>
                          <Check size={14} />
                          {uiText('默认')}
                        </>
                      ) : (
                        uiText('设为默认')
                      )}
                    </Button>
                    <Button
                      small
                      disabled={view.busy}
                      onClick={() => testServiceConnection(service)}
                    >
                      {uiText('测试连接')}
                    </Button>
                    <Button small disabled={view.busy} onClick={() => setRemovingService(service)}>
                      <Trash2 size={14} />
                      {uiText('删除')}
                    </Button>
                  </div>
                </div>
              </section>
            );
          })}
        </div>
      )}
      {editingService !== undefined && (
        <ComfyServiceEditor
          service={editingService ?? undefined}
          onClose={() => setEditingService(undefined)}
          {...view}
        />
      )}
      {removingService && (
        <RemoveComfyConnectionDialog
          service={removingService}
          onClose={() => setRemovingService(undefined)}
          onNotice={onNotice}
          {...view}
        />
      )}
    </>
  );
}
