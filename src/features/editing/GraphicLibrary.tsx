import { useCallback, useState } from 'react';
import { ChevronDown, FileText, ImagePlus, Plus, X } from 'lucide-react';
import { ActionMenu } from '../../components/action-menu/ActionMenu';
import { mediaUrl } from '../../renderer/ui';
import { cardColors, GRAPHIC_TEMPLATES, type GraphicAsset, type GraphicTemplate } from './graphics';

/** 拖动图文素材时 dataTransfer 里的类型，值为素材 id。 */
export const GRAPHIC_DRAG_TYPE = 'application/x-mk-graphic-asset';

/**
 * 剪辑素材栏的「图文」页：从剧本提取的图文、手动新建的文字图文和导入的图片。
 * 单击选中后在属性面板修改；拖到图文轨放到落点，双击放到播放头处（图文 1）。
 */
export function GraphicLibrary({
  assets,
  selectedId,
  busy,
  onExtract,
  onCreate,
  onImportImage,
  onSelect,
  onInsert,
  onRemove,
}: {
  assets: GraphicAsset[];
  selectedId: string;
  busy: boolean;
  onExtract: () => void;
  onCreate: (template: Exclude<GraphicTemplate, 'image'>) => void;
  onImportImage: () => void;
  onSelect: (asset: GraphicAsset) => void;
  onInsert: (asset: GraphicAsset) => void;
  onRemove: (asset: GraphicAsset) => void;
}) {
  const [createMenu, setCreateMenu] = useState<{ left: number; top: number }>();
  const closeCreateMenu = useCallback(() => setCreateMenu(undefined), []);
  const fromScript = assets.filter((asset) => asset.origin === 'script');
  const manual = assets.filter((asset) => asset.origin === 'manual');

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
        <button
          className="edit-graphic-asset-remove"
          disabled={busy}
          aria-label={`删除图文素材：${name}`}
          title="从素材栏删除（不影响时间轴上已放的图文）"
          onClick={() => onRemove(asset)}
        >
          <X size={13} />
        </button>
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
