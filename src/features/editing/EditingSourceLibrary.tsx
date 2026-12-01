// 成片剪辑左侧素材栏：只放这次剪辑要用的视频（采用版本、时间轴在用、手动加入、导入），按分镜段落分组。
// 其他生成版本通过「选择生成版本」弹窗挑进来；单击版本在素材监视器里预览和截取，
// 拖到时间轴按默认区间添加。音乐与音效和视频放在同一个网格里，拖到音轨添加。
import { uiText } from '../../renderer/i18n/text';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import {
  ChevronDown,
  Clapperboard,
  Layers,
  ListPlus,
  Music,
  PanelLeftClose,
  Pause,
  Play,
  Plus,
  SquareDashed,
  Trash2,
  Type,
  Volume2,
  X,
} from 'lucide-react';
import { ActionMenu } from '../../components/action-menu/ActionMenu';
import type { Segment } from '../../shared/domain';
import { ASSET_TYPE_LABELS } from '../../shared/asset-content';
import { mediaUrl } from '../../renderer/ui';
import { VoiceWaveform } from '../assets/VoiceWaveform';
import { SourceThumbnail } from './SourceThumbnail';
import { SourceVersionDialog } from './SourceVersionDialog';
import {
  editSourceDragType,
  groupVideoSources,
  sharedAudioDragType,
  sourceLabel,
  workingLibrary,
  type SegmentSourceGroup,
  type VideoSourceTake,
} from './source-library';
import type { EditClip, EditSource, SharedAudioAsset } from './types';

interface Props {
  sources: EditSource[];
  sharedAudioAssets?: SharedAudioAsset[];
  segments: Pick<Segment, 'id' | 'title' | 'adoptedResultId'>[];
  clips: EditClip[];
  busy: boolean;
  previewSourceId: string;
  onPreview: (source: EditSource) => void;
  // 点卡片上的「已用 ×N」：在时间轴上定位用到这个素材的片段（多处时依次切换）。
  onLocate: (source: EditSource) => void;
  // 双击视频素材：按默认区间插到时间轴上选中的视频片段之后（没有选中时追加到末尾）。
  onInsert: (source: EditSource) => void;
  // 双击项目共享 BGM/音效：按对应轨道插入到当前播放头位置。
  onInsertSharedAudio?: (asset: SharedAudioAsset) => void;
  onAppendAdopted: () => void;
  appendAdoptedCount: number;
  onImport: (kind: EditSource['kind']) => void;
  onCollapse: () => void;
  onThumbnail: (sourceId: string, fileId: string) => void;
  // 加入或移出素材栏；加入后返回的 Promise 结束时素材列表已刷新。
  onLibraryChange: (sourceIds: string[], inLibrary: boolean) => Promise<void>;
  // 删除本集导入的音频素材（时间轴未使用时可用）。
  onRemoveAudioSource?: (source: EditSource) => void;
  // 页签：视频音频素材、图文素材或剪辑占位；图文页和剪辑占位页的内容由工作台提供。
  tab: LibraryTab;
  onTabChange: (tab: LibraryTab) => void;
  graphicsPanel: React.ReactNode;
  graphicCount: number;
  notesPanel: React.ReactNode;
  noteCount: number;
}

export type LibraryTab = 'media' | 'graphics' | 'notes';

// 顶部页签：参考常见剪辑软件，图标在上、两字名称在下；图文和占位的数量用图标角上的小数字标出。
const LIBRARY_TABS: { id: LibraryTab; label: string; Icon: typeof Type }[] = [
  { id: 'media', label: '素材', Icon: Clapperboard },
  { id: 'graphics', label: '图文', Icon: Type },
  { id: 'notes', label: '占位', Icon: SquareDashed },
];

// 版本选择弹窗的打开状态；segmentId 为空表示从顶部按钮打开。
interface VersionDialogState {
  segmentId?: string;
}

// 卡片角标上的时长，按「分:秒」显示；不足 1 秒的素材也显示 00:01，避免看起来是空的。
function labelDuration(durationUs: number) {
  const totalSeconds = Math.max(1, Math.round(durationUs / 1e6));
  const minutes = String(Math.floor(totalSeconds / 60)).padStart(2, '0');
  const seconds = String(totalSeconds % 60).padStart(2, '0');
  return `${minutes}:${seconds}`;
}

