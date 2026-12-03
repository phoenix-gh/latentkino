import { uiText } from '../../renderer/i18n/text';
import { useCallback, useState, type ReactNode } from 'react';
import type { AssetImageChoice } from '../../shared/asset-editing';
import {
  ChevronDown,
  Check,
  FileText,
  ImagePlus,
  Library,
  MoreHorizontal,
  Pencil,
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
  graphicLabel,
  GRAPHIC_TEMPLATES,
  type GraphicAsset,
  type GraphicTemplate,
  type SharedGraphicAsset,
} from './graphics';
import { createMotionFromPreset, listMotionPresets } from './motion-presets';
import { MotionGraphicStage } from './MotionGraphicStage';

/** 拖动图文素材时 dataTransfer 里的类型，值为素材 id。 */
export const GRAPHIC_DRAG_TYPE = 'application/x-mk-graphic-asset';
/** 拖动内置动态模板到时间轴时 dataTransfer 里的类型，值为预设 id。 */
export const MOTION_PRESET_DRAG_TYPE = 'application/x-mk-motion-preset';
/** 预构建内置动态图文模板缩略图定义，避免每次重渲染重新解析与重置沙箱引用。 */
const GRAPHIC_MOTION_PRESETS = listMotionPresets('graphic').map((preset) => ({
  preset,
  motion: createMotionFromPreset(preset.id)!,
  durationUs: Math.round(preset.defaultDurationSeconds * 1e6),
}));

/**
 * 剪辑素材栏的「图文」页：从剧本提取的图文、手动新建的文字图文和导入的图片。
 * 单击选中后在属性面板修改；拖到图文轨放到落点，双击放到播放头处（图文 1）。
 */
