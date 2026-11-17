import { useCallback, useState } from 'react';
import {
  ChevronDown,
  Check,
  FileText,
  ImagePlus,
  Library,
  MoreHorizontal,
  Plus,
  Trash2,
} from 'lucide-react';
import { ActionMenu, type MenuAction } from '../../components/action-menu/ActionMenu';
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '../../components/ui/dialog';
import { Button, mediaUrl } from '../../renderer/ui';
import {
  cardColors,
  GRAPHIC_TEMPLATES,
  type GraphicAsset,
  type GraphicTemplate,
  type SharedGraphicAsset,
} from './graphics';

/** 拖动图文素材时 dataTransfer 里的类型，值为素材 id。 */
export const GRAPHIC_DRAG_TYPE = 'application/x-mk-graphic-asset';

/**
 * 剪辑素材栏的「图文」页：从剧本提取的图文、手动新建的文字图文和导入的图片。
 * 单击选中后在属性面板修改；拖到图文轨放到落点，双击放到播放头处（图文 1）。
 */
export function GraphicLibrary({
  assets,
  sharedAssets,
  selectedId,
  busy,
  onExtract,
  onCreate,
  onImportImage,
  onSelect,
  onInsert,
  onRemove,
  onShare,
  onCopyShared,
  onRemoveShared,
}: {
  assets: GraphicAsset[];
  sharedAssets: SharedGraphicAsset[];
  selectedId: string;
  busy: boolean;
  onExtract: () => void;
  onCreate: (template: Exclude<GraphicTemplate, 'image'>) => void;
  onImportImage: () => void;
  onSelect: (asset: GraphicAsset) => void;
  onInsert: (asset: GraphicAsset) => void;
  onRemove: (asset: GraphicAsset) => void;
  onShare: (asset: GraphicAsset) => void;
  onCopyShared: (assets: SharedGraphicAsset[]) => Promise<boolean>;
  onRemoveShared: (asset: SharedGraphicAsset) => void;
}) {
  const [createMenu, setCreateMenu] = useState<{ left: number; top: number }>();
  const [sharedOpen, setSharedOpen] = useState(false);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [assetMenu, setAssetMenu] = useState<{
    id: string;
    left: number;
    top: number;
    actions: MenuAction[];
  }>();
  const closeCreateMenu = useCallback(() => setCreateMenu(undefined), []);
  const closeAssetMenu = useCallback(() => setAssetMenu(undefined), []);
  const fromScript = assets.filter((asset) => asset.origin === 'script');
  const manual = assets.filter((asset) => asset.origin === 'manual');
  const checkedAssets = sharedAssets.filter((shared) => checkedIds.includes(shared.id));

  function toggleSharedAsset(sharedId: string) {
    setCheckedIds((previous) =>
      previous.includes(sharedId)
        ? previous.filter((id) => id !== sharedId)
        : [...previous, sharedId],
    );
  }

  async function importSharedAssets() {
    if (!checkedAssets.length || busy) return;
    if (await onCopyShared(checkedAssets)) setSharedOpen(false);
  }

  function renderMenuButton(id: string, name: string, actions: MenuAction[]) {
    return (
      <button
        className="edit-graphic-action"
        disabled={busy}
        aria-label={`图文操作：${name}`}
        aria-haspopup="menu"
        aria-expanded={assetMenu?.id === id}
        title="更多操作"
        onClick={(event) => {
          const bounds = event.currentTarget.getBoundingClientRect();
          setCreateMenu(undefined);
          setAssetMenu({ id, left: bounds.right - 140, top: bounds.bottom + 4, actions });
        }}
      >
        <MoreHorizontal size={14} />
      </button>
    );
  }

  function renderCard(asset: GraphicAsset) {
    const label = GRAPHIC_TEMPLATES[asset.template].label;
    const text = asset.lines.map((line) => line.text).join(' / ');
    const name = asset.template === 'image' ? (asset.image?.name ?? '图片') : text;
    return (
      <div
        key={asset.id}
        className={`edit-graphic-asset ${selectedId === asset.id ? 'selected' : ''}`}
      >
        <button
          className="edit-graphic-asset-preview"
          disabled={busy}
          draggable={!busy}
          onDragStart={(event) => {
            event.dataTransfer.setData(GRAPHIC_DRAG_TYPE, asset.id);
            event.dataTransfer.effectAllowed = 'copy';
          }}
          onClick={() => onSelect(asset)}
          onDoubleClick={() => onInsert(asset)}
          aria-label={`图文素材：${label} ${name}`}
          aria-pressed={selectedId === asset.id}
          title={`${asset.hint ? asset.hint + '\n' : ''}${name}
单击修改，拖到图文轨放到落点，双击放到播放头处`}
        >
          <GraphicThumbnail asset={asset} />
          <span className="edit-graphic-asset-name">
            <strong>{label}</strong>
            {asset.hint ?? name}
          </span>
        </button>
        <div className="edit-graphic-actions" data-open={assetMenu?.id === asset.id}>
          {renderMenuButton(asset.id, name, [
            { label: '存入项目共享', onSelect: () => onShare(asset) },
            { label: '删除图文素材', onSelect: () => onRemove(asset) },
          ])}
        </div>
      </div>
    );
  }

  function renderSharedCard(shared: SharedGraphicAsset) {
    const asset = shared.asset;
    const label = GRAPHIC_TEMPLATES[asset.template].label;
    const name =
      asset.template === 'image'
        ? (asset.image?.name ?? '图片')
        : asset.lines.map((line) => line.text).join(' / ');
    return (
      <div
        className={`edit-graphic-asset shared ${checkedIds.includes(shared.id) ? 'selected' : ''}`}
        key={shared.id}
      >
        <button
          className="edit-graphic-asset-preview"
          title={`选择图文：${name}`}
          aria-label={`选择共享图文：${name}`}
          aria-pressed={checkedIds.includes(shared.id)}
          disabled={busy}
          onClick={() => toggleSharedAsset(shared.id)}
        >
          <GraphicThumbnail asset={asset} />
          <span className="edit-graphic-check" aria-hidden="true">
            {checkedIds.includes(shared.id) && <Check size={12} />}
          </span>
          <span className="edit-graphic-asset-name">
            <strong>{label}</strong>
            {name}
          </span>
        </button>
        <div className="edit-graphic-actions" data-open={assetMenu?.id === shared.id}>
          <button
            className="edit-graphic-action"
            disabled={busy}
            aria-label={`删除共享图文：${name}`}
            title="删除共享图文"
            onClick={() => onRemoveShared(shared)}
          >
            <Trash2 size={13} />
          </button>
        </div>
      </div>
    );
  }

  return (
    <div className="edit-graphic-library">
      <div className="edit-library-toolbar">
        <button
          className="edit-library-tool"
          disabled={busy}
          onClick={onExtract}
          title="读出剧本里的【图文：…】标记，生成图文素材"
        >
          <FileText size={13} />
          从剧本提取
        </button>
        <button
          className="edit-library-tool"
          disabled={busy}
          aria-label="新建图文"
          aria-haspopup="menu"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setAssetMenu(undefined);
            setCreateMenu({ left: rect.left, top: rect.bottom + 4 });
          }}
        >
          <Plus size={13} />
          新建
          <ChevronDown size={12} />
        </button>
        <button
          className="edit-library-tool"
          disabled={busy}
          onClick={onImportImage}
          title="导入 logo、徽章等图片"
        >
          <ImagePlus size={13} />
          图片
        </button>
        <Dialog
          open={sharedOpen}
          onOpenChange={(open) => {
            if (busy) return;
            setSharedOpen(open);
            if (open) setCheckedIds([]);
          }}
        >
          <DialogTrigger
            render={<button className="edit-library-tool" disabled={busy} />}
            aria-label="从项目共享导入"
            title="从项目共享复制图文到本集"
            onClick={() => {
              setCreateMenu(undefined);
              setAssetMenu(undefined);
            }}
          >
            <Library size={13} />
            共享导入
          </DialogTrigger>
          <DialogContent className="edit-shared-graphic-dialog flex max-h-[80vh] w-[min(680px,calc(100vw-32px))] max-w-none flex-col sm:max-w-none">
            <DialogHeader>
              <DialogTitle>从项目共享导入</DialogTitle>
              <DialogDescription>
                可多选图文，确定后复制到本集，后续修改互不影响。
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 overflow-y-auto">
              {sharedAssets.length ? (
                <div className="edit-graphic-grid">{sharedAssets.map(renderSharedCard)}</div>
              ) : (
                <p className="muted">暂无共享图文。在本集卡片的「⋯」菜单中选择「存入项目共享」。</p>
              )}
            </div>
            <DialogFooter>
              <span className="muted mr-auto self-center">已选 {checkedAssets.length} 个</span>
              <Button disabled={busy} onClick={() => setSharedOpen(false)}>
                取消
              </Button>
              <Button
                primary
                disabled={busy || !checkedAssets.length}
                onClick={() => void importSharedAssets()}
              >
                {busy ? '正在导入…' : '确定导入'}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
      <div className="edit-source-list">
        {!assets.length && (
          <p className="muted">
            在剧本里写【图文：文字卡｜第一行｜第二行】后点“从剧本提取”，或新建文字、导入图片。
          </p>
        )}
        {!!fromScript.length && (
          <>
            <span className="edit-source-list-title">剧本提取（{fromScript.length}）</span>
            <div className="edit-graphic-grid">{fromScript.map(renderCard)}</div>
          </>
        )}
        {!!manual.length && (
          <>
            <span className="edit-source-list-title">我的图文（{manual.length}）</span>
            <div className="edit-graphic-grid">{manual.map(renderCard)}</div>
          </>
        )}
      </div>
      {createMenu && (
        <ActionMenu
          left={createMenu.left}
          top={createMenu.top}
          label="新建图文"
          actions={(['card', 'corner', 'title'] as const).map((template) => ({
            label: `新建${GRAPHIC_TEMPLATES[template].label}`,
            onSelect: () => onCreate(template),
          }))}
          onClose={closeCreateMenu}
        />
      )}
      {assetMenu && !busy && (
        <ActionMenu
          left={assetMenu.left}
          top={assetMenu.top}
          label="图文操作"
          actions={assetMenu.actions}
          onClose={closeAssetMenu}
        />
      )}
    </div>
  );
}

/** 素材卡片上的缩略样式：图片显示图片，文字按模板画成小色块，看得出是哪种图文。 */
function GraphicThumbnail({ asset }: { asset: GraphicAsset }) {
  if (asset.template === 'image' && asset.image)
    return (
      <span className="edit-graphic-thumb image">
        <img src={mediaUrl(asset.image.fileId)} alt="" />
      </span>
    );
  const colors = cardColors(asset);
  return (
    <span className={`edit-graphic-thumb ${asset.template}`}>
      {asset.lines.slice(0, 3).map((line) => (
        <span
          key={line.id}
          className="edit-graphic-thumb-line"
          style={
            asset.template === 'card' ? { background: colors.fill, color: colors.text } : undefined
          }
        >
          {line.text}
        </span>
      ))}
    </span>
  );
}
