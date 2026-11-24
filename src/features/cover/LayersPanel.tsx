/**
 * 左侧栏“元素”：添加文字或图片，图层列表分“本集”“系列”两组（上层在前）。
 * 每行可显隐、双击重命名、拖动排序（只在本组内）；组合的成员标出所属组合。
 */
import { uiText } from '../../renderer/i18n/text';
import { useState, type DragEvent } from 'react';
import { Eye, EyeOff, Image as ImageIcon, ImagePlus, Type } from 'lucide-react';
import { Button } from '../../renderer/ui';

export interface LayerItem {
  id: string;
  name: string;
  kind: 'text' | 'image';
  hidden: boolean;
}

function LayerGroup(props: {
  title: string;
  scope: 'series' | 'episode';
  items: LayerItem[];
  groups: string[][];
  selected: string[];
  onSelect: (ids: string[], additive: boolean) => void;
  onToggleHidden: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onMoveTo: (id: string, index: number) => void;
}) {
  const [renaming, setRenaming] = useState<{ id: string; name: string }>();
  const [dragging, setDragging] = useState<string>();
  // 列表上层在前；数组里越靠后越在上层。
  const rows = [...props.items].reverse();

  function drop(event: DragEvent, targetId: string) {
    event.preventDefault();
    if (!dragging || dragging === targetId) return;
    const targetIndex = props.items.findIndex((item) => item.id === targetId);
    if (targetIndex >= 0) props.onMoveTo(dragging, targetIndex);
    setDragging(undefined);
  }

  function finishRename() {
    if (renaming?.name.trim()) props.onRename(renaming.id, renaming.name.trim());
    setRenaming(undefined);
  }

  return (
    <section className="cover-layer-group" aria-label={props.title}>
      <h3>{props.title}</h3>
      {!rows.length && <p className="cover-muted">{uiText('没有元素')}</p>}
      {rows.map((item) => {
        const groupIndex = props.groups.findIndex((group) => group.includes(item.id));
        return (
          <div
            key={item.id}
            className={`cover-layer-row${props.selected.includes(item.id) ? ' selected' : ''}${item.hidden ? ' hidden' : ''}`}
            draggable={!renaming}
            onDragStart={() => setDragging(item.id)}
            onDragOver={(event) => event.preventDefault()}
            onDrop={(event) => drop(event, item.id)}
          >
            {item.kind === 'text' ? <Type size={14} /> : <ImageIcon size={14} />}
            {renaming?.id === item.id ? (
              <input
                aria-label={uiText('图层名称')}
                autoFocus
                value={renaming.name}
                onChange={(event) => setRenaming({ id: item.id, name: event.target.value })}
                onBlur={finishRename}
                onKeyDown={(event) => {
                  if (event.key === 'Enter') finishRename();
                  if (event.key === 'Escape') setRenaming(undefined);
                }}
              />
            ) : (
              <button
                type="button"
                className="cover-layer-name"
                onClick={(event) =>
                  props.onSelect([item.id], event.shiftKey || event.ctrlKey || event.metaKey)
                }
                onDoubleClick={() => setRenaming({ id: item.id, name: item.name })}
              >
                {item.name}
              </button>
            )}
            {groupIndex >= 0 && (
              <span className="cover-layer-tag">{uiText('组合 {0}', groupIndex + 1)}</span>
            )}
            <button
              type="button"
              className="cover-icon-button"
              aria-label={
                item.hidden ? uiText('显示 {0}', item.name) : uiText('隐藏 {0}', item.name)
              }
              onClick={() => props.onToggleHidden(item.id)}
            >
              {item.hidden ? <EyeOff size={14} /> : <Eye size={14} />}
            </button>
          </div>
        );
      })}
    </section>
  );
}

export function LayersPanel(props: {
  episode: LayerItem[];
  series: LayerItem[];
  groups: string[][];
  selected: string[];
  busy: boolean;
  onSelect: (ids: string[], additive: boolean) => void;
  onToggleHidden: (id: string) => void;
  onRename: (id: string, name: string) => void;
  onMoveTo: (id: string, index: number) => void;
  onAddText: () => void;
  onAddLocalImage: () => void;
  onAddAssetImage: () => void;
}) {
  const [imageMenu, setImageMenu] = useState(false);
  const shared = {
    groups: props.groups,
    selected: props.selected,
    onSelect: props.onSelect,
    onToggleHidden: props.onToggleHidden,
    onRename: props.onRename,
    onMoveTo: props.onMoveTo,
  };
  return (
    <div className="cover-side-section">
      <div className="cover-add-row">
        <Button small disabled={props.busy} onClick={props.onAddText}>
          <Type size={14} />
          {uiText('添加文字')}
        </Button>
        <span className="cover-menu-anchor">
          <Button
            small
            disabled={props.busy}
            aria-haspopup="menu"
            aria-expanded={imageMenu}
            onClick={() => setImageMenu(!imageMenu)}
          >
            <ImagePlus size={14} />
            {uiText('添加图片')}
          </Button>
          {imageMenu && (
            <div className="cover-menu" role="menu">
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setImageMenu(false);
                  props.onAddLocalImage();
                }}
              >
                {uiText('本地文件')}
              </button>
              <button
                type="button"
                role="menuitem"
                onClick={() => {
                  setImageMenu(false);
                  props.onAddAssetImage();
                }}
              >
                {uiText('项目素材')}
              </button>
            </div>
          )}
        </span>
      </div>
      <LayerGroup title={uiText('本集')} scope="episode" items={props.episode} {...shared} />
      <LayerGroup title={uiText('系列')} scope="series" items={props.series} {...shared} />
    </div>
  );
}