export function EditingSourceLibrary({
  sources,
  sharedAudioAssets = [],
  segments,
  clips,
  busy,
  previewSourceId,
  onPreview,
  onLocate,
  onInsert,
  onInsertSharedAudio,
  onAppendAdopted,
  appendAdoptedCount,
  onImport,
  onCollapse,
  onThumbnail,
  onLibraryChange,
  onRemoveAudioSource,
  tab,
  onTabChange,
  graphicsPanel,
  graphicCount,
  notesPanel,
  noteCount,
}: Props) {
  const [versionDialog, setVersionDialog] = useState<VersionDialogState>();
  // 「导入」菜单的位置（视口坐标）；视频和音频走各自的文件对话框。
  const [importMenu, setImportMenu] = useState<{ left: number; top: number }>();
  // 正在试听的项目共享 BGM/音效文件 id；单播放器互斥播放，切页或卸载时自动停播。
  const [auditionFileId, setAuditionFileId] = useState('');
  const auditionPlayer = useRef<HTMLAudioElement>(null);
  // ActionMenu 依赖 onClose 注册全局监听，保持引用稳定。
  const closeImportMenu = useCallback(() => setImportMenu(undefined), []);
  const allVideos = useMemo(
    () => groupVideoSources(sources, segments, clips),
    [sources, segments, clips],
  );
  const library = useMemo(() => workingLibrary(allVideos), [allVideos]);
  // 已在「项目 BGM / 音效」区列出的共享素材不再重复出现在本集导入音频里，避免同一音频出现两张卡。
  const sharedAudioIds = useMemo(
    () => new Set(sharedAudioAssets.map((item) => item.assetId)),
    [sharedAudioAssets],
  );
  const audioSources = sources.filter(
    (source) =>
      source.kind === 'audio' &&
      (!source.sharedAssetId || !sharedAudioIds.has(source.sharedAssetId)),
  );
  const sharedSourceByAssetId = useMemo(() => {
    const map = new Map<string, EditSource>();
    for (const source of sources) {
      if (source.kind === 'audio' && source.sharedAssetId) {
        map.set(`${source.sharedAssetId}:${source.fileId}`, source);
      }
    }
    return map;
  }, [sources]);
  const usageBySourceId = useMemo(() => {
    const counts = new Map<string, number>();
    for (const clip of clips) {
      counts.set(clip.sourceId, (counts.get(clip.sourceId) ?? 0) + 1);
    }
    return counts;
  }, [clips]);
  const hasVideo =
    library.segments.length > 0 || library.imported.length > 0 || library.detached.length > 0;
  const hasSource = hasVideo || audioSources.length > 0;

  useEffect(() => {
    const element = auditionPlayer.current;
    if (!element) return;
    if (!auditionFileId || tab !== 'media') {
      element.pause();
      if (tab !== 'media' && auditionFileId) setAuditionFileId('');
      return;
    }
    element.src = mediaUrl(auditionFileId);
    element.currentTime = 0;
    void element.play().catch(() => setAuditionFileId(''));
  }, [auditionFileId, tab]);

  function toggleAudition(fileId: string) {
    setAuditionFileId((current) => (current === fileId ? '' : fileId));
  }

  function startSharedAudioDrag(event: React.DragEvent, asset: SharedAudioAsset) {
    event.dataTransfer.setData(sharedAudioDragType(asset.type), asset.assetId);
    event.dataTransfer.effectAllowed = 'copy';
  }

  async function confirmVersions(sourceIds: string[]) {
    await onLibraryChange(sourceIds, true);
    setVersionDialog(undefined);
    // 加入后直接在监视器打开第一个，方便马上截取。
    const first = sources.find((source) => source.id === sourceIds[0]);
    if (first) onPreview(first);
  }

  // 拖到时间轴按默认区间（采用选段或整条）添加；落点由时间轴处理。
  function startDrag(event: React.DragEvent, source: EditSource) {
    event.dataTransfer.setData(editSourceDragType(source.kind), source.id);
    event.dataTransfer.effectAllowed = 'copy';
  }

  // 卡片：缩略图上叠角标（左上「已用」、右上时长、左下「采用」），名称在下方；
  // 悬停时右下角出现「选择版本」「移出素材栏」按钮。group 为空表示导入或已替换段落的素材。
  function renderTake(take: VideoSourceTake, name: string, group?: SegmentSourceGroup) {
    const { source } = take;
    const label = sourceLabel(source);
    return (
      <div
        key={source.id}
        className={`edit-source ${previewSourceId === source.id ? 'previewing' : ''}`}
      >
        <button
          className="edit-source-preview"
          disabled={busy}
          draggable={!busy}
          onDragStart={(event) => startDrag(event, source)}
          onClick={() => onPreview(source)}
          onDoubleClick={() => onInsert(source)}
          aria-label={uiText('预览素材：{0}', uiText(label))}
          aria-pressed={previewSourceId === source.id}
          title={uiText(
            '{0}\n单击在监视器中预览截取，双击插到选中片段之后，拖到时间轴添加整段',
            group?.label ?? uiText(label),
          )}
        >
          <span className="edit-source-image">
            <SourceThumbnail source={source} onImage={onThumbnail} />
            <span className="edit-source-duration">{labelDuration(source.durationUs)}</span>
            {take.adopted && <span className="edit-source-adopted">{uiText('采用')}</span>}
            {source.roll === 'b-roll' && (
              <span
                className="edit-source-roll"
                title={uiText('B-roll：不自动铺进视频轨，可按标注插入或拖入')}
              >
                B-roll
              </span>
            )}
          </span>
          <span className="edit-source-name">{name}</span>
        </button>
        {/* 「已用 ×N」盖在缩略图左上角，单独可点（不能放进预览按钮里）。 */}
        {take.usage > 0 && (
          <button
            type="button"
            className="edit-source-badge edit-source-locate"
            onClick={() => onLocate(source)}
            aria-label={uiText('在时间轴上定位：{0}', uiText(label))}
            title={
              take.usage > 1
                ? uiText('时间轴上用了 {0} 处，点击依次定位', take.usage)
                : uiText('点击定位到时间轴上的片段')
            }
          >
            {uiText('已用 ×{0}', take.usage)}
          </button>
        )}
        <span className="edit-source-tools">
          {group && (
            <button
              disabled={busy}
              onClick={() => setVersionDialog({ segmentId: group.segmentId })}
              aria-label={uiText('选择版本：{0}', uiText(group.label))}
              title={uiText('从这一段的其他生成版本中选择')}
            >
              <Layers size={13} />
            </button>
          )}
          {take.removable && (
            <button
              disabled={busy}
              onClick={() => void onLibraryChange([source.id], false)}
              aria-label={uiText('移出素材栏：{0}', uiText(label))}
              title={uiText('移出素材栏（不删除文件）')}
            >
              <X size={13} />
            </button>
          )}
        </span>
      </div>
    );
  }

  // 卡片名称：分镜素材用段落序号加版本（完整标题在悬停说明里），导入素材用文件标题。
  function takeName(take: VideoSourceTake, prefix: string) {
    const version = take.source.version
      ? uiText('第 {0} 版', take.source.version)
      : take.source.title;
    return prefix ? `${prefix} · ${version}` : version;
  }

  function renderVideoCards() {
    return [
      ...library.segments.flatMap((group) =>
        group.takes.map((take) =>
          renderTake(take, takeName(take, group.label.split(' · ')[0]), group),
        ),
      ),
      ...library.detached.map((take) => renderTake(take, sourceLabel(take.source))),
      ...library.imported.map((take) => renderTake(take, take.source.title)),
    ];
  }

  function renderAudioCards() {
    return audioSources.map((source) => {
      const usage = usageBySourceId.get(source.id) ?? 0;
      const isPlaying = auditionFileId === source.fileId;
      return (
        <div
          key={source.id}
          className={`edit-source edit-source-draggable${isPlaying ? ' previewing' : ''}`}
          draggable={!busy}
          onDragStart={(event) => startDrag(event, source)}
          aria-label={uiText('音频素材：{0}', source.title)}
          title={uiText('{0}\n拖到配乐或音效轨', source.title)}
        >
          <span className="edit-source-image">
            <SourceThumbnail source={source} onImage={onThumbnail} />
            <span className="edit-source-duration">{labelDuration(source.durationUs)}</span>
            {/* 和视频同在一个网格里，左下角用音符标出音频素材。 */}
            <span className="edit-source-kind" aria-hidden="true">
              <Music size={11} />
            </span>
          </span>
          {usage > 0 && (
            <button
              type="button"
              className="edit-source-badge edit-source-locate"
              onClick={() => onLocate(source)}
              aria-label={uiText('在时间轴上定位：{0}', source.title)}
              title={
                usage > 1
                  ? uiText('时间轴上用了 {0} 处，点击依次定位', usage)
                  : uiText('点击定位到时间轴上的片段')
              }
            >
              {uiText('已用 ×{0}', usage)}
            </button>
          )}
          <span className={`edit-source-tools${isPlaying ? ' is-visible' : ''}`}>
            <button
              type="button"
              disabled={busy}
              onClick={(event) => {
                event.stopPropagation();
                toggleAudition(source.fileId);
              }}
              aria-label={
                isPlaying ? uiText('停止试听 {0}', source.title) : uiText('试听 {0}', source.title)
              }
              title={isPlaying ? uiText('停止试听') : uiText('试听')}
            >
              {isPlaying ? <Pause size={13} /> : <Play size={13} />}
            </button>
            {onRemoveAudioSource && (
              <button
                type="button"
                className="edit-source-tool-danger"
                disabled={busy || usage > 0}
                onClick={(event) => {
                  event.stopPropagation();
                  if (isPlaying) setAuditionFileId('');
                  onRemoveAudioSource(source);
                }}
                aria-label={uiText('删除音频素材：{0}', source.title)}
                title={
                  usage > 0
                    ? uiText('时间轴正在使用，请先删除时间轴上的片段')
                    : uiText('删除音频素材')
                }
              >
                <Trash2 size={13} />
              </button>
            )}
          </span>
          <span className="edit-source-name">{source.title}</span>
        </div>
      );
    });
  }

  function renderSharedAudioCards() {
    return sharedAudioAssets.map((item) => {
      const linkedSource = sharedSourceByAssetId.get(`${item.assetId}:${item.fileId}`);
      const usage = linkedSource ? (usageBySourceId.get(linkedSource.id) ?? 0) : 0;
      const isPlaying = auditionFileId === item.fileId;
      const typeLabel = uiText(ASSET_TYPE_LABELS[item.type]);
      const targetTrackHint =
        item.type === 'sfx'
          ? uiText('{0}\n拖到音效或配乐轨，双击插入音效轨', item.name)
          : uiText('{0}\n拖到配乐或音效轨，双击插入配乐轨', item.name);
      return (
        <div
          key={item.assetId}
          className={`edit-source edit-source-draggable edit-source-shared-audio${isPlaying ? ' previewing' : ''}`}
          draggable={!busy}
          onDragStart={(event) => startSharedAudioDrag(event, item)}
          onDoubleClick={() => !busy && onInsertSharedAudio?.(item)}
          aria-label={uiText('共享音频素材：{0}', item.name)}
          title={item.description ? `${targetTrackHint}\n${item.description}` : targetTrackHint}
        >
          <span className="edit-source-image edit-source-audio-art">
            <VoiceWaveform fileId={item.fileId} className="edit-source-waveform" />
            <span className="edit-source-duration">{labelDuration(item.durationUs)}</span>
            <span
              className={`edit-source-kind${item.type === 'sfx' ? ' edit-source-kind-sfx' : ''}`}
            >
              {item.type === 'sfx' ? (
                <Volume2 size={10} aria-hidden="true" />
              ) : (
                <Music size={10} aria-hidden="true" />
              )}
              <span>{typeLabel}</span>
            </span>
          </span>
          {usage > 0 && linkedSource && (
            <button
              type="button"
              className="edit-source-badge edit-source-locate"
              onClick={() => onLocate(linkedSource)}
              aria-label={uiText('在时间轴上定位：{0}', item.name)}
              title={
                usage > 1
                  ? uiText('时间轴上用了 {0} 处，点击依次定位', usage)
                  : uiText('点击定位到时间轴上的片段')
              }
            >
              {uiText('已用 ×{0}', usage)}
            </button>
          )}
          <button
            type="button"
            className={`edit-source-audition${isPlaying ? ' is-playing' : ''}`}
            disabled={busy}
            onClick={(event) => {
              event.stopPropagation();
              toggleAudition(item.fileId);
            }}
            onDoubleClick={(event) => event.stopPropagation()}
            aria-label={
              isPlaying ? uiText('停止试听 {0}', item.name) : uiText('试听 {0}', item.name)
            }
            title={isPlaying ? uiText('停止试听') : uiText('试听')}
          >
            {isPlaying ? <Pause size={11} /> : <Play size={11} />}
          </button>
          <span className="edit-source-name">{item.name}</span>
        </div>
      );
    });
  }

  function openImportMenu(event: React.MouseEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    setImportMenu({ left: rect.left, top: rect.bottom + 4 });
  }

  // 参考常见剪辑软件的素材面板：顶部一行小工具按钮，视频、音乐与音效平铺在同一个网格里。
  return (
    <aside className="edit-library">
      <div className="edit-library-tabs" role="tablist" aria-label={uiText('素材类型')}>
        {LIBRARY_TABS.map(({ id, label, Icon }) => {
          const count = id === 'graphics' ? graphicCount : id === 'notes' ? noteCount : 0;
          return (
            <button
              key={id}
              role="tab"
              aria-selected={tab === id}
              aria-label={count ? `${label} ${count}` : uiText(label)}
              onClick={() => onTabChange(id)}
            >
              <span className="edit-library-tab-icon" aria-hidden="true">
                <Icon size={15} strokeWidth={1.8} />
                {count > 0 && <span className="edit-library-tab-count">{count}</span>}
              </span>
              <span aria-hidden="true">{uiText(label)}</span>
            </button>
          );
        })}
        <button
          className="edit-library-tool edit-library-collapse"
          aria-label={uiText('收起素材栏')}
          title={uiText('收起素材栏')}
          onClick={onCollapse}
        >
          <PanelLeftClose size={14} />
        </button>
      </div>
      {tab === 'graphics' ? (
        graphicsPanel
      ) : tab === 'notes' ? (
        notesPanel
      ) : (
        <>
          <div className="edit-library-toolbar">
            <button
              className="edit-library-tool"
              disabled={busy || appendAdoptedCount === 0}
              onClick={onAppendAdopted}
              aria-label={uiText('按分镜补入主轨')}
              title={
                appendAdoptedCount
                  ? uiText(
                      '按分镜顺序将 {0} 个已采用视频追加到 V1，跳过已有段落，可撤销',
                      appendAdoptedCount,
                    )
                  : uiText('可铺入主轨的已采用视频均已在 V1，无需补入')
              }
            >
              <ListPlus size={13} />
              {uiText('补入主轨')}
            </button>
            <button
              className="edit-library-tool"
              disabled={busy}
              onClick={openImportMenu}
              aria-label={uiText('导入素材')}
              aria-haspopup="menu"
            >
              <Plus size={13} />
              {uiText('导入')}
              <ChevronDown size={12} />
            </button>
            <button
              className="edit-library-tool"
              disabled={busy}
              onClick={() => setVersionDialog({})}
              aria-label={uiText('选择生成版本')}
              title={uiText('从分镜的生成版本中挑选放进素材栏')}
            >
              <Layers size={13} />
              {uiText('版本')}
            </button>
          </div>
          <div className="edit-source-list">
            <span className="edit-source-list-title">{uiText('全部')}</span>
            {hasSource ? (
              <div className="edit-source-grid">
                {renderVideoCards()}
                {renderAudioCards()}
              </div>
            ) : (
              <p className="muted">
                {uiText('采用生成结果、选择生成版本，或导入本地视频和音频。')}
              </p>
            )}
          </div>
          {sharedAudioAssets.length > 0 && (
            <div className="edit-source-list">
              <span className="edit-source-list-title">{uiText('项目 BGM / 音效')}</span>
              <div className="edit-source-grid">{renderSharedAudioCards()}</div>
            </div>
          )}
          <audio
            ref={auditionPlayer}
            onPause={() => setAuditionFileId('')}
            onEnded={() => setAuditionFileId('')}
          />
        </>
      )}
      {importMenu && (
        <ActionMenu
          left={importMenu.left}
          top={importMenu.top}
          label={uiText('导入素材')}
          actions={[
            { label: uiText('导入视频'), onSelect: () => onImport('video') },
            { label: uiText('导入音频'), onSelect: () => onImport('audio') },
          ]}
          onClose={closeImportMenu}
        />
      )}
      {versionDialog && (
        <SourceVersionDialog
          library={allVideos}
          focusSegmentId={versionDialog.segmentId}
          busy={busy}
          onConfirm={(sourceIds) => void confirmVersions(sourceIds)}
          onClose={() => setVersionDialog(undefined)}
        />
      )}
    </aside>
  );
}
