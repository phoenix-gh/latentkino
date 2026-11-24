// 生成版本选择弹窗：按段落列出全部生成结果（以及被移出素材栏的导入素材），
// 右侧预览当前查看的版本，勾选后加入剪辑素材栏。已在素材栏的版本不可重复勾选。
import { uiText } from '../../renderer/i18n/text';
import React, { useEffect, useRef, useState } from 'react';
import { X } from 'lucide-react';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../../components/ui/dialog';
import { Button, mediaUrl } from '../../renderer/ui';
import { SourceThumbnail } from './SourceThumbnail';
import { sourceLabel, type VideoSourceLibrary, type VideoSourceTake } from './source-library';

interface Props {
  library: VideoSourceLibrary;
  // 从某个段落标题打开时，滚动到该段落。
  focusSegmentId?: string;
  busy: boolean;
  onConfirm: (sourceIds: string[]) => void;
  onClose: () => void;
}

interface DialogGroup {
  key: string;
  label: string;
  takes: VideoSourceTake[];
}

export function SourceVersionDialog({ library, focusSegmentId, busy, onConfirm, onClose }: Props) {
  const groups: DialogGroup[] = [
    ...library.segments.map((group) => ({
      key: group.segmentId,
      label: group.label,
      takes: group.takes,
    })),
    ...(library.imported.some((take) => !take.inLibrary)
      ? [{ key: 'imported', label: uiText('导入素材'), takes: library.imported }]
      : []),
  ];
  const allTakes = groups.flatMap((group) => group.takes);
  const focusGroup = groups.find((group) => group.key === focusSegmentId);
  const [checkedIds, setCheckedIds] = useState<string[]>([]);
  const [viewingId, setViewingId] = useState(
    () =>
      (focusGroup?.takes.find((take) => !take.inLibrary) ?? focusGroup?.takes[0] ?? allTakes[0])
        ?.source.id ?? '',
  );
  const focusRef = useRef<HTMLElement>(null);
  const viewing = allTakes.find((take) => take.source.id === viewingId);

  useEffect(() => {
    focusRef.current?.scrollIntoView({ block: 'start' });
  }, []);

  function toggleChecked(sourceId: string) {
    setCheckedIds((current) =>
      current.includes(sourceId) ? current.filter((id) => id !== sourceId) : [...current, sourceId],
    );
  }

  // 版本卡片：单击缩略图在右侧预览，左上角复选框勾选加入；已在素材栏的版本勾选框锁定。
  function renderTake(take: VideoSourceTake) {
    const { source } = take;
    const label = sourceLabel(source);
    const checked = take.inLibrary || checkedIds.includes(source.id);
    const name = source.version ? uiText('第 {0} 版', source.version) : source.title;
    return (
      <div
        key={source.id}
        className={`edit-version-take ${viewingId === source.id ? 'viewing' : ''} ${checked ? 'checked' : ''}`}
      >
        <button
          className="edit-version-view"
          onClick={() => setViewingId(source.id)}
          aria-label={uiText('查看版本：{0}', uiText(label))}
          aria-pressed={viewingId === source.id}
          title={uiText(label)}
        >
          <span className="edit-version-thumb">
            <SourceThumbnail source={source} />
            <span className="edit-version-duration">
              {uiText('{0} 秒', (source.durationUs / 1e6).toFixed(1))}
            </span>
            {take.inLibrary && <span className="edit-version-state">{uiText('已在素材栏')}</span>}
          </span>
          <span className="edit-version-name">
            {name}
            {take.adopted && <em>{uiText('采用')}</em>}
          </span>
        </button>
        <input
          type="checkbox"
          aria-label={uiText('选择版本：{0}', uiText(label))}
          checked={checked}
          disabled={take.inLibrary || busy}
          onChange={() => toggleChecked(source.id)}
        />
      </div>
    );
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onClose();
      }}
    >
      {/* 弹窗组件自带 w-full、sm:max-w-lg、grid 等工具类，优先级高于组件层样式，
          尺寸和排列必须用工具类覆盖（tailwind-merge 会替换掉默认值）。 */}
      <DialogContent
        className="edit-version-dialog flex w-[min(1180px,calc(100vw-48px))] max-w-none flex-col gap-3 sm:max-w-none"
        showCloseButton={false}
      >
        <header className="edit-version-heading">
          <div>
            <DialogTitle>{uiText('选择生成版本')}</DialogTitle>
            <DialogDescription>
              {uiText('勾选要放进素材栏的版本，加入后可在监视器里截取。')}
            </DialogDescription>
          </div>
          <Button small aria-label={uiText('关闭版本选择')} onClick={onClose}>
            <X size={16} aria-hidden="true" />
          </Button>
        </header>
        <div className="edit-version-body">
          <div className="edit-version-list">
            {groups.map((group) => (
              <section
                key={group.key}
                ref={group.key === focusSegmentId ? focusRef : undefined}
                className="edit-source-group"
              >
                <h4 title={group.label}>{group.label}</h4>
                <div className="edit-version-grid">{group.takes.map(renderTake)}</div>
              </section>
            ))}
            {!groups.length && <p className="muted">{uiText('还没有生成结果。')}</p>}
          </div>
          <div className="edit-version-preview">
            {viewing ? (
              <>
                <video
                  key={viewing.source.id}
                  src={mediaUrl(viewing.source.fileId)}
                  controls
                  preload="metadata"
                />
                <span>{uiText(sourceLabel(viewing.source))}</span>
              </>
            ) : (
              <p className="muted">{uiText('选择左侧版本查看。')}</p>
            )}
          </div>
        </div>
        <footer className="edit-version-footer">
          <span className="muted">{uiText('已选 {0} 个', checkedIds.length)}</span>
          <Button onClick={onClose}>{uiText('取消')}</Button>
          <Button
            primary
            disabled={busy || !checkedIds.length}
            onClick={() => onConfirm(checkedIds)}
          >
            {uiText('加入素材栏')}
          </Button>
        </footer>
      </DialogContent>
    </Dialog>
  );
}
