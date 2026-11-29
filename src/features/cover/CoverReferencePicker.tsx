/**
 * 参考素材选择器（对齐工具箱「图片生成」的素材选择弹窗）：
 * - 顶栏提供搜索框与「本地上传」按钮；
 * - 网格展示本项目所有带图片的素材（角色 / 场景 / 道具），支持多选后点击「加入所选 (N)」一次加入。
 */
import { uiText } from '../../renderer/i18n/text';
import { useState } from 'react';
import { Upload } from 'lucide-react';
import { toast } from 'sonner';
import { Button, MediaImage, Modal, unwrap } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import type { ReferenceImage, Workspace } from '../../shared/domain';
import { ASSET_TYPE_LABELS, LIBRARY_IMAGE_TYPES } from '../../shared/asset-content';
import { assetImageChoices } from '../../shared/asset-editing';

const MAX_SELECTED_ASSETS = 12;

export function CoverReferencePicker({
  workspace,
  existingVersionIds,
  onPickAssets,
  onUploadedReferences,
  onClose,
}: {
  workspace: Workspace;
  existingVersionIds: string[];
  onPickAssets: (versionIds: string[]) => void;
  onUploadedReferences: (images: ReferenceImage[]) => void;
  onClose: () => void;
}) {
  const [search, setSearch] = useState('');
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [uploading, setUploading] = useState(false);

  const allItems = LIBRARY_IMAGE_TYPES.flatMap((type) =>
    assetImageChoices(workspace, type).map((choice) => ({
      ...choice,
      typeLabel: ASSET_TYPE_LABELS[type],
    })),
  );
  const keyword = search.trim().toLowerCase();
  const visible = allItems.filter(
    (item) =>
      !keyword ||
      item.name.toLowerCase().includes(keyword) ||
      uiText(item.typeLabel).toLowerCase().includes(keyword),
  );

  const remainingSlots = Math.max(0, MAX_SELECTED_ASSETS - existingVersionIds.length);

  function toggle(versionId: string) {
    if (existingVersionIds.includes(versionId)) return;
    setSelectedIds((current) =>
      current.includes(versionId)
        ? current.filter((id) => id !== versionId)
        : current.length >= remainingSlots
          ? current
          : [...current, versionId],
    );
  }

  async function uploadLocal() {
    if (uploading) return;
    setUploading(true);
    try {
      const images = await unwrap(
        window.studio.images.uploadReferences({ projectId: workspace.project.id }),
      );
      if (images?.length) {
        onUploadedReferences(images);
        onClose();
      }
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
    } finally {
      setUploading(false);
    }
  }

  function confirmSelection() {
    if (uploading || !selectedIds.length) return;
    onPickAssets(selectedIds);
    onClose();
  }

  return (
    <Modal
      title={uiText('选择参考素材')}
      headerActions={
        <>
          <Input
            className="h-7 w-[clamp(5rem,18vw,9rem)] px-2 text-xs md:text-xs"
            type="search"
            aria-label={uiText('搜索素材')}
            placeholder={uiText('搜索素材')}
            value={search}
            disabled={uploading}
            onChange={(event) => setSearch(event.target.value)}
          />
          <Button small disabled={uploading} onClick={() => void uploadLocal()}>
            <Upload size={14} />
            {uploading ? uiText('正在导入…') : uiText('本地上传')}
          </Button>
        </>
      }
      onClose={() => {
        if (!uploading) onClose();
      }}
    >
      <div className="favorites-grid favorite-picker-grid" aria-label={uiText('可选参考素材')}>
        {visible.map((item) => {
          const alreadyAdded = existingVersionIds.includes(item.versionId);
          const selected = selectedIds.includes(item.versionId);
          return (
            <article className="favorites-card" key={item.assetId}>
              <button
                type="button"
                className="favorites-cover"
                aria-label={uiText('选择素材 {0}', item.name)}
                aria-pressed={selected || alreadyAdded}
                disabled={
                  uploading || alreadyAdded || (!selected && selectedIds.length >= remainingSlots)
                }
                title={
                  !selected && !alreadyAdded && remainingSlots === 0
                    ? uiText('参考素材已达上限（最多 {0} 项）', MAX_SELECTED_ASSETS)
                    : undefined
                }
                onClick={() => toggle(item.versionId)}
              >
                <MediaImage fileId={item.fileId} alt={item.name} />
              </button>
              <div className="favorites-caption">
                <span>{item.name}</span>
                <span>
                  {alreadyAdded
                    ? uiText('已添加')
                    : selected
                      ? uiText('已选择')
                      : uiText(item.typeLabel)}
                </span>
              </div>
            </article>
          );
        })}
        {!visible.length && (
          <p className="muted favorite-picker-empty">
            {keyword
              ? uiText('没有匹配的素材。')
              : uiText('项目里还没有带图片的素材，可点右上角「本地上传」。')}
          </p>
        )}
      </div>
      <div className="favorite-picker-actions">
        <Button small disabled={uploading} onClick={onClose}>
          {uiText('取消')}
        </Button>
        <Button
          small
          primary
          disabled={uploading || !selectedIds.length}
          onClick={confirmSelection}
        >
          {uiText('加入所选 ({0})', selectedIds.length)}
        </Button>
      </div>
    </Modal>
  );
}
