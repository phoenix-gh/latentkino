import { useEffect, useState } from 'react';
import { AudioLines, Download, Star, Trash2 } from 'lucide-react';
import { Button, Modal, mediaUrl, unwrap } from '../../renderer/ui';
import { NoticeToast } from '../../renderer/NoticeToast';
import { confirmAction } from '../../renderer/dialogs';
import type { Favorite, FavoriteKind } from './types';
import { FavoriteCover } from './FavoriteCover';

const FILTERS = [
  { value: 'all', label: '全部' },
  { value: 'image', label: '图片' },
  { value: 'video', label: '视频' },
  { value: 'audio', label: '音频' },
] as const;

export function FavoritesPage() {
  const [items, setItems] = useState<Favorite[]>([]);
  const [filter, setFilter] = useState<FavoriteKind | 'all'>('all');
  const [selected, setSelected] = useState<Favorite>();
  const [loading, setLoading] = useState(true);
  const [busy, setBusy] = useState(false);
  const [notice, setNotice] = useState({ message: '', sequence: 0 });
  const visible = items.filter((item) => filter === 'all' || item.kind === filter);
  useEffect(() => {
    let live = true;
    void unwrap(window.studio.favorites.list())
      .then((favorites) => {
        if (live) setItems(favorites);
      })
      .catch((error) => {
        if (live) showNotice(error.message);
      })
      .finally(() => {
        if (live) setLoading(false);
      });
    return () => {
      live = false;
    };
  }, []);
  function showNotice(message: string) {
    setNotice((current) => ({ message, sequence: current.sequence + 1 }));
  }
  async function save(item: Pick<Favorite, 'fileId'>) {
    try {
      await unwrap(window.studio.media.saveAs({ fileId: item.fileId }));
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    }
  }
  async function remove(item: Favorite) {
    if (
      busy ||
      !(await confirmAction(`移除收藏“${item.name}”？收藏副本将删除，原生成记录不受影响。`))
    )
      return;
    setSelected(undefined);
    setBusy(true);
    try {
      const result = await unwrap(window.studio.favorites.remove({ favoriteId: item.id }));
      setItems((current) => current.filter((favorite) => favorite.id !== item.id));
      showNotice(
        result.failedFiles.length ? '收藏已移除，部分文件被占用，未能删除。' : '收藏已移除。',
      );
    } catch (error) {
      showNotice(error instanceof Error ? error.message : String(error));
    } finally {
      setBusy(false);
    }
  }
  return (
    <section className="h3-tool-page favorites-page">
      <div className="page-heading">
        <h1>收藏库</h1>
      </div>
      <div className="h3-mode-cards" role="tablist" aria-label="收藏分类">
        {FILTERS.map(({ value, label }) => (
          <button
            key={value}
            role="tab"
            aria-selected={filter === value}
            className={filter === value ? 'selected' : ''}
            onClick={() => setFilter(value)}
          >
            {label} · {items.filter((item) => value === 'all' || item.kind === value).length}
          </button>
        ))}
      </div>
      <div className="favorites-grid" aria-label="收藏内容">
        {visible.map((item) => (
          <article className="favorites-card" key={item.id}>
            <button
              className="favorites-cover"
              onClick={() => setSelected(item)}
              aria-label={`预览收藏 ${item.name}`}
            >
              <FavoriteCover item={item} />
            </button>
            <div className="favorites-caption">
              <span title={item.name}>{item.name}</span>
              <Button small title="保存收藏" aria-label="保存收藏" onClick={() => save(item)}>
                <Download size={14} />
              </Button>
              <Button
                small
                disabled={busy}
                title="移除收藏"
                aria-label="移除收藏"
                onClick={() => remove(item)}
              >
                <Trash2 size={14} />
              </Button>
            </div>
          </article>
        ))}
      </div>
      {!visible.length && (
        <div className="h3-preview-empty">
          <Star size={30} />
          <strong>{loading ? '正在加载收藏' : '暂无收藏'}</strong>
          <span>在图片、视频或语音生成结果旁点击收藏，即可保存在这里。</span>
        </div>
      )}
      {selected && (
        <Modal title={selected.name} onClose={() => setSelected(undefined)} wide>
          <div className="favorite-detail" data-kind={selected.kind}>
            <div className="favorite-preview">
              {selected.kind === 'image' ? (
                <img src={mediaUrl(selected.fileId)} alt={selected.name} />
              ) : selected.kind === 'video' ? (
                <video
                  src={mediaUrl(selected.fileId)}
                  aria-label={selected.name}
                  controls
                  autoPlay
                />
              ) : (
                <>
                  <AudioLines aria-hidden="true" size={36} />
                  <audio
                    src={mediaUrl(selected.fileId)}
                    aria-label={selected.name}
                    controls
                    autoPlay
                  />
                </>
              )}
            </div>
            <section className="favorite-prompt" aria-labelledby="favorite-prompt-heading">
              <h3 id="favorite-prompt-heading">
                {selected.kind === 'audio' ? '配音文本' : '生成提示词'}
              </h3>
              {selected.prompt?.trim() ? (
                <p tabIndex={0}>{selected.prompt}</p>
              ) : (
                <p className="muted">
                  这条收藏没有保存{selected.kind === 'audio' ? '配音文本' : '提示词'}。
                </p>
              )}
            </section>
          </div>
          {!!selected.references?.length && (
            <section aria-label="参考素材" className="favorite-references">
              <h3>参考素材</h3>
              <ol>
                {selected.references.map((reference, index) => (
                  <li key={index}>
                    {reference.kind === 'image' ? (
                      <img src={mediaUrl(reference.fileId)} alt={reference.name} />
                    ) : reference.kind === 'video' ? (
                      <video src={mediaUrl(reference.fileId)} controls preload="metadata" />
                    ) : (
                      <audio src={mediaUrl(reference.fileId)} controls preload="metadata" />
                    )}
                    <span>
                      {reference.role === 'first'
                        ? '首帧 · '
                        : reference.role === 'last'
                          ? '尾帧 · '
                          : ''}
                      {reference.name}
                    </span>
                    <Button
                      small
                      title="保存参考素材"
                      aria-label={`保存参考素材 ${reference.name}`}
                      onClick={() => save(reference)}
                    >
                      <Download size={14} />
                    </Button>
                  </li>
                ))}
              </ol>
            </section>
          )}
        </Modal>
      )}
      <NoticeToast key={notice.sequence} message={notice.message} />
    </section>
  );
}
