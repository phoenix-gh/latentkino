/**
 * 从项目素材选图片，按图片类型分组展示有可用版本的素材。
 */
import { uiText } from '../../renderer/i18n/text';
import { MediaImage, Modal } from '../../renderer/ui';
import type { Workspace } from '../../shared/domain';
import { ASSET_TYPE_LABELS, LIBRARY_IMAGE_TYPES } from '../../shared/asset-content';
import { assetImageChoices } from '../../shared/asset-editing';

export function AssetImagePicker({
  workspace,
  onPick,
  onClose,
}: {
  workspace: Workspace;
  onPick: (versionId: string) => void;
  onClose: () => void;
}) {
  const groups = LIBRARY_IMAGE_TYPES.map((type) => ({
    type,
    items: assetImageChoices(workspace, type),
  })).filter((group) => group.items.length);

  return (
    <Modal title={uiText('从项目素材选图片')} onClose={onClose} wide>
      {!groups.length && <p className="cover-muted">{uiText('项目里还没有生成过图片的素材。')}</p>}
      {groups.map((group) => (
        <section key={group.type} className="cover-picker-group">
          <h3>{uiText(ASSET_TYPE_LABELS[group.type])}</h3>
          <div className="cover-picker-grid">
            {group.items.map((image) => (
              <button
                type="button"
                key={image.assetId}
                aria-label={image.name}
                onClick={() => onPick(image.versionId)}
              >
                <MediaImage fileId={image.fileId} alt={image.name} />
                <span>{image.name}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </Modal>
  );
}
