import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { Film, History, RotateCcw, Download, FileText } from 'lucide-react';
import { Button, Modal, Status, unwrap } from '../../renderer/ui';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { type H3ToolInput, type ToolHistoryItem } from './types';
import { ToolHistoryCard } from './ToolHistoryCard';
import { ToolPromptDialog } from './ToolPromptDialog';
import { ToolVideoComparison } from './ToolVideoComparison';
import { FavoriteButton } from '../favorites/FavoriteButton';

export function ToolHistory({
  items,
  selectedId,
  selectedItem,
  offset,
  total,
  onSelect,
  onOffset,
  onRestore,
  onNotice,
  onBusyChange,
  playbackRange,
}: {
  items: ToolHistoryItem[];
  selectedId: string;
  selectedItem?: ToolHistoryItem;
  offset: number;
  total: number;
  onSelect: (id: string) => void;
  onOffset: (offset: number) => void;
  onRestore: (input: H3ToolInput) => void;
  onNotice: (message: string) => void;
  onBusyChange?: (busy: boolean) => void;
  playbackRange?: { start: number; end: number; sequence: number };
}) {
  const [selectedResult, setSelectedResult] = useState<{ jobId: string; index: number }>();
  const [previewSource, setPreviewSource] = useState<{ fileId: string; url: string }>();
  const [deleting, setDeleting] = useState<ToolHistoryItem>();
  const [removing, setRemoving] = useState(false);
  const [deleteError, setDeleteError] = useState('');
  const [promptItem, setPromptItem] = useState<ToolHistoryItem>();
  const [comparing, setComparing] = useState(false);
  const [comparisonItems, setComparisonItems] = useState<ToolHistoryItem[]>([]);
  const [comparisonPair, setComparisonPair] = useState<[ToolHistoryItem, ToolHistoryItem]>();
  const videoRef = useRef<HTMLVideoElement>(null);
  const activeRange = useRef<typeof playbackRange>(undefined);
  const rangePlayRequested = useRef(false);
  const current =
    items.find((item) => item.id === selectedId) ??
    (selectedItem?.id === selectedId ? selectedItem : undefined) ??
    items[0];
  const resultIndex = selectedResult?.jobId === current?.id ? (selectedResult?.index ?? 0) : 0;
  const result = current?.results[resultIndex] ?? current?.results[0];
  const fileId = result?.fileId;
  const preview = previewSource?.fileId === fileId ? previewSource?.url : undefined;
  const active = current && isJobFollowUpActive(current);
  useEffect(() => {
    onBusyChange?.(removing);
    return () => onBusyChange?.(false);
  }, [removing, onBusyChange]);
  useEffect(() => {
    let live = true;
    if (fileId)
      void unwrap(window.studio.media.preview({ fileId }))
        .then((value) => {
          if (live) setPreviewSource({ fileId, url: value.url });
        })
        .catch((error) => {
          if (live) onNotice(error.message);
        });
    return () => {
      live = false;
    };
  }, [fileId, onNotice]);
  useEffect(() => {
    activeRange.current = undefined;
    rangePlayRequested.current = false;
  }, [fileId]);
  useEffect(() => {
    const video = videoRef.current;
    if (!video || !playbackRange) return;
    activeRange.current = playbackRange;
    function playRange() {
      video!.currentTime = Math.min(playbackRange!.start, Math.max(0, video!.duration - 0.01));
      rangePlayRequested.current = video!.paused;
      void video!.play().catch(() => {});
    }
    if (video.readyState >= 1) playRange();
    else video.addEventListener('loadedmetadata', playRange, { once: true });
    return () => video.removeEventListener('loadedmetadata', playRange);
  }, [playbackRange]);

  async function save() {
    if (!fileId) return;
    try {
      await unwrap(window.studio.media.saveAs({ fileId, defaultName: 'H3 视频.mp4' }));
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error));
    }
  }
  async function cancel() {
    if (!current) return;
    try {
      await unwrap(window.studio.jobs.cancel({ jobId: current.id }));
      onNotice(uiText('已请求取消任务。'));
    } catch (error) {
      onNotice(error instanceof Error ? error.message : String(error));
    }
  }

  async function deleteHistory() {
    if (!deleting || removing) return;
    setRemoving(true);
    setDeleteError('');
    // 释放当前视频句柄，Windows 下正在预览的文件才能正常删除。
    if (deleting.id === current?.id && videoRef.current) {
      videoRef.current.pause();
      videoRef.current.removeAttribute('src');
      videoRef.current.load();
      setPreviewSource(undefined);
    }
    try {
      const removed = await unwrap(window.studio.h3Tool.remove({ jobId: deleting.id }));
      setComparisonItems((current) => current.filter((item) => item.id !== deleting.id));
      setDeleting(undefined);
      onNotice(
        removed.failedFiles.length
          ? uiText(
              '历史记录已删除，{0} 个文件未能删除，请检查文件占用。',
              removed.failedFiles.length,
            )
          : uiText('历史记录和生成文件已删除。'),
      );
    } catch (error) {
      setDeleteError(error instanceof Error ? error.message : String(error));
      if (deleting.id === current?.id && fileId) {
        void unwrap(window.studio.media.preview({ fileId }))
          .then((value) => setPreviewSource({ fileId, url: value.url }))
          .catch(() => {});
      }
    } finally {
      setRemoving(false);
    }
  }

  function toggleComparison(item: ToolHistoryItem) {
    setComparisonItems((current) =>
      current.some((selected) => selected.id === item.id)
        ? current.filter((selected) => selected.id !== item.id)
        : current.length < 2
          ? [...current, item]
          : current,
    );
  }

  function openComparison() {
    if (comparisonItems.length !== 2) return;
    videoRef.current?.pause();
    activeRange.current = undefined;
    setComparisonPair([comparisonItems[0], comparisonItems[1]]);
  }

  return (
    <aside className="h3-tool-output" aria-label={uiText('视频预览与生成历史')}>
      <section className="h3-preview-panel">
        <div className="h3-section-heading">
          <h2>{uiText('视频预览')}</h2>
        </div>
        <div className="h3-video-preview">
          {preview ? (
            <video
              ref={videoRef}
              key={preview}
              src={preview}
              controls
              preload="metadata"
              aria-label={uiText('生成视频预览')}
              onTimeUpdate={(event) => {
                if (
                  activeRange.current &&
                  event.currentTarget.currentTime >= activeRange.current.end
                ) {
                  event.currentTarget.pause();
                  activeRange.current = undefined;
                }
              }}
              onPlay={() => {
                if (rangePlayRequested.current) rangePlayRequested.current = false;
                else activeRange.current = undefined;
              }}
            />
          ) : (
            <div className="h3-preview-empty">
              <Film size={34} />
              <strong>
                {active
                  ? uiText('视频正在生成')
                  : fileId
                    ? uiText('正在准备预览')
                    : uiText('在这里查看生成的视频')}
              </strong>
              <span>
                {active ? uiText('切换页面后任务仍会继续') : uiText('选择一条历史记录即可预览')}
              </span>
            </div>
          )}
        </div>
        <div className="h3-preview-toolbar">
          {current ? (
            <>
              <div className="h3-preview-meta" aria-live="polite">
                <Status value={current.status} />
                <span>
                  {current.snapshot.plannedSeconds.toFixed(2)}s ·{' '}
                  {current.snapshot.videoSpec.resolution} · {current.snapshot.videoSpec.aspectRatio}
                </span>
              </div>
              <div className="h3-preview-actions">
                {current.status === 'succeeded' && result && (
                  <FavoriteButton key={result.id} resultId={result.id} onNotice={onNotice} />
                )}
                {current.results.length > 1 && (
                  <select
                    aria-label={uiText('选择生成结果')}
                    value={resultIndex}
                    onChange={(event) =>
                      setSelectedResult({ jobId: current.id, index: Number(event.target.value) })
                    }
                  >
                    {current.results.map((item, index) => (
                      <option key={item.id} value={index}>
                        {uiText('结果 {0}', index + 1)}
                      </option>
                    ))}
                  </select>
                )}
                <Button
                  small
                  className="text-button"
                  aria-label={uiText('恢复本次输入')}
                  title={uiText('恢复本次输入')}
                  onClick={() => onRestore(structuredClone(current.snapshot.tool!.input))}
                >
                  <RotateCcw size={14} />
                  <span className="h3-preview-action-label">{uiText('恢复输入')}</span>
                </Button>
                <Button
                  small
                  className="text-button"
                  aria-label={uiText('查看提示词')}
                  title={uiText('查看原始与 H3 提示词')}
                  onClick={() => setPromptItem(current)}
                >
                  <FileText size={14} />
                  <span className="h3-preview-action-label">{uiText('提示词')}</span>
                </Button>
                {fileId && (
                  <Button
                    small
                    className="text-button"
                    aria-label={uiText('保存视频')}
                    title={uiText('保存视频')}
                    onClick={save}
                  >
                    <Download size={14} />
                    <span className="h3-preview-action-label">{uiText('保存')}</span>
                  </Button>
                )}
                {active && (
                  <Button small onClick={cancel}>
                    {uiText('取消任务')}
                  </Button>
                )}
              </div>
            </>
          ) : (
            <span className="muted">{uiText('尚无生成记录')}</span>
          )}
        </div>
      </section>
      <section className="h3-history-panel" aria-label={uiText('生成历史')}>
        <div className="h3-section-heading">
          <h2>
            <History size={17} />
            {uiText('生成历史')}
          </h2>
          <div className="h3-history-comparison-actions">
            <small className="muted">
              {comparing
                ? uiText('已选 {0}/2', comparisonItems.length)
                : uiText('{0} 次生成', total)}
            </small>
            {comparing && (
              <Button small disabled={comparisonItems.length !== 2} onClick={openComparison}>
                {uiText('同步对比')}
              </Button>
            )}
            <Button
              small
              disabled={!comparing && !items.some((item) => item.results[0]?.fileId)}
              onClick={() => {
                setComparing(!comparing);
                setComparisonItems([]);
              }}
            >
              {comparing ? uiText('取消对比') : uiText('对比视频')}
            </Button>
          </div>
        </div>
        <div className="h3-history-list">
          {items.map((item) => (
            <ToolHistoryCard
              key={item.id}
              item={item}
              selected={current?.id === item.id}
              onSelect={() => onSelect(item.id)}
              comparison={
                comparing
                  ? {
                      selected: comparisonItems.some((selected) => selected.id === item.id),
                      disabled:
                        !item.results[0]?.fileId ||
                        (comparisonItems.length >= 2 &&
                          !comparisonItems.some((selected) => selected.id === item.id)),
                      onToggle: () => toggleComparison(item),
                    }
                  : undefined
              }
              onDelete={() => {
                setDeleteError('');
                setDeleting(item);
              }}
            />
          ))}
          {!items.length && <p className="muted">{uiText('生成记录会保存在这里。')}</p>}
        </div>
        {total > 20 && (
          <div className="h3-history-paging">
            <Button
              small
              disabled={offset === 0}
              onClick={() => onOffset(Math.max(0, offset - 20))}
            >
              {uiText('上一页')}
            </Button>
            <span>
              {Math.floor(offset / 20) + 1} / {Math.ceil(total / 20)}
            </span>
            <Button small disabled={offset + 20 >= total} onClick={() => onOffset(offset + 20)}>
              {uiText('下一页')}
            </Button>
          </div>
        )}
      </section>
      {promptItem && (
        <ToolPromptDialog item={promptItem} onClose={() => setPromptItem(undefined)} />
      )}
      {comparisonPair && (
        <ToolVideoComparison
          items={comparisonPair}
          onClose={() => setComparisonPair(undefined)}
          onNotice={onNotice}
        />
      )}
      {deleting && (
        <Modal
          title={uiText('删除历史记录')}
          onClose={() => {
            if (!removing) setDeleting(undefined);
          }}
        >
          <p>
            {uiText(
              '确定删除这条生成历史吗？本次生成的视频、首帧等派生文件和历史数据会一起删除，无法恢复。',
            )}
          </p>
          <p className="muted">{uiText('选择的参考素材和另存到其他位置的文件会保留。')}</p>
          {deleteError && (
            <p role="alert" className="inline-error">
              {deleteError}
            </p>
          )}
          <div className="modal-actions">
            <Button disabled={removing} onClick={() => setDeleting(undefined)}>
              {uiText('取消')}
            </Button>
            <Button
              className="danger"
              loading={removing}
              disabled={removing}
              onClick={deleteHistory}
            >
              {uiText('确认删除')}
            </Button>
          </div>
        </Modal>
      )}
    </aside>
  );
}