export function GraphicLibrary({
  assets,
  sharedAssets,
  sharedImages,
  selectedId,
  busy,
  onExtract,
  onCreate,
  onCreateCanvas,
  onInsertMotionPreset,
  onEditCanvas,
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
  sharedImages: AssetImageChoice[];
  selectedId: string;
  busy: boolean;
  onExtract: () => void;
  onCreate: (template: Exclude<GraphicTemplate, 'image'>) => void;
  onCreateCanvas: () => void;
  onInsertMotionPreset?: (presetId: string) => void;
  onEditCanvas: (asset: GraphicAsset) => void;
  onImportImage: () => void;
  onSelect: (asset: GraphicAsset) => void;
  onInsert: (asset: GraphicAsset) => void;
  onRemove: (asset: GraphicAsset) => void;
  onShare: (asset: GraphicAsset) => void;
  onCopyShared: (sharedIds: string[], versionIds: string[]) => Promise<boolean>;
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
  const checkedImages = sharedImages.filter((image) => checkedIds.includes(image.versionId));
  const selectedCount = checkedAssets.length + checkedImages.length;

  function toggleSharedAsset(sharedId: string) {
    setCheckedIds((previous) =>
      previous.includes(sharedId)
        ? previous.filter((id) => id !== sharedId)
        : [...previous, sharedId],
    );
  }

  async function importSharedAssets() {
    if (!selectedCount || busy) return;
    if (
      await onCopyShared(
        checkedAssets.map((shared) => shared.id),
        checkedImages.map((image) => image.versionId),
      )
    )
      setSharedOpen(false);
  }

  function renderMenuButton(id: string, name: string, actions: MenuAction[]) {
    return (
      <button
        className="edit-graphic-action"
        disabled={busy}
        aria-label={uiText('图文操作：{0}', name)}
        aria-haspopup="menu"
        aria-expanded={assetMenu?.id === id}
        title={uiText('更多操作')}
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
    const label = graphicLabel(asset);
    const text = asset.lines.map((line) => line.text).join(' / ');
    const name = asset.template === 'image' ? (asset.image?.name ?? uiText('图片')) : text;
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
          aria-label={uiText('图文素材：{0} {1}', uiText(label), name)}
          aria-pressed={selectedId === asset.id}
          title={uiText(
            '{0}{1}\n单击修改，拖到图文轨放到落点，双击放到播放头处',
            asset.hint ? asset.hint + '\n' : '',
            name,
          )}
        >
          <GraphicThumbnail asset={asset} />
          <span className="edit-graphic-asset-name">
            <strong>{uiText(label)}</strong>
            {asset.hint ?? name}
          </span>
        </button>
        <div className="edit-graphic-actions" data-open={assetMenu?.id === asset.id}>
          {asset.canvas && (
            <button
              className="edit-graphic-action"
              disabled={busy}
              aria-label={uiText('编辑子画布：{0}', name)}
              title={uiText('编辑子画布')}
              onClick={() => onEditCanvas(asset)}
            >
              <Pencil size={14} />
            </button>
          )}
          {renderMenuButton(asset.id, name, [
            { label: uiText('存入项目共享'), onSelect: () => onShare(asset) },
            { label: uiText('删除图文素材'), onSelect: () => onRemove(asset) },
          ])}
        </div>
      </div>
    );
  }

  function renderSharedCard(shared: SharedGraphicAsset) {
    const asset = shared.asset;
    const label = graphicLabel(asset);
    const name =
      asset.template === 'image'
        ? (asset.image?.name ?? uiText('图片'))
        : asset.lines.map((line) => line.text).join(' / ');
    return renderChoice(shared.id, name, label, <GraphicThumbnail asset={asset} />, () =>
      onRemoveShared(shared),
    );
  }

  function renderChoice(
    id: string,
    name: string,
    label: string,
    thumbnail: ReactNode,
    remove?: () => void,
  ) {
    const selected = checkedIds.includes(id);
    return (
      <div className={`edit-graphic-asset shared ${selected ? 'selected' : ''}`} key={id}>
        <button
          className="edit-graphic-asset-preview"
          title={uiText('选择图文：{0}', name)}
          aria-label={uiText('选择共享图文：{0}', name)}
          aria-pressed={selected}
          disabled={busy}
          onClick={() => toggleSharedAsset(id)}
        >
          {thumbnail}
          <span className="edit-graphic-check" aria-hidden="true">
            {selected && <Check size={12} />}
          </span>
          <span className="edit-graphic-asset-name">
            <strong>{uiText(label)}</strong>
            {name}
          </span>
        </button>
        {remove && (
          <div className="edit-graphic-actions">
            <button
              className="edit-graphic-action"
              disabled={busy}
              aria-label={uiText('删除共享图文：{0}', name)}
              title={uiText('删除共享图文')}
              onClick={remove}
            >
              <Trash2 size={13} />
            </button>
          </div>
        )}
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
          title={uiText('读出剧本里的【图文：…】标记，生成图文素材')}
        >
          <FileText size={13} />
          {uiText('从剧本提取')}
        </button>
        <button
          className="edit-library-tool"
          disabled={busy}
          aria-label={uiText('新建图文')}
          aria-haspopup="menu"
          onClick={(event) => {
            const rect = event.currentTarget.getBoundingClientRect();
            setAssetMenu(undefined);
            setCreateMenu({ left: rect.left, top: rect.bottom + 4 });
          }}
        >
          <Plus size={13} />
          {uiText('新建')}
          <ChevronDown size={12} />
        </button>
        <button
          className="edit-library-tool"
          disabled={busy}
          onClick={onImportImage}
          title={uiText('导入 logo、徽章等图片')}
        >
          <ImagePlus size={13} />
          {uiText('图片')}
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
            aria-label={uiText('从项目共享导入')}
            title={uiText('从项目共享复制图文到本集')}
            onClick={() => {
              setCreateMenu(undefined);
              setAssetMenu(undefined);
            }}
          >
            <Library size={13} />
            {uiText('共享导入')}
          </DialogTrigger>
          <DialogContent className="edit-shared-graphic-dialog flex max-h-[80vh] w-[min(680px,calc(100vw-32px))] max-w-none flex-col sm:max-w-none">
            <DialogHeader>
              <DialogTitle>{uiText('从项目共享导入')}</DialogTitle>
              <DialogDescription>
                {uiText('可多选图文，确定后复制到本集，后续修改互不影响。')}
              </DialogDescription>
            </DialogHeader>
            <div className="min-h-0 overflow-y-auto">
              {!!sharedAssets.length && (
                <div className="edit-graphic-grid">{sharedAssets.map(renderSharedCard)}</div>
              )}
              {!!sharedImages.length && (
                <section>
                  <h3 className="edit-source-list-title">{uiText('其他')}</h3>
                  <div className="edit-graphic-grid">
                    {sharedImages.map((image) =>
                      renderChoice(
                        image.versionId,
                        image.name,
                        '图片',
                        <span className="edit-graphic-thumb image">
                          <img src={mediaUrl(image.fileId)} alt="" />
                        </span>,
                      ),
                    )}
                  </div>
                </section>
              )}
              {!sharedAssets.length && !sharedImages.length && (
                <p className="muted">
                  {uiText(
                    '暂无共享素材。可在共享素材页添加「其他」图片，或将本集图文存入项目共享。',
                  )}
                </p>
              )}
            </div>
            <DialogFooter>
              <span className="muted mr-auto self-center">
                {uiText('已选 {0} 个', selectedCount)}
              </span>
              <Button disabled={busy} onClick={() => setSharedOpen(false)}>
                {uiText('取消')}
              </Button>
              <Button
                primary
                disabled={busy || !selectedCount}
                onClick={() => void importSharedAssets()}
              >
                {busy ? uiText('正在导入…') : uiText('确定导入')}
              </Button>
            </DialogFooter>
          </DialogContent>
        </Dialog>
      </div>
      <div className="edit-source-list">
        {onInsertMotionPreset && (
          <>
            <span className="edit-source-list-title">
              {uiText('动态模板（{0}）', GRAPHIC_MOTION_PRESETS.length)}
            </span>
            <div className="edit-graphic-grid">
              {GRAPHIC_MOTION_PRESETS.map(({ preset, motion: previewMotion, durationUs }) => (
                <div className="edit-graphic-preset" key={preset.id}>
                  <button
                    className="edit-graphic-asset-preview"
                    draggable={!busy}
                    disabled={busy}
                    title={uiText(
                      '{0}（点击添加到播放头，或拖到图文轨）',
                      uiText(preset.description),
                    )}
                    aria-label={uiText('添加动态模板：{0}', uiText(preset.name))}
                    onClick={() => onInsertMotionPreset(preset.id)}
                    onDragStart={(event) => {
                      event.dataTransfer.setData(MOTION_PRESET_DRAG_TYPE, preset.id);
                      event.dataTransfer.effectAllowed = 'copy';
                    }}
                  >
                    <span
                      className="edit-graphic-thumb image"
                      style={{ position: 'relative', overflow: 'hidden' }}
                    >
                      <MotionGraphicStage
                        motion={previewMotion}
                        graphicId={`preset-${preset.id}`}
                        localUs={Math.round(durationUs * 0.5)}
                        durationUs={durationUs}
                        fit="contain"
                        style={{ inset: 0, width: '100%', height: '100%' }}
                      />
                    </span>
                    <span className="edit-graphic-asset-name">
                      <strong>{uiText('动态模板')}</strong>
                      {uiText(preset.name)}
                    </span>
                  </button>
                </div>
              ))}
            </div>
          </>
        )}
        {!!fromScript.length && (
          <>
            <span className="edit-source-list-title">
              {uiText('剧本提取（{0}）', fromScript.length)}
            </span>
            <div className="edit-graphic-grid">{fromScript.map(renderCard)}</div>
          </>
        )}
        {!!manual.length && (
          <>
            <span className="edit-source-list-title">
              {uiText('我的图文（{0}）', manual.length)}
            </span>
            <div className="edit-graphic-grid">{manual.map(renderCard)}</div>
          </>
        )}
      </div>
      {createMenu && (
        <ActionMenu
          left={createMenu.left}
          top={createMenu.top}
          label={uiText('新建图文')}
          actions={[
            { label: uiText('自定义图文'), onSelect: onCreateCanvas },
            ...(['card', 'corner', 'title'] as const).map((template) => ({
              label: uiText('新建{0}', uiText(GRAPHIC_TEMPLATES[template].label)),
              onSelect: () => onCreate(template),
            })),
          ]}
          onClose={closeCreateMenu}
        />
      )}
      {assetMenu && !busy && (
        <ActionMenu
          left={assetMenu.left}
          top={assetMenu.top}
          label={uiText('图文操作')}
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
  if (asset.motion) {
    return (
      <span
        className="edit-graphic-thumb image"
        style={{ position: 'relative', overflow: 'hidden' }}
      >
        <MotionGraphicStage
          motion={asset.motion}
          graphicId={`asset-${asset.id}`}
          localUs={1_500_000}
          durationUs={3_000_000}
          fit="contain"
          style={{ inset: 0, width: '100%', height: '100%' }}
        />
      </span>
    );
  }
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
