/**
 * 从项目素材选图片：按角色、场景、道具分组，只列已生成图片的素材；用采用的版本，没有采用时用最新一张。
 */
import { uiText } from '../../renderer/i18n/text';
import { MediaImage, Modal } from '../../renderer/ui';
import type { Workspace } from '../../shared/domain';

const GROUPS: { type: 'character' | 'scene' | 'prop'; label: string }[] = [
  { type: 'character', label: '角色' },
  { type: 'scene', label: '场景' },
  { type: 'prop', label: '道具' },
];

export function AssetImagePicker({
  workspace,
  onPick,
  onClose,
}: {
  workspace: Workspace;
  onPick: (versionId: string) => void;
  onClose: () => void;
}) {
  function imageVersion(assetId: string, adoptedVersionId?: string) {
    const versions = workspace.assetVersions.filter((version) => version.assetId === assetId);
    return versions.find((version) => version.id === adoptedVersionId) ?? versions.at(-1);
  }

  const groups = GROUPS.map((group) => ({
    ...group,
    items: workspace.assets.flatMap((asset) => {
      if (asset.type !== group.type || asset.deletedAt) return [];
      const version = imageVersion(asset.id, asset.adoptedVersionId);
      return version ? [{ asset, version }] : [];
    }),
  })).filter((group) => group.items.length);

  return (
    <Modal title={uiText('从项目素材选图片')} onClose={onClose} wide>
      {!groups.length && <p className="cover-muted">{uiText('项目里还没有生成过图片的素材。')}</p>}
      {groups.map((group) => (
        <section key={group.type} className="cover-picker-group">
          <h3>{uiText(group.label)}</h3>
          <div className="cover-picker-grid">
            {group.items.map(({ asset, version }) => (
              <button
                type="button"
                key={asset.id}
                aria-label={asset.name}
                onClick={() => onPick(version.id)}
              >
                <MediaImage fileId={version.fileId} alt={asset.name} />
                <span>{asset.name}</span>
              </button>
            ))}
          </div>
        </section>
      ))}
    </Modal>
  );
}
