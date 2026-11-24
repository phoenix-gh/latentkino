import { uiText } from '../../renderer/i18n/text';
import { Button, Modal, unwrap, type ViewProps } from '../../renderer/ui';
import type { ComfyService } from '../../shared/domain';

export function RemoveComfyConnectionDialog({
  service,
  onClose,
  onNotice,
  ...view
}: ViewProps & {
  service: ComfyService;
  onClose: () => void;
  onNotice: (message: string) => void;
}) {
  function closeRemovalDialog() {
    if (!view.busy) onClose();
  }

  function removeService() {
    return view.run(async () => {
      await unwrap(
        window.studio.settings.removeComfyService({
          serviceId: service.id,
          revision: service.revision,
        }),
      );
      onClose();
      await view.refresh();
      onNotice(uiText('已删除 {0}。', service.name));
    });
  }

  return (
    <Modal title={uiText('删除 ComfyUI 连接')} onClose={closeRemovalDialog}>
      <p>{uiText('删除“{0}”？', service.name)}</p>
      <p className="muted">
        {uiText(
          '删除后将从服务列表移除。已有素材、任务历史和工作流会保留，绑定此连接的工作流需要重新选择服务。',
        )}
        {service.cloud || service.colab
          ? ' ' + uiText('此操作不会关机或销毁云实例，运行中的实例仍可能计费。')
          : ''}
      </p>
      <div className="modal-actions">
        <Button disabled={view.busy} onClick={closeRemovalDialog}>
          {uiText('取消')}
        </Button>
        <Button primary disabled={view.busy} onClick={removeService}>
          {uiText('确认删除')}
        </Button>
      </div>
    </Modal>
  );
}
