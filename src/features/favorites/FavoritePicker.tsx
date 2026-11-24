/** 收藏选择器只复制所选媒体到当前制作，不改变收藏及其来源记录。 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { Upload } from 'lucide-react';
import { Button, Modal, unwrap } from '../../renderer/ui';
import { Input } from '../../components/ui/input';
import { NoticeToast } from '../../renderer/NoticeToast';
import { FavoriteCover } from './FavoriteCover';
import type { Favorite } from './types';
import type { ToolMedia } from '../h3-tool/types';

export function FavoritePicker({
  toolKind = 'h3-video',
  imagesOnly = false,
  multiple = false,
  recordId,
  onLocalUpload,
  uploading = false,
  onPick,
  onClose,
}: {
  toolKind?: 'h3-video' | 'h3-image';
  imagesOnly?: boolean;
  multiple?: boolean;
  recordId?: string;
  onLocalUpload?: () => Promise<void>;
  uploading?: boolean;
  onPick: (media: ToolMedia[]) => void;
  onClose: () => void;
}) {
  const [items, setItems] = useState<Favorite[]>([]);
  const [selectedIds, setSelectedIds] = useState<string[]>([]);
  const [search, setSearch] = useState('');
  const [loading, setLoading] = useState(true);
  const [saving, setBusy] = useState(false);
  const busy = saving || uploading;
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const visible = items.filter(
    (item) =>
      (!imagesOnly || item.kind === 'image') &&
      item.name.toLowerCase().includes(search.trim().toLowerCase()),
  );

  useEffect(() => {
    let live = true;
    void unwrap(window.studio.favorites.list())
      .then((favorites) => {
        if (live) setItems(favorites);
      })
      .catch((error) => {
        if (live) setNotice({ message: error.message, sequence: 1 });
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);

  function toggle(item: Favorite) {
    setSelectedIds((current) =>
      current.includes(item.id)
        ? current.filter((id) => id !== item.id)
        : multiple
          ? [...current, item.id]
          : [item.id],
    );
  }
  async function confirmSelection() {
    if (busy || !selectedIds.length) return;
    setBusy(true);
    try {
      const media = await unwrap(
        window.studio.h3Tool.importFavorites({
          favoriteIds: selectedIds,
          imagesOnly,
          recordId,
          toolKind,
        }),
      );
      onPick(media);
      onClose();
    } catch (error) {
      setNotice((current) => ({
        message: error instanceof Error ? error.message : String(error),
        sequence: current.sequence + 1,
      }));
    } finally {
      setBusy(false);
    }
  }

  return (
    <Modal
      title={uiText('从收藏库选择')}
      headerActions={
        <>
          <Input
            className="h-7 w-[clamp(5rem,18vw,9rem)] px-2 text-xs md:text-xs"
            type="search"
            aria-label={uiText('搜索收藏')}
            placeholder={uiText('搜索收藏')}
            value={search}
            disabled={busy}
            onChange={(event) => setSearch(event.target.value)}
          />
          {onLocalUpload && (
            <Button small disabled={busy} onClick={onLocalUpload}>
              <Upload size={14} />
              {uploading ? uiText('正在导入…') : uiText('本地上传')}
            </Button>
          )}
        </>
      }
      onClose={() => {
        if (!busy) onClose();
      }}
    >
      <div className="favorites-grid favorite-picker-grid" aria-label={uiText('可选收藏')}>
        {visible.map((item) => (
          <article className="favorites-card" key={item.id}>
            <button
              type="button"
              className="favorites-cover"
              aria-label={uiText('选择收藏 {0}', item.name)}
              aria-pressed={selectedIds.includes(item.id)}
              disabled={
                busy || (multiple && selectedIds.length >= 9 && !selectedIds.includes(item.id))
              }
              onClick={() => toggle(item)}
            >
              <FavoriteCover item={item} />
            </button>
            <div className="favorites-caption">
              <span>{item.name}</span>
              <span>
                {selectedIds.includes(item.id)
                  ? uiText('已选择')
                  : { image: uiText('图片'), video: uiText('视频'), audio: uiText('音频') }[
                      item.kind
                    ]}
              </span>
            </div>
          </article>
        ))}
        {!visible.length && (
          <p className="muted favorite-picker-empty">
            {loading
              ? uiText('正在加载收藏…')
              : search
                ? uiText('没有匹配的收藏。')
                : imagesOnly
                  ? uiText('暂无可选的收藏图片。')
                  : uiText('暂无可选的收藏。')}
          </p>
        )}
      </div>
      <div className="favorite-picker-actions">
        <Button small disabled={busy} onClick={onClose}>
          {uiText('取消')}
        </Button>
        <Button
          small
          primary
          disabled={busy || !selectedIds.length}
          onClick={() => void confirmSelection()}
        >
          {saving ? uiText('正在加入…') : uiText('加入所选（{0}）', selectedIds.length)}
        </Button>
      </div>
      <NoticeToast key={notice.sequence} message={notice.message} />
    </Modal>
  );
}
