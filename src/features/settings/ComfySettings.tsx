import { useState } from 'react';
import { Check, Cloud, Plus, Server, Trash2 } from 'lucide-react';
import type { ComfyService, Settings } from '../../shared/domain';
import { Badge } from '../../components/ui/badge';
import { Button, Empty, Modal, unwrap, type ViewProps } from '../../renderer/ui';
import { INSTANCE_STATUS } from '../cloud/types';
import { ComfyServiceEditor } from './ProviderEditor';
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
          ? `已将 ${service.name} 设为默认 ComfyUI，继承默认的工作流将在新任务中使用此服务。`
          : '已取消系统默认服务，继承默认的工作流需重新设置默认服务后生成。',
      );
    });
  }

  function testServiceConnection(service: ComfyService) {
    return view.run(async () => {
      const result = await unwrap(window.studio.settings.testComfy({ serviceId: service.id }));
      onNotice(`${service.name} 连接成功，读取到 ${result.nodeCount} 类节点。`);
    });
  }

  function closeRemovalDialog() {
    if (!view.busy) setRemovingService(undefined);
  }

  function removeService() {
    const service = removingService;
    if (!service) return;
    return view.run(async () => {
      await unwrap(
        window.studio.settings.removeComfyService({
          serviceId: service.id,
          revision: service.revision,
        }),
      );
      setRemovingService(undefined);
      await view.refresh();
      onNotice(`已删除 ${service.name}。`);
    });
  }

  return (
    <>
      <SettingsSectionHeading
        title="ComfyUI 服务"
        description="连接本机或远程服务，为新任务选择执行位置。"
      >
        <Button primary onClick={() => setEditingService(null)}>
          <Plus size={16} />
          新增服务
        </Button>
      </SettingsSectionHeading>
      <section className="settings-summary" aria-label="默认 ComfyUI 服务">
        <Server size={19} />
        <strong>系统默认服务</strong>
        <span>{activeService ? activeService.name : '尚未设置默认服务'}</span>
      </section>
      {!settings.services.length ? (
        <Empty title="连接 ComfyUI" description="添加本机或远程服务，然后导入图片与视频工作流。" />
      ) : (
        <div className="settings-list">
          {settings.services.map((service) => {
            const cloudConnection = settings.cloudConnections?.[service.id];
            const isDefault = settings.activeComfyServiceId === service.id;
            return (
              <section
                className="panel settings-service"
                key={service.id}
                aria-label={`ComfyUI 服务：${service.name}`}
              >
                <div className="section-heading">
                  <div>
                    <h3>
                      {service.name}
                      {service.cloud && (
                        <Badge variant="secondary">
                          <Cloud size={13} />云 GPU · 仙宫云
                        </Badge>
                      )}
                      {service.runningHub && (
                        <Badge variant="secondary">
                          <Cloud size={13} />云 GPU · RunningHub
                        </Badge>
                      )}
                    </h3>
                    <p className="muted settings-endpoint">
                      {service.colab ? '生成时自动连接 Colab 运行时' : service.baseUrl}
                    </p>
                  </div>
                  {service.cloud || service.runningHub || service.colab ? (
                    <Button small onClick={onCloud} disabled={!onCloud}>
                      管理云 GPU
                    </Button>
                  ) : (
                    <Button small disabled={view.busy} onClick={() => setEditingService(service)}>
                      编辑
                    </Button>
                  )}
                </div>
                {service.cloud && (
                  <div className="workflow-summary">
                    <span>账号：{cloudConnection?.accountName ?? '仙宫云'}</span>
                    <span>实例：{service.cloud.instanceId}</span>
                    <span>GPU：{cloudConnection?.gpuModel ?? service.name}</span>
                    <span>{INSTANCE_STATUS[cloudConnection?.status ?? ''] ?? '尚未读取状态'}</span>
                    <span>由云 GPU 管理 · 只读</span>
                  </div>
                )}
                {service.runningHub && (
                  <div className="workflow-summary">
                    <span>按任务排队计费，无需开机</span>
                    <span>由云 GPU 管理 · 只读</span>
                  </div>
                )}
                <div className="settings-service-actions">
                  <Badge variant="secondary">{service.enabled ? '已启用' : '已停用'}</Badge>
                  <div className="row">
                    <Button
                      small
                      primary={isDefault}
                      disabled={view.busy || !service.enabled}
                      aria-pressed={isDefault}
                      title={
                        isDefault ? '取消系统默认服务' : '供使用系统默认服务的工作流执行新任务'
                      }
                      onClick={() => toggleDefaultService(service)}
                    >
                      {isDefault ? (
                        <>
                          <Check size={14} />
                          默认
                        </>
                      ) : (
                        '设为默认'
                      )}
                    </Button>
                    <Button
                      small
                      disabled={view.busy}
                      onClick={() => testServiceConnection(service)}
                    >
                      测试连接
                    </Button>
                    <Button small disabled={view.busy} onClick={() => setRemovingService(service)}>
                      <Trash2 size={14} />
                      删除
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
        <Modal title="删除 ComfyUI 连接" onClose={closeRemovalDialog}>
          <p>删除“{removingService.name}”？</p>
          <p className="muted">
            删除后将从服务列表移除。已有素材、任务历史和工作流会保留，绑定此连接的工作流需要重新选择服务。
            {removingService.cloud ? '此操作不会关机或销毁云实例，运行中的实例仍可能计费。' : ''}
          </p>
          <div className="modal-actions">
            <Button disabled={view.busy} onClick={closeRemovalDialog}>
              取消
            </Button>
            <Button primary disabled={view.busy} onClick={removeService}>
              确认删除
            </Button>
          </div>
        </Modal>
      )}
    </>
  );
}
