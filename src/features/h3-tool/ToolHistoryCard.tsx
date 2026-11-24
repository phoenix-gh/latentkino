import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { useEffect, useState } from 'react';
import { Film, Trash2 } from 'lucide-react';
import { mediaUrl, unwrap } from '../../renderer/ui';
import { H3_TOOL_MODES, type ToolHistoryItem } from './types';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { ToolModeIcon } from './ToolModeIcon';

export function ToolHistoryCard({
  item,
  selected,
  onSelect,
  onDelete,
  comparison,
}: {
  item: ToolHistoryItem;
  selected: boolean;
  onSelect: () => void;
  onDelete: () => void;
  comparison?: { selected: boolean; disabled: boolean; onToggle: () => void };
}) {
  const [thumbnail, setThumbnail] = useState<{ sourceId: string; fileId: string }>();
  const [failedSource, setFailedSource] = useState<string>();
  const sourceId = item.results[0]?.fileId;
  const thumbnailId = thumbnail?.sourceId === sourceId ? thumbnail?.fileId : undefined;
  const failed = sourceId !== undefined && failedSource === sourceId;
  const mode = H3_TOOL_MODES.find((option) => option.mode === item.snapshot.mode)?.label ?? 'H3';
  const highlighted = comparison?.selected ?? selected;

  useEffect(() => {
    let live = true;
    // 复用原生首帧提取和磁盘缓存，历史列表不同时加载多路视频。
    if (sourceId)
      void unwrap(window.studio.media.thumbnail({ fileId: sourceId }))
        .then((value) => {
          if (live) setThumbnail({ sourceId, fileId: value.fileId });
        })
        .catch(() => {
          if (live) setFailedSource(sourceId);
        });
    return () => {
      live = false;
    };
  }, [sourceId]);

  return (
    <div className="h3-history-card">
      <button
        type="button"
        className={`h3-history-item${highlighted ? ' selected' : ''}`}
        aria-pressed={highlighted}
        disabled={comparison?.disabled}
        title={
          comparison
            ? uiText('点击选择或取消对比')
            : failed
              ? uiText('首帧暂不可用，点击预览视频')
              : uiText('点击预览视频')
        }
        aria-label={`${comparison ? uiText('选择对比视频') : uiText('预览历史视频')} ${item.id}`}
        onClick={comparison ? comparison.onToggle : onSelect}
      >
        <div className="h3-history-cover">
          {thumbnailId && !failed ? (
            <img
              src={mediaUrl(thumbnailId)}
              alt={uiText('生成视频首帧')}
              loading="lazy"
              onError={() => setFailedSource(sourceId)}
            />
          ) : (
            <span className="h3-history-placeholder">
              <Film size={24} />
              <span>
                {sourceId
                  ? failed
                    ? uiText('首帧暂不可用')
                    : uiText('正在读取首帧')
                  : uiText('暂无视频')}
              </span>
            </span>
          )}
          <span
            className="h3-history-mode"
            role="img"
            aria-label={uiText('生成方式：{0}', mode)}
            title={mode}
          >
            <ToolModeIcon mode={item.snapshot.mode} />
          </span>
          <span className="h3-history-duration">{item.snapshot.plannedSeconds.toFixed(2)}s</span>
        </div>
        <div className="h3-history-caption">
          <small>{item.snapshot.videoSpec.resolution}</small>
          <small>{new Date(item.createdAt).toLocaleString(getInterfaceLanguage())}</small>
        </div>
      </button>
      {comparison && (
        <label className="h3-history-compare-select">
          <input
            type="checkbox"
            aria-label={uiText('选择对比视频 {0}', item.id)}
            checked={comparison.selected}
            disabled={comparison.disabled}
            onChange={comparison.onToggle}
          />
          {uiText('对比')}
        </label>
      )}
      {!comparison && (
        <button
          type="button"
          className="h3-history-delete"
          aria-label={uiText('删除历史记录')}
          title={
            isJobFollowUpActive(item)
              ? uiText('任务结束后可删除')
              : uiText('删除历史记录和生成文件')
          }
          disabled={isJobFollowUpActive(item)}
          onClick={onDelete}
        >
          <Trash2 size={14} />
        </button>
      )}
    </div>
  );
}
