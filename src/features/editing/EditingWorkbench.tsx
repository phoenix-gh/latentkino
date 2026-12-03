import { uiText } from '../../renderer/i18n/text';
import { readEditingPreference, writeEditingPreference } from '../../renderer/editing-session';
import { confirmAction } from '../../renderer/dialogs';
import { NativeSelect } from '../../components/ui/native-select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuGroup,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import { SplitButtonMenu } from '../../components/ui/split-button-menu';
import React, { useCallback, useEffect, useMemo, useRef, useState } from 'react';
import { Timeline, type TimelineState, type TimelineEditor } from '@xzdarcy/react-timeline-editor';
import {
  Captions,
  Eye,
  EyeOff,
  Proportions,
  Download,
  Film,
  Languages,
  ListPlus,
  Maximize2,
  Minimize2,
  Music,
  Plus,
  LoaderCircle,
  Pause,
  Play,
  Redo2,
  Save,
  SkipBack,
  SkipForward,
  Trash2,
  Type,
  Undo2,
  Volume2,
  VolumeX,
  X,
} from 'lucide-react';
import type { Workspace, Stage } from '../../shared/domain';
import type { EditingService } from './service';
import {
  editContent,
  programDuration,
  isOverlayTrack,
  isVideoTrack,
  MAX_VIDEO_TRACKS,
  positionedClips,
  quantizedClips,
  VIDEO_TRACKS,
  AUDIO_TRACKS,
  videoTrackNumber,
  type AudioTrack,
  type EditClip,
  type EditDocument,
  type EditSource,
  type SharedAudioAsset,
  clipEndUs,
  clipSourceUs,
  clipSpeed,
} from './types';
import { Button, mediaUrl, unwrap, type ViewProps } from '../../renderer/ui';
import { EditingSourceLibrary } from './EditingSourceLibrary';
import { rulerLabel, rulerStepSeconds } from './timeline-ruler';
import { SourceMonitor } from './SourceMonitor';
import { ProgramMonitor } from './ProgramMonitor';
import { programDisplayTimeUs } from './program-player';
import { ClipStrip } from './ClipStrip';
import { NoticeToast } from '../../renderer/NoticeToast';
import {
  clipDisplayLabel,
  draggedSharedAudioType,
  draggedSourceKind,
  missingMainTrackClips,
  editSourceDragType,
  insertVideoClipAfter,
  insertVideoClipAt,
  replaceClipRange,
  sharedAudioDragType,
  sourceLabel,
  videoBoundaryUs,
  videoInsertIndex,
  type ClipRange,
} from './source-library';
import {
  applyTimelineMove,
  canRemoveAudioTrack,
  canRemoveVideoTrack,
  visibleAudioTracks,
  dropClip,
  moveClipToTrack,
  timelineRows,
  type TimelinePlacement,
} from './timeline-tracks';
import { ActionMenu, type MenuAction } from '../../components/action-menu/ActionMenu';
import { MIN_SUBTITLE_US, manualSubtitleRange, subtitleAt, type EditSubtitle } from './subtitles';
import { GenerateSubtitlesDialog } from './GenerateSubtitlesDialog';
import { SubtitleProperties } from './SubtitleProperties';
import { motionRenderHash, type GraphicMotion } from './graphic-motion';
import { createMotionFromPreset, getMotionPreset } from './motion-presets';
import { GraphicProperties } from './GraphicProperties';
import { GraphicCanvasEditor } from './GraphicCanvasEditor';
import type { GraphicCanvas } from './graphic-canvas';
import { GRAPHIC_DRAG_TYPE, GraphicLibrary, MOTION_PRESET_DRAG_TYPE } from './GraphicLibrary';
import {
  GRAPHIC_TEMPLATES,
  MAX_GRAPHIC_TRACKS,
  MIN_GRAPHIC_US,
  graphicFromAsset,
  graphicMediaIds,
  graphicRelativeScale,
  type EditGraphic,
  type GraphicAsset,
  graphicLabel,
  type GraphicImage,
  type SharedGraphicAsset,
  type GraphicTemplate,
} from './graphics';
import { measureGraphic } from './graphics-measure';
import { assetImageChoices } from '../../shared/asset-editing';
import { isAudioMediaAsset } from '../../shared/asset-content';
import { ClipProperties } from './ClipProperties';
import { CanvasProperties } from './CanvasProperties';
import { outputFrame, storedCanvas, type OutputCanvas } from './output-canvas';
import {
  VARIANT_RATIOS,
  addVariant,
  applyVariant,
  removeVariant,
  variantDocumentForRender,
  variantRatioLabel,
  type VariantRatio,
} from './variants';
import { insertBRoll } from './b-roll-placement';
import { TransitionProperties } from './TransitionProperties';
import { maskShapeKey, type ClipMask } from './clip-mask';
import { TRANSITION_DEFAULTS } from './transitions';
import type { EditTransition, TransitionSound } from './types';
import { EditNotesPanel, NOTE_DRAG_TYPE } from './EditNotesPanel';
import { isNoteClip, noteClip, placeNotesBySuggestion } from './note-clips';
import type { LibraryTab } from './EditingSourceLibrary';
import {
  normalizeSubtitleStyle,
  type SubtitleStyle,
  type SubtitlePosition,
  type SubtitleStyleScope,
} from './subtitle-style';
import { publishLanguageLabel } from '../../shared/cover/publish';
import { measureSubtitleLayouts } from './subtitle-measure';
import { mergeTranscribedSubtitles } from './subtitle-merge';
import { ExportProgressDialog } from './ExportProgressDialog';
import {
  MAX_ZOOM,
  MIN_ZOOM,
  ZOOM_STEP,
  clampZoom,
  readTimelineZoom,
  scrollLeftForZoomAnchor,
  writeTimelineZoom,
  zoomByWheel,
} from './timeline-zoom';

type State = ReturnType<EditingService['get']>;
type ItemSelection = { kind: 'item' | 'transition'; id: string };
type PropertySelection = ItemSelection | { kind: 'canvas'; previous?: ItemSelection };
type Props = ViewProps & {
  workspace: Workspace;
  onStage: (s: Stage) => void;
  onDirtyChange: (dirty: boolean) => void;
  setGuard: (fn: ((next: () => void) => void) | null) => void;
};
const labelTime = (seconds: number) => {
  const s = Math.max(0, seconds);
  return `${String(Math.floor(s / 60)).padStart(2, '0')}:${(s % 60).toFixed(2).padStart(5, '0')}`;
};
// 轨道标签只显示短名称色块，视频蓝、音频绿。
const trackLabels: Record<EditClip['track'], string> = {
  video: 'V1',
  video2: 'V2',
  video3: 'V3',
  music: '配乐',
  sfx: '音效',
};
const TIMELINE_HINT = 'V1 自动紧接 · 上层视频与音轨可自由移动 · 右键片段可换轨、分割、删除';
// 字幕轨在时间轴最下方，不属于 EditTrack：字幕不是素材片段，单独存在 EditDocument.subtitles。
const SUBTITLE_ROW = 'subtitle';
const TRANSLATION_ROW = 'translation';
const isSubtitleRow = (rowId: string) => rowId === SUBTITLE_ROW || rowId === TRANSLATION_ROW;
// 图文轨（可有多条）在字幕轨上方，同样不属于 EditTrack，单独存在 EditDocument.graphics；
// 行 id 为 graphic-1、graphic-2…，数字即图文所在的 track。
const GRAPHIC_ROW_PREFIX = 'graphic-';
const graphicRowId = (track: number) => GRAPHIC_ROW_PREFIX + track;
// 两行是否同类轨道（都是视频轨、都是音频轨或都是图文轨），同类之间才能拖动换轨。
const trackRowKind = (rowId: string) =>
  rowId.startsWith(GRAPHIC_ROW_PREFIX)
    ? 'graphic'
    : isSubtitleRow(rowId)
      ? 'subtitle'
      : isVideoTrack(rowId as EditClip['track'])
        ? 'video'
        : 'audio';
const sameTrackKind = (left: string, right: string) => trackRowKind(left) === trackRowKind(right);
const graphicRowTrack = (rowId: string) =>
  rowId.startsWith(GRAPHIC_ROW_PREFIX) ? Number(rowId.slice(GRAPHIC_ROW_PREFIX.length)) : 0;
// 时间轴刻度起点距左侧的像素，与 Timeline 的 startLeft 保持一致。
const TIMELINE_START_LEFT = 10;
// 时间轴行高：视频、音频轨要放缩略图和波形；图文轨、字幕轨只显示一行文字，矮一些省地方。
const MEDIA_ROW_HEIGHT = 64;
const TEXT_ROW_HEIGHT = 28;
const TIME_STATE_INTERVAL_MS = 100;
const PLAYBACK_RATES = [0.5, 0.75, 1, 1.25, 1.5, 2] as const;
export function EditingWorkbench({
  workspace: w,
  onStage,
  onDirtyChange,
  setGuard,
  refresh,
}: Props) {
  const [state, setState] = useState<State>(),
    [doc, setDoc] = useState<EditDocument>(),
    [past, setPast] = useState<EditDocument[]>([]),
    [future, setFuture] = useState<EditDocument[]>([]),
    [busy, setBusy] = useState(false),
    [error, setError] = useState(''),
    [time, setTime] = useState(0),
    [playing, setPlaying] = useState(false),
    // 缩放按视频记在本机，进入页面时沿用这个视频上次的比例。
    [zoom, setZoom] = useState(() => readTimelineZoom(w.video.id)),
    [thumbs, setThumbs] = useState<Record<string, string>>({}),
    [requested, setRequested] = useState<{ id: string; purpose: 'preview' | 'export' }>(),
    [collapsed, setCollapsed] = useState(false);
  // 监视器显示整片预览（program）还是单个素材（source）；素材模式用于截取区间。
  const [monitorMode, setMonitorMode] = useState<'program' | 'source'>('program');
  const [previewExpanded, setPreviewExpanded] = useState(false);
  // 预览倍速只影响本次播放，不写入剪辑工程或改变导出速度。
  const [playbackRate, setPlaybackRate] = useState(1);
  const [subtitleFocusId, setSubtitleFocusId] = useState('');
  const [subtitleScopeSelection, setSubtitleScopeSelection] = useState<{
    id: string;
    scope: SubtitleStyleScope;
  }>();
  const [previewSourceId, setPreviewSourceId] = useState('');
  // 素材拖到时间轴上方时的落点指示线（相对时间轴区域左侧的像素位置）。
  // track 为轨道名（视频、音轨）或 graphic（图文素材），决定指示线颜色。
  const [dropIndicator, setDropIndicator] = useState<{ left: number; track: string }>();
  // 时间轴片段右键菜单的位置（视口坐标）。
  const [clipMenu, setClipMenu] = useState<{ clipId: string; left: number; top: number }>();
  // 时间轴顶栏「+」菜单的位置（视口坐标）。
  const [trackMenu, setTrackMenu] = useState<{ left: number; top: number }>();
  // 导出进度弹窗：是否打开（可收起在后台继续）、合成进度（0–1，来自后台通知）、是否正在取消。
  const [exportDialogOpen, setExportDialogOpen] = useState(false);
  const [canvasEditor, setCanvasEditor] = useState<
    { kind: 'new' } | { kind: 'asset' | 'clip'; id: string; canvas: GraphicCanvas }
  >();
  const [exportProgress, setExportProgress] = useState<number>();
  const [exportCancelling, setExportCancelling] = useState(false);
  // 素材卡片「已用」定位：上次定位到的素材和第几处，连续点击同一素材时切到下一处。
  const locateCursor = useRef<{ sourceId: string; index: number }>(undefined);
  // 素材栏页签：视频音频素材或图文素材。
  const [libraryTab, setLibraryTab] = useState<LibraryTab>('media');
  // 画布是独立的属性页。收起时回到之前的选择，直接点时间轴则显示新选中项。
  const [propertySelection, setPropertySelection] = useState<PropertySelection>();
  // 片段遮罩的预览遮罩图地址（按片段 id），参数停止变化 0.2 秒后由 ffmpeg 生成。
  const [maskUrls, setMaskUrls] = useState<Record<string, string>>({});
  const maskCache = useRef(new Map<string, string>());
  // 转场音效的播放地址，打开剪辑页时生成或读取。
  const [transitionSoundUrls, setTransitionSoundUrls] = useState<
    Partial<Record<TransitionSound, string>>
  >({});
  // 剪辑要点分析进行中（显示在“分析剧本”按钮上）。
  const [analyzingNotes, setAnalyzingNotes] = useState(false);
  // 素材监视器打开时预设的入出点（从剪辑占位的推荐打开时）；拖进占位块时也用它。
  const [monitorRange, setMonitorRange] = useState<ClipRange>();
  // 素材监视器里当前的入出点（随用户调整更新，不触发重新渲染）。
  const monitorSelection = useRef<ClipRange | undefined>(undefined);
  // 进行中的剪辑要点分析请求，用于取消。
  const analyzeRequest = useRef('');
  const timelineBody = useRef<HTMLDivElement>(null);
  // 时间轴组件不提供读取横向滚动的方法，通过 onScroll 记录，用于换算拖放落点。
  const timelineScrollLeft = useRef(0);
  // 供滚轮缩放监听读取最新缩放值，以及在缩放重绘后把滚动条对齐到指针锚点。
  const zoomRef = useRef(zoom);
  zoomRef.current = zoom;
  const pendingZoomScrollLeft = useRef<number | undefined>(undefined);
  const timeline = useRef<TimelineState>(null),
    mounted = useRef(true),
    documentRef = useRef(doc),
    loading = useRef(false),
    handledOutput = useRef('');
  const exportQueue = useRef<
    { variantIds: string[]; includeSubtitles: boolean; revision: number } | undefined
  >(undefined);
  // 实时播放每帧回报时刻；界面状态按 TIME_STATE_INTERVAL_MS 节流更新，时间轴指针每帧直接移动。
  const lastTimeStateMs = useRef(0);
  // 播放头的最新时刻（秒）：播放中界面时间有节流，分割、逐帧、暂停都以这里为准。
  const playheadSeconds = useRef(0);
  // 素材无法播放等操作反馈，用浮动提示显示。
  const [notice, setNotice] = useState('');
  const [graphicSessionId] = useState(() => crypto.randomUUID());
  // 重复导入仍有新的暂存记录，即使撤销栈引用的文件集合没有变化也要确认交付。
  const [sharedImportRevision, setSharedImportRevision] = useState(0);
  const activeGraphicVideo = useRef('');
  const draftMediaKey = useMemo(() => {
    const ids = new Set<string>();
    for (const document of [...past, doc, ...future]) {
      if (!document || document.videoId !== w.video.id) continue;
      for (const id of graphicMediaIds([
        ...(document.graphics ?? []),
        ...(document.graphicLibrary ?? []),
      ]))
        ids.add(id);
    }
    return [...ids].sort().join(',');
  }, [past, doc, future, w.video.id]);
  useEffect(() => {
    const session = { videoId: w.video.id, sessionId: graphicSessionId };
    activeGraphicVideo.current = session.videoId;
    void unwrap(window.studio.editing.updateGraphicDraft({ ...session, action: 'open' })).catch(
      (error) => setNotice(error.message),
    );
    return () => {
      activeGraphicVideo.current = '';
      // 热更新会重新挂载副作用，但草稿和撤销栈仍在。只在真正离开后释放。
      queueMicrotask(() => {
        if (activeGraphicVideo.current !== session.videoId)
          void window.studio.editing.updateGraphicDraft({ ...session, action: 'close' });
      });
    };
  }, [w.video.id, graphicSessionId]);
  useEffect(() => {
    void unwrap(
      window.studio.editing.updateGraphicDraft({
        videoId: w.video.id,
        sessionId: graphicSessionId,
        action: 'sync',
        fileIds: draftMediaKey ? draftMediaKey.split(',') : [],
      }),
    ).catch((error) => setNotice(error.message));
  }, [w.video.id, graphicSessionId, draftMediaKey, sharedImportRevision]);
  // 时间轴组件只能在同一行内拖动片段；拖动中按指针纵坐标判断要换到同类的哪条轨道。
  // target 是目标行 id（视频、音频轨的轨道名，或图文轨的行 id）。
  // ref 供拖动结束时的 onChange 同步读取，state 只用于画目标轨道的高亮。
  const crossTrackDrag = useRef<{ itemId: string; target?: string }>(undefined);
  const [crossTrackHighlight, setCrossTrackHighlight] = useState<{
    top: number;
    height: number;
  }>();
  // 自动生成字幕的进度（已识别片段数 / V1 片段数），显示在生成按钮上。
  const [subtitleDialogOpen, setSubtitleDialogOpen] = useState(false);
  const [subtitleProgress, setSubtitleProgress] = useState<{
    done: number;
    total: number;
    phase?: 'translation' | 'model';
  }>();
  // 识别是否在进行：进度事件可能比识别结果晚到，结束后到达的进度不能再把按钮设回识别中。
  const subtitleRunning = useRef(false);
  documentRef.current = doc;
  const workspaceStamp = JSON.stringify({
    spec: w.video.spec,
    segments: w.segments.map((s) => [
      s.id,
      s.adoptedResultId,
      s.adoptedSelection,
      s.continuityState,
    ]),
    results: w.results.map((r) => r.id),
    sharedAudio: w.assets
      .filter((asset) => !asset.deletedAt && !asset.videoId && isAudioMediaAsset(asset))
      .map((asset) => [asset.id, asset.name, asset.adoptedVersionId]),
  });
  const dirty =
    (!!doc && !!state && editContent(doc) !== editContent(state.document)) ||
    (!!doc && !!state && doc.sourceSignature !== state.document.sourceSignature);
  const showCanvasSettings = propertySelection?.kind === 'canvas';
  const selectedId = propertySelection?.kind === 'item' ? propertySelection.id : '';
  const transitionClipId = propertySelection?.kind === 'transition' ? propertySelection.id : '';
  const duration = doc ? programDuration(doc.clips) / 1e6 : 0,
    clips = useMemo(() => positionedClips(doc?.clips ?? []), [doc?.clips]),
    selected = clips.find((c) => c.id === selectedId),
    source = state?.sources.find((s) => s.id === selected?.sourceId),
    active = state?.outputs.find((o) => o.status === 'running');
  const activeExport = active?.purpose === 'export' ? active : undefined;
  const exportPercent = Math.round((exportProgress ?? activeExport?.progress ?? 0) * 100);
  const previewSource = state?.sources.find(
    (item) => item.id === previewSourceId && item.kind === 'video',
  );
  const showSourceMonitor = monitorMode === 'source' && !!previewSource;
  const frame = doc ? outputFrame(doc) : w.video.spec;
  const sharedImages = useMemo(() => assetImageChoices(w, 'other'), [w]);
  // 遮罩预览图：按遮罩参数和预览尺寸请求 ffmpeg 生成，结果缓存；拖动滑杆时等停下再生成。
  const maskSignature = JSON.stringify(
    (doc?.clips ?? [])
      .filter((clip) => clip.mask)
      .map((clip) => [clip.id, maskShapeKey(clip.mask as ClipMask)]),
  );
  useEffect(() => {
    if (!doc) return;
    const masked = doc.clips.filter((clip) => clip.mask && isVideoTrack(clip.track));
    const previewWidth = 480;
    const previewHeight = Math.round((previewWidth * doc.spec.height) / doc.spec.width);
    let alive = true;
    const timer = window.setTimeout(async () => {
      const next: Record<string, string> = {};
      for (const clip of masked) {
        const key = maskShapeKey(clip.mask as ClipMask);
        let url = maskCache.current.get(key);
        if (!url) {
          const result = await window.studio.editing.maskImage({
            mask: clip.mask as ClipMask,
            width: previewWidth,
            height: previewHeight,
          });
          if (!result.ok) continue;
          url = mediaUrl(result.value);
          maskCache.current.set(key, url);
        }
        next[clip.id] = url;
      }
      if (alive) setMaskUrls(next);
    }, 200);
    return () => {
      alive = false;
      window.clearTimeout(timer);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [maskSignature, doc?.spec.width, doc?.spec.height]);
  useEffect(() => {
    let alive = true;
    // 音效生成失败不影响剪辑，只是预览和试听没有声音。
    window.studio.editing
      .transitionSounds()
      .then((result) => {
        if (!alive || !result.ok) return;
        const urls: Partial<Record<TransitionSound, string>> = {};
        for (const [name, fileId] of Object.entries(result.value))
          urls[name as TransitionSound] = mediaUrl(fileId);
        setTransitionSoundUrls(urls);
      })
      .catch(() => {});
    return () => {
      alive = false;
    };
  }, []);
  const subtitles = doc?.subtitles ?? [];
  const subtitleRows = useMemo(() => {
    const cues = [...(doc?.subtitles ?? [])].sort((left, right) => left.startUs - right.startUs);
    const source = {
      id: SUBTITLE_ROW,
      label: doc?.translationTrack ? '原文' : '字幕',
      cues: cues.filter((item) => !item.track),
    };
    if (!doc?.translationTrack) return [source];
    return [
      source,
      {
        id: TRANSLATION_ROW,
        label: '译文',
        cues: cues.filter((item) => item.track === 'translation'),
      },
    ];
  }, [doc?.subtitles, doc?.translationTrack]);
  const notes = doc?.notes ?? [];
  // 有带原句的 B-roll 素材（如讲解段）时，工具栏显示“按标注插入”。
  const hasMarkedBRoll = !!state?.sources.some(
    (source) => source.roll === 'b-roll' && !!source.sourceLine,
  );
  const graphics = doc?.graphics ?? [];
  const graphicLibrary = doc?.graphicLibrary ?? [];
  const graphicTrackCount = doc?.graphicTrackCount ?? 1;
  // 选中的可能是素材片段、字幕、图文或素材栏里的图文素材；共用 selectedId。
  const selectedSubtitle = subtitles.find((item) => item.id === selectedId);
  const selectedGraphic = graphics.find((item) => item.id === selectedId);
  const selectedAsset = graphicLibrary.find((item) => item.id === selectedId);
  const playheadUs = Math.round(time * 1e6);
  const displayPlayheadUs = programDisplayTimeUs(
    playheadUs,
    doc ? programDuration(doc.clips) : 0,
    doc?.spec.fps ?? 24,
  );
  const currentSubtitle = subtitleAt(subtitleRows[0].cues, displayPlayheadUs);
  const currentTranslation = subtitleRows[1] && subtitleAt(subtitleRows[1].cues, displayPlayheadUs);
  const selectedTranslation = selectedSubtitle?.track === 'translation';
  const trackSubtitleStyle = selectedTranslation
    ? doc?.translationTrack?.style
    : doc?.subtitleStyle;
  const subtitleScope =
    subtitleScopeSelection?.id === selectedId
      ? subtitleScopeSelection.scope
      : selectedSubtitle?.style
        ? 'subtitle'
        : 'track';
  const subtitleStyleToEdit =
    subtitleScope === 'subtitle' ? selectedSubtitle?.style : trackSubtitleStyle;
  const positionOverridden =
    selectedSubtitle?.style?.positionX !== undefined ||
    selectedSubtitle?.style?.positionY !== undefined;
  const canDragSubtitle =
    selectedSubtitle && !busy && !playing && (subtitleScope === 'subtitle' || !positionOverridden);
  function selectedSubtitleTrackLabel() {
    if (!doc?.translationTrack) return uiText('字幕轨');
    if (!selectedTranslation) return uiText('原文');
    return uiText('译文 · {0}', uiText(publishLanguageLabel(doc.translationTrack.language)));
  }
  const mainClips = clips.filter((clip) => clip.track === 'video');
  const subtitleGenerationDisabled = busy || !mainClips.some((clip) => !isNoteClip(clip));
  const manualSubtitleDisabled = busy || !duration;
  // 属性面板标题按选中对象区分：图文素材、图文、字幕、视频片段或音频片段，右侧标出所在位置。
  const selectedLook = selectedGraphic ?? selectedAsset;
  const transitionClip = clips.find(
    (clip) => clip.id === transitionClipId && clip.track === 'video',
  );
  const propertiesTitle = transitionClip
    ? uiText('转场')
    : selectedLook
      ? uiText(graphicLabel(selectedLook))
      : selectedSubtitle
        ? uiText('字幕')
        : selected
          ? isVideoTrack(selected.track)
            ? uiText('视频片段')
            : uiText('音频片段')
          : showCanvasSettings
            ? uiText('画布设置')
            : uiText('属性');
  const propertiesTrack = transitionClip
    ? uiText('V1 接缝')
    : selectedAsset
      ? uiText('图文素材')
      : selectedGraphic
        ? uiText('图文 {0}', selectedGraphic.track ?? 1)
        : selectedSubtitle
          ? selectedSubtitleTrackLabel()
          : selected
            ? trackLabels[selected.track]
            : '';
  const videoTrackCount = doc?.videoTrackCount ?? 1;
  // 时间轴从上到下的轨道（V3、V2、V1、配乐、音效），拖放时按行序号找轨道。
  // 要显示的音轨：有片段的总会显示，空的只在手动添加后显示。
  const audioTracks = useMemo(
    () => visibleAudioTracks({ clips: doc?.clips ?? [], audioTracks: doc?.audioTracks }),
    [doc?.clips, doc?.audioTracks],
  );
  const trackRows = useMemo(
    () => timelineRows(videoTrackCount, audioTracks),
    [videoTrackCount, audioTracks],
  );
  // 图文轨编号，最上面一条在最前（如 [2, 1]）。
  const graphicTracks = useMemo(
    () => Array.from({ length: graphicTrackCount }, (_, index) => graphicTrackCount - index),
    [graphicTrackCount],
  );
  // 时间轴全部行的 id，顺序与界面一致：素材轨道、图文轨、字幕轨。
  const timelineRowIds: string[] = [
    ...trackRows,
    ...graphicTracks.map(graphicRowId),
    ...subtitleRows.map((row) => row.id),
  ];
  const load = async () => {
    const next = await unwrap(window.studio.editing.get({ videoId: w.video.id }));
    if (mounted.current) {
      setState(next);
      if (!documentRef.current) {
        setDoc(next.document);
        const preferredId = readEditingPreference(`editing-selected-clip:${w.video.id}`);
        selectItem(
          next.document.clips.find((clip) => clip.id === preferredId)?.id ??
            next.document.clips[0]?.id ??
            '',
        );
      }
    }
    return next;
  };
  useEffect(() => {
    mounted.current = true;
    void load().catch((e) => setError(String(e.message ?? e)));
    return () => {
      mounted.current = false;
    };
  }, [w.video.id, workspaceStamp]);
  useEffect(
    () =>
      window.studio.subscribe((event) => {
        if (event.type === 'editing.updated' && event.payload?.videoId === w.video.id)
          void load().catch((e) => setError(e.message));
        if (event.type === 'editing.renderProgress' && event.payload?.videoId === w.video.id)
          setExportProgress(event.payload.progress);
        if (
          event.type === 'editing.subtitles' &&
          event.payload?.videoId === w.video.id &&
          subtitleRunning.current
        )
          setSubtitleProgress({
            done: event.payload.done,
            total: event.payload.total,
            phase: event.payload.phase,
          });
      }),
    [w.video.id],
  );
  useEffect(() => {
    if (!active) return;
    const timer = setInterval(() => void load().catch(() => {}), 1200);
    return () => clearInterval(timer);
  }, [active?.id]);
  useEffect(() => {
    onDirtyChange(dirty);
    setGuard(async (next) => {
      if (!dirty || (await confirmAction(uiText('剪辑有未保存修改，放弃修改并离开？')))) next();
    });
    return () => {
      onDirtyChange(false);
      setGuard(null);
    };
  }, [dirty]);
  useEffect(() => {
    if (!doc || !state) return;
    if (!showCanvasSettings)
      writeEditingPreference(`editing-selected-clip:${w.video.id}`, selectedId);
  }, [doc, state, selectedId, w.video.id, showCanvasSettings]);
  // 时间轴只有横向内容：Ctrl/Cmd+滚轮用于缩放时间轴（以指针处时间点为锚点）；
  // 普通鼠标滚轮（纵向）改为左右滚动；触控板横扫和 Shift+滚轮本身就是横向，交给浏览器处理。
  // 需要非被动监听才能阻止浏览器缩放或外层页面跟着上下滚动。
  const timelineReady = Boolean(doc && state);
  useEffect(() => {
    const body = timelineBody.current;
    if (!timelineReady || !body) return;
    const handleTimelineWheel = (event: WheelEvent) => {
      if (event.ctrlKey || event.metaKey) {
        event.preventDefault();
        const currentZoom = zoomRef.current;
        const nextZoom = zoomByWheel(currentZoom, event.deltaY);
        if (nextZoom === currentZoom) return;
        const editArea = body.querySelector('.timeline-editor-edit-area');
        if (editArea) {
          const pointerX = event.clientX - editArea.getBoundingClientRect().left;
          pendingZoomScrollLeft.current = scrollLeftForZoomAnchor({
            currentZoom,
            nextZoom,
            scrollLeft: timelineScrollLeft.current,
            pointerX,
            startLeft: TIMELINE_START_LEFT,
          });
        }
        zoomRef.current = nextZoom;
        setZoom(nextZoom);
        writeTimelineZoom(w.video.id, nextZoom);
        return;
      }
      if (Math.abs(event.deltaY) <= Math.abs(event.deltaX)) return;
      event.preventDefault();
      // 滚轮按行滚动时 deltaY 是行数，换算成像素。
      const pixels =
        event.deltaMode === WheelEvent.DOM_DELTA_LINE ? event.deltaY * 40 : event.deltaY;
      // 滚到最右端后不再增加：越界的滚动位置会让刻度尺按它排版，左侧刻度画不出来。
      const grid = body.querySelector('.timeline-editor-edit-area .ReactVirtualized__Grid');
      const maxScrollLeft = grid ? Math.max(0, grid.scrollWidth - grid.clientWidth) : Infinity;
      const scrollLeft = Math.min(maxScrollLeft, Math.max(0, timelineScrollLeft.current + pixels));
      timeline.current?.setScrollLeft(scrollLeft);
    };
    body.addEventListener('wheel', handleTimelineWheel, { passive: false });
    return () => body.removeEventListener('wheel', handleTimelineWheel);
  }, [timelineReady, w.video.id]);
  useEffect(() => {
    const targetScrollLeft = pendingZoomScrollLeft.current;
    if (targetScrollLeft === undefined) return;
    pendingZoomScrollLeft.current = undefined;
    const grid = timelineBody.current?.querySelector(
      '.timeline-editor-edit-area .ReactVirtualized__Grid',
    );
    const maxScrollLeft = grid ? Math.max(0, grid.scrollWidth - grid.clientWidth) : Infinity;
    const boundedScrollLeft = Math.min(maxScrollLeft, Math.max(0, targetScrollLeft));
    timelineScrollLeft.current = boundedScrollLeft;
    timeline.current?.setScrollLeft(boundedScrollLeft);
  }, [zoom]);
  useEffect(() => {
    timeline.current?.setTime(Math.min(time, duration));
    if (time > duration) setTime(duration);
  }, [time, duration, doc?.clips]);
  function defaultExportName(variantId?: string, includeSubtitles = true) {
    const variant = variantId
      ? doc?.variants?.find((item) => item.id === variantId)
      : doc?.variants?.find((item) => item.id === doc.activeVariantId);
    const variantSuffix = variant ? `-${variant.name.replace(':', 'x')}` : '';
    const subtitleSuffix = includeSubtitles ? '' : '-无字幕版';
    return `${w.video.title}${variantSuffix}${subtitleSuffix}.mp4`;
  }
  useEffect(() => {
    const output = state?.outputs.find((o) => o.id === requested?.id);
    if (busy || !output || output.status === 'running' || handledOutput.current === output.id)
      return;
    handledOutput.current = output.id;
    setRequested(undefined);
    if (output.status === 'cancelled') {
      exportQueue.current = undefined;
      setExportDialogOpen(false);
      setExportCancelling(false);
      setNotice(output.purpose === 'export' ? uiText('已取消导出。') : uiText('已取消预览。'));
      return;
    }
    if (output.status !== 'succeeded') {
      exportQueue.current = undefined;
      setExportDialogOpen(false);
      setExportCancelling(false);
      setError(output.error ?? uiText('处理已中断，请重试。'));
      return;
    }
    const queue = exportQueue.current;
    if (requested?.purpose === 'export' && output.fileId) {
      const nextVariantId = queue?.variantIds[0];
      if (queue && nextVariantId) {
        exportQueue.current = { ...queue, variantIds: queue.variantIds.slice(1) };
      } else {
        exportQueue.current = undefined;
        setExportDialogOpen(false);
        setExportCancelling(false);
      }
      void action(async () => {
        const result = await unwrap(
          window.studio.media.saveAs({
            fileId: output.fileId!,
            defaultName: defaultExportName(output.variantId, output.includeSubtitles ?? true),
          }),
        );
        if (nextVariantId && state?.document) {
          await startRenderForDocument(
            state.document,
            'export',
            queue.includeSubtitles,
            nextVariantId,
          );
          return;
        }
        if (result) setNotice(uiText('成片已导出。'));
      });
      return;
    }
    exportQueue.current = undefined;
    setExportDialogOpen(false);
    setExportCancelling(false);
  }, [state?.outputs, requested, busy]);
  async function action(
    fn: () => Promise<unknown>,
    reportError: (message: string) => void = setError,
  ) {
    if (loading.current) return;
    loading.current = true;
    setBusy(true);
    reportError('');
    try {
      await fn();
    } catch (e) {
      if (mounted.current) reportError(e instanceof Error ? e.message : String(e));
    } finally {
      loading.current = false;
      if (mounted.current) setBusy(false);
    }
  }
  /**
   * removedAudioTrack：这次修改是删除这条音轨。除此之外，删除或移走片段后变空的音轨
   * 留在时间轴上（记进 audioTracks），轨道不会在编辑中途消失，要用轨道标签上的删除按钮去掉。
   */
  function edit(next: EditDocument, removedAudioTrack?: AudioTrack) {
    if (!doc) return;
    const emptied = visibleAudioTracks(doc).filter(
      (track) =>
        track !== removedAudioTrack &&
        !next.clips.some((clip) => clip.track === track) &&
        !next.audioTracks?.includes(track),
    );
    if (emptied.length) next = { ...next, audioTracks: [...(next.audioTracks ?? []), ...emptied] };
    if (
      busy ||
      (editContent(next) === editContent(doc) && next.sourceSignature === doc.sourceSignature)
    )
      return;
    setPast((p) => [...p.slice(-99), doc]);
    setFuture([]);
    const normalized = quantizedClips(next.clips, next.spec.fps, state?.sources ?? []);
    if (normalized.some((c) => c.outUs <= c.inUs)) {
      setError(uiText('视频片段至少需要保留一帧。'));
      return;
    }
    setDoc({ ...next, clips: normalized });
  }
  // 撤销、重做和删除都会改变片段，右键菜单指向的片段可能已不存在，一律先关闭菜单。
  function undo() {
    if (!doc || !past.length || busy) return;
    setClipMenu(undefined);
    setFuture((f) => [doc, ...f]);
    setDoc({ ...past.at(-1)!, revision: doc.revision });
    setPast((p) => p.slice(0, -1));
  }
  function redo() {
    if (!doc || !future.length || busy) return;
    setClipMenu(undefined);
    setPast((p) => [...p, doc]);
    setDoc({ ...future[0], revision: doc.revision });
    setFuture((f) => f.slice(1));
  }
  async function save() {
    if (!doc || !state) throw Error(uiText('剪辑工程未就绪'));
    if (!dirty) return state.document;
    const saved = await unwrap(window.studio.editing.save(doc));
    if (mounted.current) {
      setDoc(saved);
      await load();
      await refresh();
    }
    return saved;
  }
  async function exportSubtitles() {
    if (!doc?.subtitles?.length) {
      setNotice(uiText('请先添加或生成字幕。'));
      return;
    }
    const saved = await save();
    const subtitleFile = await unwrap(
      window.studio.editing.exportSubtitles({
        videoId: w.video.id,
        expectedRevision: saved.revision,
      }),
    );
    const result = await unwrap(
      window.studio.media.saveAs({
        fileId: subtitleFile.fileId,
        defaultName: `${w.video.title}.srt`,
      }),
    );
    if (result) setNotice(uiText('字幕已导出。'));
  }

  /** 导出/合成预览前按需渲染缺失或参数已变更的动态图文与动态过场（命中 renderHash 缓存直接跳过）。 */
  async function ensureMotionAssetsRendered(saved: EditDocument): Promise<EditDocument> {
    let changed = false;
    const nextGraphics: EditGraphic[] = [];
    for (const graphic of saved.graphics ?? []) {
      if (!graphic.motion) {
        nextGraphics.push(graphic);
        continue;
      }
      const durationUs = Math.max(MIN_GRAPHIC_US, graphic.endUs - graphic.startUs);
      const expectedHash = motionRenderHash(graphic.motion, durationUs);
      if (
        graphic.motion.videoFileId &&
        graphic.motion.renderHash === expectedHash &&
        graphic.image
      ) {
        nextGraphics.push(graphic);
        continue;
      }
      const rendered = await unwrap(
        window.studio.renderGraphicMotion({
          videoId: w.video.id,
          motion: graphic.motion,
          durationSeconds: durationUs / 1e6,
          sessionId: graphicSessionId,
        }),
      );
      changed = true;
      nextGraphics.push({
        ...graphic,
        image: rendered.image,
        motion: {
          ...graphic.motion,
          videoFileId: rendered.videoFileId,
          renderHash: rendered.renderHash,
        },
      });
    }

    const nextClips: EditClip[] = [];
    for (const clip of saved.clips) {
      const transition = clip.transitionOut;
      if (transition?.type !== 'motion' || !transition.motion) {
        nextClips.push(clip);
        continue;
      }
      const durationUs = Math.max(100_000, transition.durationUs);
      const expectedHash = motionRenderHash(transition.motion, durationUs);
      if (transition.motion.videoFileId && transition.motion.renderHash === expectedHash) {
        nextClips.push(clip);
        continue;
      }
      const rendered = await unwrap(
        window.studio.renderGraphicMotion({
          videoId: w.video.id,
          motion: transition.motion,
          durationSeconds: durationUs / 1e6,
          sessionId: graphicSessionId,
        }),
      );
      changed = true;
      nextClips.push({
        ...clip,
        transitionOut: {
          ...transition,
          motion: {
            ...transition.motion,
            videoFileId: rendered.videoFileId,
            renderHash: rendered.renderHash,
          },
          posterFileId: rendered.image.fileId,
        },
      });
    }

    if (!changed) return saved;
    const updated = await unwrap(
      window.studio.editing.save({
        ...saved,
        clips: nextClips,
        ...(saved.graphics ? { graphics: nextGraphics } : {}),
      }),
    );
    if (mounted.current) {
      setDoc(updated);
      documentRef.current = updated;
    }
    return updated;
  }

  async function startRenderForDocument(
    saved: EditDocument,
    purpose: 'preview' | 'export',
    includeSubtitles: boolean,
    variantId?: string,
  ) {
    const readyDoc = await ensureMotionAssetsRendered(saved);
    const renderDoc = variantDocumentForRender(readyDoc, variantId);
    const output = await unwrap(
      window.studio.editing.render({
        videoId: w.video.id,
        expectedRevision: readyDoc.revision,
        purpose,
        includeSubtitles,
        ...(variantId ? { variantId } : {}),
        // 圆角背景的字幕在这里量好折行和宽度，导出据此画框（后台进程没法量字）。
        subtitleLayouts: measureSubtitleLayouts(
          includeSubtitles ? (renderDoc.subtitles ?? []) : [],
          renderDoc.subtitleStyle,
          outputFrame(renderDoc),
          renderDoc.translationTrack,
        ),
      }),
    );
    if (!mounted.current) return;
    handledOutput.current = '';
    setRequested({ id: output.id, purpose });
    if (purpose === 'export') {
      setExportProgress(undefined);
      setExportCancelling(false);
      setExportDialogOpen(true);
    }
    await load();
  }

  async function confirmPlaceholderRender(purpose: 'preview' | 'export') {
    const unfilled = (doc?.clips ?? []).filter(isNoteClip).length;
    const mainClips = (doc?.clips ?? []).filter((clip) => clip.track === 'video');
    if (unfilled && mainClips.every(isNoteClip)) {
      setNotice(uiText('视频轨上只有剪辑占位块，请先把素材放进去。'));
      return false;
    }
    if (
      unfilled &&
      !(await confirmAction(
        uiText(
          '还有 {0} 个占位没有放素材，{1}时会跳过它们，继续吗？',
          unfilled,
          purpose === 'export' ? uiText('导出') : uiText('预览'),
        ),
      ))
    ) {
      return false;
    }
    return true;
  }

  async function render(purpose: 'preview' | 'export', includeSubtitles = true) {
    if (!(await confirmPlaceholderRender(purpose))) return;
    exportQueue.current = undefined;
    const saved = await save();
    const variantId = saved.variants?.length ? saved.activeVariantId : undefined;
    await startRenderForDocument(saved, purpose, includeSubtitles, variantId);
  }

  async function exportAllVariants(includeSubtitles = true) {
    if (!(await confirmPlaceholderRender('export'))) return;
    const saved = await save();
    const variants = saved.variants ?? [];
    if (variants.length <= 1) {
      await startRenderForDocument(saved, 'export', includeSubtitles, variants[0]?.id);
      return;
    }
    const [first, ...rest] = variants;
    exportQueue.current = {
      variantIds: rest.map((item) => item.id),
      includeSubtitles,
      revision: saved.revision,
    };
    await startRenderForDocument(saved, 'export', includeSubtitles, first.id);
  }
  // 取消导出：后台中止合成，结果变为已取消后由上面的处理关闭弹窗并提示。
  async function cancelExport() {
    if (!activeExport) return;
    setExportCancelling(true);
    try {
      await unwrap(
        window.studio.editing.cancelRender({ videoId: w.video.id, outputId: activeExport.id }),
      );
      await load();
    } catch (cancelError) {
      setExportCancelling(false);
      setError(cancelError instanceof Error ? cancelError.message : String(cancelError));
    }
  }
  function seek(next: number) {
    const bounded = Math.max(0, Math.min(duration, next));
    playheadSeconds.current = bounded;
    setTime(bounded);
    timeline.current?.setTime(bounded);
  }
  // 在时间轴上点击、拖动播放头时，监视器切回成片，看到的就是时间轴上这一刻的画面。
  /**
   * 在时间轴上定位用到某个素材的片段：选中它、播放头移到片段开头、时间轴滚到能看见它
   * （片段放在可视区域左侧三分之一处）。同一素材用了多处时，连续点击按时间先后依次切换。
   */
  function locateSource(source: EditSource) {
    const uses = clips
      .filter((clip) => clip.sourceId === source.id)
      .sort((left, right) => left.startUs - right.startUs);
    if (!uses.length) return;
    const previous = locateCursor.current;
    const index = previous?.sourceId === source.id ? (previous.index + 1) % uses.length : 0;
    locateCursor.current = { sourceId: source.id, index };
    const clip = uses[index];
    setPlaying(false);
    selectItem(clip.id);
    seekOnTimeline(clip.startUs / 1e6);
    const area = timelineBody.current?.querySelector('.timeline-editor-edit-area');
    const visibleWidth = area?.clientWidth ?? 0;
    const clipLeft = TIMELINE_START_LEFT + (clip.startUs / 1e6) * zoom;
    timeline.current?.setScrollLeft(Math.max(0, clipLeft - visibleWidth / 3));
    if (uses.length > 1) setNotice(uiText('第 {0} 处，共 {1} 处', index + 1, uses.length));
  }
  function seekOnTimeline(next: number) {
    setMonitorMode('program');
    seek(next);
  }
  // 当前播放头时刻：播放中取每帧回报的值，暂停时取界面时间。
  function playhead() {
    return playing ? playheadSeconds.current : time;
  }
  // 实时播放的时钟回报：时间轴指针每帧移动，界面时间节流更新，避免整个工作台每帧重绘。
  function handlePlaybackTime(timeUs: number) {
    const seconds = timeUs / 1e6;
    playheadSeconds.current = seconds;
    timeline.current?.setTime(seconds);
    const nowMs = performance.now();
    if (nowMs - lastTimeStateMs.current < TIME_STATE_INTERVAL_MS) return;
    lastTimeStateMs.current = nowMs;
    setTime(seconds);
  }
  // 停止播放时把节流期间未写入的最新时刻补上，避免画面和时间退回。
  function stopPlayback(atSeconds: number) {
    setPlaying(false);
    setTime(atSeconds);
  }
  function togglePlayback() {
    if (playing) {
      stopPlayback(playheadSeconds.current);
      return;
    }
    // 距结尾不足半帧也视为已播完，从头开始。
    const halfFrame = 0.5 / (doc?.spec.fps ?? 24);
    if (time >= duration - halfFrame) seek(0);
    setPlaying(true);
  }
  function patchClip(patch: Partial<EditClip>) {
    if (doc && selected)
      edit({
        ...doc,
        clips: doc.clips.map((c) => (c.id === selected.id ? { ...c, ...patch } : c)),
      });
  }
  function remove() {
    setClipMenu(undefined);
    if (doc && selectedAsset) {
      edit({
        ...doc,
        graphicLibrary: graphicLibrary.filter((item) => item.id !== selectedAsset.id),
      });
      selectItem('');
      return;
    }
    if (doc && selectedGraphic) {
      edit({ ...doc, graphics: graphics.filter((item) => item.id !== selectedGraphic.id) });
      selectItem('');
      return;
    }
    if (doc && selectedSubtitle) {
      edit({ ...doc, subtitles: subtitles.filter((item) => item.id !== selectedSubtitle.id) });
      selectItem('');
      return;
    }
    if (doc && selected) {
      edit({ ...doc, clips: doc.clips.filter((c) => c.id !== selected.id) });
      selectItem('');
    }
  }
  // 播放头在片段内部时返回素材内的分割点（对齐到帧），否则 undefined。
  function splitPointFor(clip: EditClip | undefined) {
    // 占位块只是提醒，没有素材可分。
    if (!doc || !clip || clip.note) return undefined;
    const offsetUs =
      (Math.round((playhead() - clip.startUs / 1e6) * doc.spec.fps) / doc.spec.fps) * 1e6;
    const point = Math.round(clipSourceUs(clip, offsetUs));
    if (point <= clip.inUs || point >= clip.outUs) return undefined;
    return point;
  }
  // 选中某个 V1 片段尾部的接缝，在属性面板编辑转场。
  function selectTransition(clipId: string) {
    setPropertySelection({ kind: 'transition', id: clipId });
  }
  function changeTransition(clipId: string, transition: EditTransition | undefined) {
    if (!doc) return;
    edit({
      ...doc,
      clips: doc.clips.map((clip) => {
        if (clip.id !== clipId) return clip;
        const { transitionOut: _previous, ...rest } = clip;
        return transition ? { ...rest, transitionOut: transition } : rest;
      }),
    });
  }
  // 右键“添加转场”：没有转场时先加一个默认闪白，再选中接缝。
  function addTransition() {
    if (!selected || selected.track !== 'video') return;
    if (!selected.transitionOut)
      changeTransition(selected.id, {
        type: 'flash',
        durationUs: TRANSITION_DEFAULTS.flash.durationUs,
      });
    selectTransition(selected.id);
  }
  function split() {
    const point = splitPointFor(selected);
    if (!doc || !selected || point === undefined) return;
    const next = {
      ...selected,
      id: crypto.randomUUID(),
      inUs: point,
      startUs: Math.round(playhead() * 1e6),
    };
    edit({
      ...doc,
      clips: doc.clips.flatMap((c) =>
        c.id === selected.id ? [{ ...c, outUs: point, transitionOut: undefined }, next] : [c],
      ),
    });
    selectItem(next.id);
  }
  function move(direction: number) {
    if (!doc || !selected || selected.track !== 'video') return;
    const video = doc.clips.filter((c) => c.track === 'video'),
      index = video.findIndex((c) => c.id === selected.id),
      target = index + direction;
    if (target < 0 || target >= video.length) return;
    [video[index], video[target]] = [video[target], video[index]];
    edit({ ...doc, clips: [...video, ...doc.clips.filter((c) => c.track !== 'video')] });
  }
  function patchSubtitle(patch: Partial<EditSubtitle>) {
    if (!doc || !selectedSubtitle) return;
    const next = { ...selectedSubtitle, ...patch };
    if (next.endUs - next.startUs < MIN_SUBTITLE_US) return;
    edit({
      ...doc,
      subtitles: subtitles.map((item) => (item.id === next.id ? next : item)),
    });
  }
  function setSelectedSubtitleStyle(style: SubtitleStyle | undefined) {
    if (!doc || !selectedSubtitle) return;
    if (subtitleScope === 'subtitle') {
      patchSubtitle({ style });
      return;
    }
    if (selectedTranslation && doc.translationTrack)
      edit({ ...doc, translationTrack: { ...doc.translationTrack, style } });
    else edit({ ...doc, subtitleStyle: style });
  }
  function moveSelectedSubtitle(position: SubtitlePosition) {
    setSelectedSubtitleStyle(normalizeSubtitleStyle({ ...subtitleStyleToEdit, ...position }));
  }
  function addSubtitle(track?: 'translation') {
    if (!doc || busy) return;
    const position = playhead();
    stopPlayback(position);
    setMonitorMode('program');
    const trackSubtitles = subtitles.filter((item) => item.track === track);
    const existingSubtitle = subtitleAt(trackSubtitles, Math.round(position * 1e6));
    if (existingSubtitle) {
      selectItem(existingSubtitle.id);
      setSubtitleFocusId(existingSubtitle.id);
      setNotice(uiText('当前位置已有字幕，可以直接修改；补录新字幕请把播放头移到空白处。'));
      return;
    }
    const range = manualSubtitleRange(trackSubtitles, position * 1e6, duration * 1e6);
    if (!range) {
      setNotice(uiText('当前位置剩余空隙不足 0.2 秒，请把播放头移到需要补字幕的空白处。'));
      return;
    }
    const subtitle: EditSubtitle = {
      id: crypto.randomUUID(),
      ...range,
      text: '新字幕',
      ...(track ? { track } : {}),
    };
    edit({
      ...doc,
      subtitles: [...subtitles, subtitle].sort((first, second) => first.startUs - second.startUs),
    });
    selectItem(subtitle.id);
    setSubtitleFocusId(subtitle.id);
  }
  // 修改时间轴上的图文后按当前画面重新量字，导出才能画出包住文字的色块。
  function patchGraphic(next: EditGraphic) {
    if (!doc) return;
    if (next.endUs - next.startUs < MIN_GRAPHIC_US) return;
    if (next.lines.some((line) => line.atUs >= next.endUs - next.startUs)) return;
    const measured = measureGraphic(next, frame);
    edit({
      ...doc,
      graphics: graphics.map((item) => (item.id === measured.id ? measured : item)),
    });
  }
  // 修改素材栏里的图文素材；不影响已经放到时间轴上的图文。
  function patchAsset(next: GraphicAsset) {
    if (!doc) return;
    const measured = measureGraphic(next, frame);
    edit({
      ...doc,
      graphicLibrary: graphicLibrary.map((item) => (item.id === measured.id ? measured : item)),
    });
  }
  function addAssets(assets: GraphicAsset[], replaceScript = false) {
    if (!doc) return;
    const kept = replaceScript
      ? graphicLibrary.filter((item) => item.origin !== 'script')
      : graphicLibrary;
    const measured = assets.map((asset) => measureGraphic(asset, frame));
    edit({ ...doc, graphicLibrary: [...kept, ...measured] });
    return measured;
  }
  function openGraphicCanvas(kind: 'asset' | 'clip', graphic: GraphicAsset | EditGraphic) {
    if (busy || !graphic.canvas) return;
    stopPlayback(playhead());
    selectItem(graphic.id);
    setCanvasEditor({ kind, id: graphic.id, canvas: graphic.canvas });
  }
  function insertMotionPreset(presetId: string, override?: { startUs: number; track: number }) {
    const preset = getMotionPreset(presetId);
    const motion = createMotionFromPreset(presetId, { frame });
    if (!doc || !preset || !motion || busy) return;
    // 直接放到当前播放头（或拖放落点）的时间轴上并选中，不绕道左侧素材箱。
    const startUs = override
      ? Math.max(0, override.startUs)
      : Math.max(0, Math.round(playhead() * 1e6));
    const defaultDurationUs = Math.round(preset.defaultDurationSeconds * 1e6);
    const totalUs = programDuration(doc.clips);
    const clampedEndUs =
      totalUs > startUs + MIN_GRAPHIC_US
        ? Math.min(startUs + defaultDurationUs, totalUs)
        : startUs + defaultDurationUs;
    const endUs = Math.max(startUs + MIN_GRAPHIC_US, clampedEndUs);

    let targetTrack = override?.track ?? 1;
    let nextTrackCount = Math.max(graphicTrackCount, targetTrack);
    if (!override) {
      let foundFree = false;
      for (let track = 1; track <= graphicTrackCount; track++) {
        const overlaps = graphics.some(
          (item) => (item.track ?? 1) === track && item.startUs < endUs && item.endUs > startUs,
        );
        if (!overlaps) {
          targetTrack = track;
          foundFree = true;
          break;
        }
      }
      if (!foundFree && graphicTrackCount < MAX_GRAPHIC_TRACKS) {
        nextTrackCount = graphicTrackCount + 1;
        targetTrack = nextTrackCount;
      }
    }

    const graphic: EditGraphic = {
      id: crypto.randomUUID(),
      startUs,
      endUs,
      track: targetTrack,
      template: 'image',
      lines: [],
      position: 'center',
      canvasScale: 0.8,
      motion,
    };
    edit({
      ...doc,
      graphics: [...graphics, graphic],
      ...(nextTrackCount !== graphicTrackCount ? { graphicTrackCount: nextTrackCount } : {}),
    });
    selectItem(graphic.id);
    setMonitorMode('program');
    setNotice(uiText('已添加到时间轴：{0}', uiText(preset.name)));
  }
  function updateMotionTransition(
    clip: EditClip,
    nextMotion: GraphicMotion,
    durationUsOverride?: number,
  ) {
    const existing = clip.transitionOut;
    const durationUs =
      durationUsOverride ?? existing?.durationUs ?? TRANSITION_DEFAULTS.motion.durationUs;
    changeTransition(clip.id, {
      ...(existing?.sound ? { sound: existing.sound, soundVolume: existing.soundVolume } : {}),
      type: 'motion',
      durationUs,
      motion: nextMotion,
      ...(existing?.posterFileId ? { posterFileId: existing.posterFileId } : {}),
    });
  }
  function applyMotionTransitionPreset(clip: EditClip, presetId: string) {
    const preset = getMotionPreset(presetId);
    const motion = createMotionFromPreset(presetId, { frame });
    if (!preset || !motion) return;
    updateMotionTransition(clip, motion, Math.round(preset.defaultDurationSeconds * 1e6));
  }
  function applyGraphicCanvas(canvas: GraphicCanvas, image: GraphicImage) {
    const current = documentRef.current;
    if (!mounted.current || !current || current.videoId !== w.video.id || !canvasEditor) return;
    if (canvasEditor.kind === 'new') {
      const asset: GraphicAsset = {
        id: crypto.randomUUID(),
        origin: 'manual',
        template: 'image',
        lines: [],
        image,
        canvas,
        canvasScale: 0.8,
        position: 'top-left',
      };
      edit({ ...current, graphicLibrary: [...(current.graphicLibrary ?? []), asset] });
      selectItem(asset.id);
    } else {
      // 改变子画布长宽比时，保持用户在大小滑块上设置的相对比例。
      const replaceCanvas = <T extends GraphicAsset | EditGraphic>(item: T): T =>
        item.id === canvasEditor.id
          ? {
              ...item,
              canvas,
              image,
              scale: undefined,
              canvasScale: graphicRelativeScale(item, frame),
            }
          : item;
      if (canvasEditor.kind === 'asset')
        edit({ ...current, graphicLibrary: current.graphicLibrary?.map(replaceCanvas) });
      else edit({ ...current, graphics: current.graphics?.map(replaceCanvas) });
    }
    setCanvasEditor(undefined);
  }
  function shareGraphicAsset(asset: GraphicAsset) {
    return action(async () => {
      await unwrap(window.studio.editing.shareGraphicAsset({ videoId: w.video.id, asset }));
      await load();
      if (mounted.current) setNotice(uiText('已存入项目共享，其他集可复制使用。'));
    });
  }

  async function copySharedGraphicAssets(
    sharedIds: string[],
    versionIds: string[],
  ): Promise<boolean> {
    if (!sharedIds.length && !versionIds.length) return false;
    const session = { videoId: w.video.id, sessionId: graphicSessionId };
    let copied = false;
    await action(async () => {
      const assets: GraphicAsset[] = [];
      try {
        // 按顺序接收暂存文件，整批成功才写入草稿，同时限制图片探测进程数量。
        for (const sharedId of sharedIds) {
          const asset = await unwrap(
            window.studio.editing.copySharedGraphicAsset({ ...session, sharedId }),
          );
          assets.push(asset);
        }
        for (const versionId of versionIds) {
          const asset = await unwrap(
            window.studio.editing.copySharedImage({ ...session, versionId }),
          );
          assets.push(asset);
        }
        const current = documentRef.current;
        if (!mounted.current || current?.videoId !== session.videoId) return;
        const measured = assets.map((asset) => measureGraphic(asset, outputFrame(current)));
        setPast((previous) => [...previous.slice(-99), current]);
        setFuture([]);
        setDoc({ ...current, graphicLibrary: [...(current.graphicLibrary ?? []), ...measured] });
        setSharedImportRevision((previous) => previous + 1);
        copied = true;
        selectItem(measured[0].id);
        setNotice(uiText('已导入 {0} 个图文到本集，修改不会影响项目共享素材。', measured.length));
      } finally {
        if (!copied) {
          const fileIds = assets.flatMap((asset) => (asset.image ? [asset.image.fileId] : []));
          if (fileIds.length)
            await unwrap(
              window.studio.editing.updateGraphicDraft({ ...session, action: 'discard', fileIds }),
            );
        }
      }
    }, setNotice);
    return copied;
  }

  function removeSharedGraphicAsset(shared: SharedGraphicAsset) {
    return action(async () => {
      if (!(await confirmAction(uiText('删除这条项目共享图文？已复制到各集的素材不受影响。'))))
        return;
      await unwrap(
        window.studio.editing.removeSharedGraphicAsset({
          videoId: w.video.id,
          sharedId: shared.id,
        }),
      );
      await load();
      if (mounted.current) setNotice(uiText('已删除项目共享图文。'));
    });
  }

  /** 新建文字图文素材：文字先用占位内容，选中后在属性面板里修改。 */
  function createAsset(template: Exclude<GraphicTemplate, 'image'>) {
    const placeholder: Record<typeof template, string[]> = {
      card: ['要点', '说明文字'],
      corner: ['角标文字'],
      title: ['标题'],
    };
    const [asset] =
      addAssets([
        {
          id: crypto.randomUUID(),
          origin: 'manual',
          template,
          lines: placeholder[template].map((text, index) => ({
            id: crypto.randomUUID(),
            text,
            atUs: template === 'card' ? index * 1_000_000 : 0,
          })),
        },
      ]) ?? [];
    if (asset) selectItem(asset.id);
  }
  /** 导入图片（logo、徽章等）作为图片图文素材，默认放右下角。 */
  function importImageAsset() {
    return action(async () => {
      const image = await unwrap(
        window.studio.editing.importGraphicImage({
          videoId: w.video.id,
          sessionId: graphicSessionId,
        }),
      );
      if (!image || !mounted.current) return;
      // 导入期间 busy 为真，edit() 会忽略修改，这里直接写入文档和撤销历史。
      const current = documentRef.current;
      if (!current) return;
      const asset: GraphicAsset = {
        id: crypto.randomUUID(),
        origin: 'manual',
        template: 'image',
        lines: [],
        image,
      };
      setPast((p) => [...p.slice(-99), current]);
      setFuture([]);
      setDoc({ ...current, graphicLibrary: [...(current.graphicLibrary ?? []), asset] });
      selectItem(asset.id);
    });
  }
  /**
   * 从剧本提取图文素材：剧本里每个【图文：…】标记成为「图文」页里的一个素材，附出处提示。
   * 替换之前从剧本提取的素材（先确认，可撤销）；手动新建的和已放到时间轴上的图文不受影响。
   */
  function extractScriptAssets() {
    return action(async () => {
      if (!doc) return;
      const previous = graphicLibrary.filter((item) => item.origin === 'script');
      if (
        previous.length &&
        !(await confirmAction(
          uiText(
            '重新提取会替换之前从剧本提取的 {0} 个图文素材（可撤销），继续吗？',
            previous.length,
          ),
        ))
      )
        return;
      const result = await unwrap(
        window.studio.editing.scriptGraphicAssets({ videoId: w.video.id }),
      );
      if (!mounted.current) return;
      if (!result.assets.length) {
        setNotice(
          uiText('剧本里没有图文标记。在剧本里单独一行写【图文：文字卡｜第一行｜第二行】。'),
        );
        return;
      }
      const current = documentRef.current ?? doc;
      const measured = result.assets.map((asset) => measureGraphic(asset, outputFrame(current)));
      setPast((p) => [...p.slice(-99), current]);
      setFuture([]);
      setDoc({
        ...current,
        graphicLibrary: [
          ...(current.graphicLibrary ?? []).filter((item) => item.origin !== 'script'),
          ...measured,
        ],
      });
      setNotice(uiText('已从剧本提取 {0} 个图文素材，拖到图文轨上使用。', measured.length));
    });
  }
  /** 把图文素材放到时间轴上（素材的副本），并选中它。 */
  function placeAsset(asset: GraphicAsset, startUs: number, track: number) {
    if (!doc) return;
    const graphic = measureGraphic(
      graphicFromAsset(asset, { id: crypto.randomUUID(), startUs, track }),
      frame,
    );
    edit({ ...doc, graphics: [...graphics, graphic] });
    selectItem(graphic.id);
    setMonitorMode('program');
  }
  function addGraphicTrack() {
    if (!doc || graphicTrackCount >= MAX_GRAPHIC_TRACKS) return;
    edit({ ...doc, graphicTrackCount: graphicTrackCount + 1 });
  }
  function selectItem(id: string) {
    setPropertySelection(id ? { kind: 'item', id } : undefined);
  }
  function toggleCanvasSettings() {
    if (!showCanvasSettings) setMonitorMode('program');
    setPropertySelection((current) =>
      current?.kind === 'canvas' ? current.previous : { kind: 'canvas', previous: current },
    );
  }
  function remeasureForFrame(next: EditDocument) {
    const nextFrame = outputFrame(next);
    if (nextFrame.width === frame.width && nextFrame.height === frame.height) return next;
    // 图文折行依赖输出尺寸；与画幅变更一起撤销，拖动视频时无需重新量字。
    return {
      ...next,
      graphics: next.graphics?.map((graphic) => measureGraphic(graphic, nextFrame)),
      graphicLibrary: next.graphicLibrary?.map((asset) => measureGraphic(asset, nextFrame)),
    };
  }
  function changeCanvas(settings: OutputCanvas) {
    if (!doc) return;
    const nextCanvas = storedCanvas(settings);
    const variants = doc.variants?.map((variant) =>
      variant.id === doc.activeVariantId
        ? { ...variant, name: variantRatioLabel(doc.spec.aspectRatio, settings) }
        : variant,
    );
    const next = remeasureForFrame({
      ...doc,
      canvas: nextCanvas,
      ...(variants ? { variants } : {}),
    });
    edit(next);
  }
  function switchEditingVariant(variantId: string) {
    if (!doc || doc.activeVariantId === variantId) return;
    edit(remeasureForFrame(applyVariant(doc, variantId)));
  }
  function addEditingVariant(ratio: VariantRatio) {
    if (!doc) return;
    edit(remeasureForFrame(addVariant(doc, ratio, crypto.randomUUID())));
  }
  function removeEditingVariant(variantId: string) {
    if (!doc) return;
    const target = doc.variants?.find((item) => item.id === variantId);
    if (!target) return;
    void confirmAction(
      uiText('确定删除“{0}”版式吗？该版式的画布、字幕与图文排版将被移除。', target.name),
      { confirmLabel: uiText('删除') },
    ).then((confirmed) => {
      if (confirmed) edit(remeasureForFrame(removeVariant(doc, variantId)));
    });
  }
  function toggleTrackVisibility(rowId: string) {
    if (!doc) return;
    const current = doc.hiddenTracks ?? [];
    const nextHidden = current.includes(rowId)
      ? current.filter((item) => item !== rowId)
      : [...current, rowId];
    edit({
      ...doc,
      hiddenTracks: nextHidden.length ? nextHidden : undefined,
    });
  }
  // 只能删除最上面一条空的图文轨，避免轨道编号错位。
  const canRemoveGraphicTrack =
    graphicTrackCount > 1 && !graphics.some((item) => (item.track ?? 1) === graphicTrackCount);
  function removeTopGraphicTrack() {
    if (!doc || !canRemoveGraphicTrack) return;
    edit({ ...doc, graphicTrackCount: graphicTrackCount - 1 });
  }
  function moveGraphicToTrack(track: number) {
    if (!doc || !selectedGraphic) return;
    edit({
      ...doc,
      graphics: graphics.map((item) =>
        item.id === selectedGraphic.id ? { ...item, track } : item,
      ),
    });
  }
  /**
   * 自动生成字幕：后台逐段识别 V1 片段的原声，结果整体替换字幕轨（可撤销）。
   * 主按钮按原声生成；只有双语入口选择译文语言。识别失败的片段跳过并汇总。
   */
  function generateSubtitles(secondLanguage?: string) {
    setSubtitleDialogOpen(false);
    return action(async () => {
      if (!doc) return;
      subtitleRunning.current = true;
      setSubtitleProgress({ done: 0, total: clips.filter((c) => c.track === 'video').length });
      try {
        const result = await unwrap(
          window.studio.editing.transcribe({
            videoId: w.video.id,
            clips: doc.clips,
            secondLanguage,
          }),
        );
        if (!mounted.current) return;
        // 识别期间 busy 为真，edit() 会忽略修改，这里直接写入文档和撤销历史。
        // 合并规则与外部 agent 生成字幕共用（见 subtitle-merge.ts）。
        const current = documentRef.current ?? doc;
        const nextDocument = mergeTranscribedSubtitles(current, result);
        if (nextDocument) {
          setPast((p) => [...p.slice(-99), current]);
          setFuture([]);
          setDoc(nextDocument);
        }
        setNotice(uiText('已生成 {0} 条字幕。', result.subtitles.length));
        // 失败原因（如服务不支持语音识别）需要看清楚，放进可手动关闭的错误条，同样的原因只写一次。
        if (result.failures.length) {
          const titles = result.failures.map((item) => item.title).join('、');
          const reasons = [...new Set(result.failures.map((item) => item.message))].join('；');
          setError(uiText('{0} 段识别失败（{1}）：{2}', result.failures.length, titles, reasons));
        }
      } finally {
        subtitleRunning.current = false;
        if (mounted.current) setSubtitleProgress(undefined);
      }
    });
  }
  /**
   * 按标注插入 B-roll：在原句说完处切开主线片段并插入讲解等 B-roll（可撤销）。
   * 插入时刻优先用字幕，所以先生成字幕再插入更准；找不到插入点的列在提示里，由用户手动拖入。
   */
  async function placeBRoll() {
    if (!doc || !state) return;
    const message = subtitles.length
      ? uiText('在原句说完处切开主线片段，插入带标注的 B-roll（可撤销）。继续？')
      : uiText('还没有字幕，将按分镜镜头的时间估算插入点；先生成字幕会更准。继续插入（可撤销）？');
    if (
      !(await confirmAction(message, { title: uiText('按标注插入'), confirmLabel: uiText('插入') }))
    )
      return;
    const result = insertBRoll({
      clips: doc.clips,
      sources: state.sources,
      subtitles,
      graphics,
      fps: doc.spec.fps,
    });
    // 切点之后的字幕和图文随画面后移，一次修改只占一步撤销。
    if (result.placed.length)
      edit({
        ...doc,
        clips: result.clips,
        ...(doc.subtitles ? { subtitles: result.subtitles } : {}),
        ...(doc.graphics ? { graphics: result.graphics } : {}),
      });
    const missing = result.unplaced.length
      ? uiText('{0} 段未找到插入点：{1}', result.unplaced.length, result.unplaced.join('、'))
      : '';
    if (!result.placed.length && !result.unplaced.length) {
      setNotice(uiText('没有需要插入的 B-roll：带标注的 B-roll 都已在视频轨上。'));
      return;
    }
    setNotice([uiText('已插入 {0} 段', result.placed.length), missing].filter(Boolean).join('；'));
  }
  // 素材栏标记是独立于剪辑工程的显示状态，立即落库，不进入撤销历史和未保存状态。
  function changeLibrary(sourceIds: string[], inLibrary: boolean) {
    return action(async () => {
      await unwrap(
        window.studio.editing.setInLibrary({ videoId: w.video.id, sourceIds, inLibrary }),
      );
      await load();
      if (!inLibrary && sourceIds.includes(previewSourceId)) setMonitorMode('program');
    });
  }
  function previewInMonitor(nextSource: EditSource, range?: { inUs: number; outUs: number }) {
    // 切到素材监视器时整片监视器卸载，先停止实时播放。
    setPlaying(false);
    setPreviewSourceId(nextSource.id);
    const inUs = range ? Math.max(0, Math.min(range.inUs, nextSource.durationUs)) : 0;
    const outUs = range ? Math.min(range.outUs, nextSource.durationUs) : 0;
    setMonitorRange(range && outUs > inUs ? { sourceId: nextSource.id, inUs, outUs } : undefined);
    setMonitorMode('source');
  }
  /**
   * 剪辑要点分析：模型读剧本列出冷开场等剪辑占位，结果放进素材栏（替换原有占位，可撤销）。
   * 占位只是提醒，不改动时间轴；分析期间可以继续剪辑，再点一次按钮取消。
   */
  async function analyzeNotes() {
    // 再次点击取消正在进行的分析。
    if (analyzeRequest.current) {
      const requestId = analyzeRequest.current;
      analyzeRequest.current = '';
      setAnalyzingNotes(false);
      await window.studio.authoring.cancel({ requestId });
      setNotice(uiText('已取消分析。'));
      return;
    }
    if (!doc || busy) return;
    if (
      notes.length &&
      !(await confirmAction(
        uiText('重新分析会替换现有的剪辑占位（时间轴上的占位块不受影响），继续吗？'),
      ))
    )
      return;
    const requestId = crypto.randomUUID();
    analyzeRequest.current = requestId;
    setAnalyzingNotes(true);
    try {
      const result = await unwrap(
        window.studio.authoring.analyzeEditNotes({ videoId: w.video.id, requestId }),
      );
      if (!mounted.current || analyzeRequest.current !== requestId) return;
      // 分析期间可以继续剪辑，结果并入最新的工程，作为一步可撤销的修改。
      const current = documentRef.current;
      if (!current) return;
      const nextDocument = { ...current, notes: result.notes };
      if (editContent(nextDocument) !== editContent(current)) {
        setPast((p) => [...p.slice(-99), current]);
        setFuture([]);
        setDoc(nextDocument);
      }
      setNotice(
        result.notes.length
          ? uiText('已分析出 {0} 个剪辑占位', result.notes.length)
          : uiText('剧本里没有需要剪辑处理的设计'),
      );
    } catch (reason) {
      if (mounted.current && analyzeRequest.current === requestId)
        setError(reason instanceof Error ? reason.message : String(reason));
    } finally {
      if (analyzeRequest.current === requestId) {
        analyzeRequest.current = '';
        if (mounted.current) setAnalyzingNotes(false);
      }
    }
  }
  // 时间轴上该时刻所在的 V1 占位块。
  function noteAt(timeUs: number) {
    return clips.find(
      (clip) =>
        clip.track === 'video' &&
        isNoteClip(clip) &&
        timeUs >= clip.startUs &&
        timeUs < clipEndUs(clip),
    );
  }
  // 按建议创建占位：建议放片头的按顺序排到 V1 最前，放片尾的排到最后（一次修改，可撤销）。
  function placeNotes() {
    if (!doc || !notes.length) return;
    edit({ ...doc, clips: placeNotesBySuggestion(doc.clips, notes) });
  }
  // 视频片段插到时间轴上选中的视频片段之后；没有选中视频片段时追加到末尾。
  function insertVideoRange(range: ClipRange) {
    if (!doc) return;
    if (selected?.note) {
      replaceSelectedRange(range);
      return;
    }
    const clip: EditClip = {
      id: crypto.randomUUID(),
      sourceId: range.sourceId,
      track: 'video',
      inUs: range.inUs,
      outUs: range.outUs,
      startUs: 0,
      volume: 1,
    };
    const anchorId = selected?.track === 'video' ? selected.id : '';
    edit({ ...doc, clips: insertVideoClipAfter(doc.clips, clip, anchorId) });
    selectItem(clip.id);
  }
  function appendAdoptedVideos() {
    if (!doc || !state || busy) return;
    const missing = missingMainTrackClips(doc.clips, state.initialClips, state.sources);
    if (!missing.length) return;
    // 每次补入都生成新片段标识，作为一次编辑进入撤销记录。
    const additions = missing.map((clip) => ({ ...clip, id: crypto.randomUUID() }));
    edit({ ...doc, clips: [...doc.clips, ...additions] });
    selectItem(additions[0].id);
    setMonitorMode('program');
  }
  function replaceSelectedRange(range: ClipRange) {
    if (!doc || !selected || !isVideoTrack(selected.track)) return;
    edit({ ...doc, clips: replaceClipRange(doc.clips, selected.id, range) });
  }
  /**
   * 把拖动位置换算成落点。落在哪条轨道、片段怎么放由 dropClip 决定，这里只负责：
   * 指针所在行 → 轨道（指针在第一行上方、即时间刻度区时不是有效落点，返回 undefined），
   * 指针横坐标 → 时间，以及落点指示线的位置（V1 吸附到片段边界，其他轨道即指针时间）。
   */
  function resolveDropTarget(
    event: React.DragEvent,
    kind: EditSource['kind'],
    defaultAudioTrack: AudioTrack = 'music',
  ) {
    const body = timelineBody.current;
    const area = body?.querySelector('.timeline-editor-edit-area');
    if (!doc || !body || !area) return;
    const areaBox = area.getBoundingClientRect();
    const bodyBox = body.getBoundingClientRect();
    const rows = [...area.querySelectorAll('.timeline-editor-edit-row')];
    const rowIndex = rows.findIndex((row) => {
      const rowBox = row.getBoundingClientRect();
      return event.clientY >= rowBox.top && event.clientY < rowBox.bottom;
    });
    // 上层视频轨只由用户通过「+」添加；拖到最上方轨道之上（刻度区）不是有效落点。
    const aboveRows = !!rows.length && event.clientY < rows[0].getBoundingClientRect().top;
    if (aboveRows) return;
    // 最下方的图文轨、字幕轨不接收视频；音频拖到那里（或还没有音轨时拖到任何地方）按默认音轨放置，
    // 对应音轨随之出现。
    if (rowIndex >= trackRows.length && kind !== 'audio') return;
    const rowTrack: EditClip['track'] = trackRows[rowIndex] ?? defaultAudioTrack;
    const track: EditClip['track'] =
      kind === 'audio'
        ? rowTrack === 'sfx' || rowTrack === 'music'
          ? rowTrack
          : defaultAudioTrack
        : rowTrack === 'video2' || rowTrack === 'video3'
          ? rowTrack
          : 'video';
    const pointerSeconds = Math.max(
      0,
      (event.clientX - areaBox.left + timelineScrollLeft.current - TIMELINE_START_LEFT) / zoom,
    );
    const pointerUs = Math.round(pointerSeconds * 1000) * 1000;
    const dropUs =
      kind === 'video' && track === 'video'
        ? videoBoundaryUs(doc.clips, videoInsertIndex(doc.clips, pointerUs))
        : pointerUs;
    const indicatorLeft =
      areaBox.left -
      bodyBox.left +
      TIMELINE_START_LEFT +
      (dropUs / 1e6) * zoom -
      timelineScrollLeft.current;
    return { rowTrack, track, pointerUs, indicatorLeft };
  }
  /**
   * 图文素材拖到时间轴的落点：指针在某条图文轨上就放进那条轨，在其他行上放进图文 1；
   * 开始时间取指针所在时刻。指针在刻度区之上时不是有效落点。
   */
  function resolveGraphicDrop(event: React.DragEvent) {
    const body = timelineBody.current;
    const area = body?.querySelector('.timeline-editor-edit-area');
    if (!doc || !body || !area) return undefined;
    const rows = [...area.querySelectorAll('.timeline-editor-edit-row')];
    if (rows.length && event.clientY < rows[0].getBoundingClientRect().top) return undefined;
    const rowIndex = rows.findIndex((row) => {
      const box = row.getBoundingClientRect();
      return event.clientY >= box.top && event.clientY < box.bottom;
    });
    const track = graphicRowTrack(timelineRowIds[rowIndex] ?? '') || 1;
    const areaBox = area.getBoundingClientRect();
    const bodyBox = body.getBoundingClientRect();
    const pointerSeconds = Math.max(
      0,
      (event.clientX - areaBox.left + timelineScrollLeft.current - TIMELINE_START_LEFT) / zoom,
    );
    const startUs = Math.round(pointerSeconds * 1000) * 1000;
    const indicatorLeft =
      areaBox.left -
      bodyBox.left +
      TIMELINE_START_LEFT +
      pointerSeconds * zoom -
      timelineScrollLeft.current;
    return { track, startUs, indicatorLeft };
  }
  function handleTimelineDragOver(event: React.DragEvent) {
    if (
      event.dataTransfer.types.includes(GRAPHIC_DRAG_TYPE) ||
      event.dataTransfer.types.includes(MOTION_PRESET_DRAG_TYPE)
    ) {
      if (busy) return;
      const target = resolveGraphicDrop(event);
      setDropIndicator(target ? { left: target.indicatorLeft, track: 'graphic' } : undefined);
      if (!target) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      return;
    }
    if (event.dataTransfer.types.includes(NOTE_DRAG_TYPE)) {
      if (busy) return;
      const target = resolveDropTarget(event, 'video');
      const onMainTrack = target?.track === 'video';
      setDropIndicator(onMainTrack ? { left: target.indicatorLeft, track: 'video' } : undefined);
      if (!onMainTrack) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      return;
    }
    const sharedAudioType = draggedSharedAudioType(event.dataTransfer.types);
    if (sharedAudioType) {
      if (busy) return;
      const defaultTrack: AudioTrack = sharedAudioType === 'sfx' ? 'sfx' : 'music';
      const target = resolveDropTarget(event, 'audio', defaultTrack);
      setDropIndicator(target ? { left: target.indicatorLeft, track: target.track } : undefined);
      if (!target) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
      return;
    }
    const kind = draggedSourceKind(event.dataTransfer.types);
    if (!kind || busy) return;
    const target = resolveDropTarget(event, kind);
    setDropIndicator(target ? { left: target.indicatorLeft, track: target.track } : undefined);
    // 不阻止默认行为时浏览器显示「不可放下」，松手也不会触发 drop。
    if (!target) return;
    event.preventDefault();
    event.dataTransfer.dropEffect = 'copy';
  }
  function handleTimelineDragLeave(event: React.DragEvent) {
    if (!event.currentTarget.contains(event.relatedTarget as Node | null))
      setDropIndicator(undefined);
  }
  // 拖入的素材按默认区间（采用选段或整条）添加；需要截取时在素材监视器里操作。
  function handleTimelineDrop(event: React.DragEvent) {
    setDropIndicator(undefined);
    if (event.dataTransfer.types.includes(MOTION_PRESET_DRAG_TYPE)) {
      if (busy || !doc) return;
      event.preventDefault();
      const presetId = event.dataTransfer.getData(MOTION_PRESET_DRAG_TYPE);
      const target = resolveGraphicDrop(event);
      if (presetId && target) insertMotionPreset(presetId, target);
      return;
    }
    if (event.dataTransfer.types.includes(GRAPHIC_DRAG_TYPE)) {
      if (busy || !doc) return;
      event.preventDefault();
      const asset = graphicLibrary.find(
        (item) => item.id === event.dataTransfer.getData(GRAPHIC_DRAG_TYPE),
      );
      const target = resolveGraphicDrop(event);
      if (asset && target) placeAsset(asset, target.startUs, target.track);
      return;
    }
    if (event.dataTransfer.types.includes(NOTE_DRAG_TYPE)) {
      if (busy || !doc) return;
      event.preventDefault();
      const note = notes.find((item) => item.id === event.dataTransfer.getData(NOTE_DRAG_TYPE));
      const target = resolveDropTarget(event, 'video');
      if (!note || target?.track !== 'video') return;
      const block = noteClip(note);
      const index = videoInsertIndex(doc.clips, target.pointerUs);
      edit({ ...doc, clips: insertVideoClipAt(doc.clips, block, index) });
      selectItem(block.id);
      return;
    }
    const sharedAudioType = draggedSharedAudioType(event.dataTransfer.types);
    if (sharedAudioType) {
      if (busy || !doc) return;
      event.preventDefault();
      const assetId = event.dataTransfer.getData(sharedAudioDragType(sharedAudioType));
      const shared = state?.sharedAudioAssets.find((item) => item.assetId === assetId);
      const defaultTrack: AudioTrack = sharedAudioType === 'sfx' ? 'sfx' : 'music';
      const target = resolveDropTarget(event, 'audio', defaultTrack);
      if (!shared || !target) return;
      void action(() =>
        placeSharedAudio(shared, target.track === 'sfx' ? 'sfx' : 'music', target.pointerUs),
      );
      return;
    }
    const kind = draggedSourceKind(event.dataTransfer.types);
    if (!kind || busy || !doc) return;
    event.preventDefault();
    const dropped = state?.sources.find(
      (item) => item.id === event.dataTransfer.getData(editSourceDragType(kind)),
    );
    const target = resolveDropTarget(event, kind);
    if (!dropped || !target) return;
    // 落在 V1 的占位块上：用这个素材替换占位块。从推荐打开过、设了入出点的用那段，否则用默认区间。
    const placeholder = target.rowTrack === 'video' ? noteAt(target.pointerUs) : undefined;
    if (placeholder && dropped.kind === 'video') {
      const selection = monitorSelection.current;
      const range =
        selection?.sourceId === dropped.id && selection.outUs <= dropped.durationUs
          ? selection
          : { sourceId: dropped.id, inUs: dropped.defaultInUs, outUs: dropped.defaultOutUs };
      edit({ ...doc, clips: replaceClipRange(doc.clips, placeholder.id, range) });
      selectItem(placeholder.id);
      return;
    }
    const result = dropClip(doc, {
      source: dropped,
      rowTrack: target.rowTrack,
      pointerUs: target.pointerUs,
      fps: doc.spec.fps,
      durationUs: Math.round(duration * 1e6),
    });
    edit({ ...doc, clips: result.clips });
    selectItem(result.clipId);
  }
  function addVideoTrack() {
    if (!doc || videoTrackCount >= MAX_VIDEO_TRACKS) return;
    edit({ ...doc, videoTrackCount: videoTrackCount + 1 });
  }
  function removeTopVideoTrack() {
    if (!doc || !canRemoveVideoTrack(doc.clips, videoTrackCount)) return;
    edit({ ...doc, videoTrackCount: videoTrackCount - 1 });
  }
  function addAudioTrack(track: AudioTrack) {
    if (!doc || audioTracks.includes(track)) return;
    edit({ ...doc, audioTracks: [...(doc.audioTracks ?? []), track] });
  }
  function removeAudioTrack(track: AudioTrack) {
    if (!doc || !canRemoveAudioTrack(doc, track)) return;
    edit({ ...doc, audioTracks: (doc.audioTracks ?? []).filter((item) => item !== track) }, track);
  }
  // 「+」菜单：还能加的视频轨，以及没显示的配乐、音效轨。
  function trackMenuActions(): MenuAction[] {
    const actions: MenuAction[] = [];
    if (videoTrackCount < MAX_VIDEO_TRACKS)
      actions.push({ label: uiText('添加视频轨'), onSelect: addVideoTrack });
    for (const track of AUDIO_TRACKS)
      if (!audioTracks.includes(track))
        actions.push({
          label: uiText('添加{0}轨', uiText(trackLabels[track])),
          onSelect: () => addAudioTrack(track),
        });
    if (graphicTrackCount < MAX_GRAPHIC_TRACKS)
      actions.push({ label: uiText('添加图文轨'), onSelect: addGraphicTrack });
    return actions;
  }
  // ActionMenu 依赖 onClose 注册全局监听，保持引用稳定。
  const closeClipMenu = useCallback(() => setClipMenu(undefined), []);
  const closeTrackMenu = useCallback(() => setTrackMenu(undefined), []);
  function openTrackMenu(event: React.MouseEvent<HTMLButtonElement>) {
    const rect = event.currentTarget.getBoundingClientRect();
    setTrackMenu({ left: rect.left, top: rect.bottom + 4 });
  }
  // 把缩放设为让成片总时长正好铺满时间轴可见宽度。
  function fitTimelineWidth() {
    const area = timelineBody.current?.querySelector('.timeline-editor');
    const visibleWidth = (area?.clientWidth ?? 0) - TIMELINE_START_LEFT * 2;
    if (visibleWidth <= 0) return;
    const fitted = Math.round(visibleWidth / Math.max(duration, 1) / 10) * 10;
    changeZoom(clampZoom(fitted));
  }
  // 用户改缩放（拖滑块、适应宽度）时同时记下来；切换视频时读取的是新视频自己的比例。
  function changeZoom(next: number) {
    setZoom(next);
    writeTimelineZoom(w.video.id, next);
  }
  function openClipMenu(event: React.MouseEvent, clipId: string) {
    event.preventDefault();
    if (busy) return;
    selectItem(clipId);
    setMonitorMode('program');
    setClipMenu({ clipId, left: event.clientX, top: event.clientY });
  }
  // 右键菜单换轨：片段保持原来的时间位置。
  function moveSelectedToTrack(target: EditClip['track']) {
    if (!doc || !state || !selected) return;
    const moved = moveClipToTrack(doc, selected.id, target, state.sources);
    if (moved) edit({ ...doc, clips: moved });
  }
  function clipMenuActions(): MenuAction[] {
    const actions: MenuAction[] = [];
    // 菜单项不支持禁用，播放头不在片段内时不显示分割。
    if (splitPointFor(selected) !== undefined)
      actions.push({ label: uiText('在播放头处分割'), onSelect: split });
    if (selected && isVideoTrack(selected.track) && !selected.note) {
      for (const track of VIDEO_TRACKS.slice(0, videoTrackCount))
        if (track !== selected.track)
          actions.push({
            label: uiText('移到 {0}', uiText(trackLabels[track])),
            onSelect: () => moveSelectedToTrack(track),
          });
    }
    // 图文换轨：时间轴组件不能跨行拖动，用菜单换到别的图文轨（决定叠放上下）。
    if (selectedGraphic)
      for (const track of graphicTracks)
        if (track !== (selectedGraphic.track ?? 1))
          actions.push({
            label: uiText('移到图文 {0}', track),
            onSelect: () => moveGraphicToTrack(track),
          });
    if (selected?.track === 'video')
      actions.push({
        label: selected.transitionOut ? uiText('编辑转场') : uiText('添加转场'),
        onSelect: addTransition,
      });
    actions.push({ label: uiText('删除'), onSelect: remove });
    return actions;
  }
  async function importMedia(kind: 'audio' | 'video') {
    const imported = await unwrap(window.studio.editing.import({ videoId: w.video.id, kind }));
    if (imported && mounted.current) {
      await load();
    }
  }
  /** 重命名本地导入的音频素材并原地刷新来源列表，不覆盖当前未保存的时间轴草稿。 */
  async function renameAudioSource(sourceId: string, title: string) {
    const updated = await unwrap(
      window.studio.editing.renameSource({ videoId: w.video.id, sourceId, title }),
    );
    if (!mounted.current) return;
    setState((current) =>
      current
        ? {
            ...current,
            sources: current.sources.map((item) => (item.id === updated.id ? updated : item)),
          }
        : current,
    );
  }
  /** 删除本集导入的音频素材：要求当前草稿与已保存时间轴均未引用，并清理撤销栈中指向该素材的旧快照。 */
  async function removeAudioSource(target: EditSource) {
    if (doc?.clips.some((clip) => clip.sourceId === target.id)) {
      setNotice(uiText('该音频仍在时间轴上使用，请先删除时间轴上的片段。'));
      return;
    }
    if (state?.document.clips.some((clip) => clip.sourceId === target.id)) {
      setNotice(uiText('该音频仍存在于已保存的剪辑中，请先保存剪辑后再删除。'));
      return;
    }
    const confirmed = await confirmAction(
      uiText('确定删除音频素材「{0}」？将从本集剪辑素材栏中移除。', target.title),
      { confirmLabel: uiText('删除') },
    );
    if (!confirmed) return;
    await action(async () => {
      await unwrap(
        window.studio.editing.removeSource({ videoId: w.video.id, sourceId: target.id }),
      );
      if (!mounted.current) return;
      setState((current) =>
        current
          ? {
              ...current,
              sources: current.sources.filter((item) => item.id !== target.id),
            }
          : current,
      );
      setPast((items) =>
        items.filter((snapshot) => !snapshot.clips.some((clip) => clip.sourceId === target.id)),
      );
      setFuture((items) =>
        items.filter((snapshot) => !snapshot.clips.some((clip) => clip.sourceId === target.id)),
      );
      setNotice(uiText('已删除音频素材「{0}」。', target.title));
    });
  }
  /** 将项目共享 BGM/音效链接为本集剪辑来源（不复制文件）并放到指定音轨。 */
  async function placeSharedAudio(
    shared: SharedAudioAsset,
    targetTrack: AudioTrack,
    pointerUs: number,
  ) {
    const existingSource = state?.sources.find(
      (item) =>
        item.kind === 'audio' &&
        item.sharedAssetId === shared.assetId &&
        item.fileId === shared.fileId,
    );
    const audioSource =
      existingSource ??
      (await unwrap(
        window.studio.editing.useSharedAudio({
          videoId: w.video.id,
          assetId: shared.assetId,
          versionId: shared.versionId,
        }),
      ));
    if (!mounted.current) return;
    if (!existingSource) {
      setState((current) => {
        if (!current) return current;
        const rest = current.sources.filter((item) => item.id !== audioSource.id);
        return { ...current, sources: [...rest, audioSource] };
      });
    }
    const currentDoc = documentRef.current;
    if (!currentDoc) return;
    const result = dropClip(currentDoc, {
      source: audioSource,
      rowTrack: targetTrack,
      pointerUs,
      fps: currentDoc.spec.fps,
      durationUs: programDuration(currentDoc.clips),
    });
    edit({ ...currentDoc, clips: result.clips });
    selectItem(result.clipId);
  }
  /** 按档位加快或减慢预览播放倍速（仅影响本次预览，不改变片段速度或导出）。 */
  function stepPlaybackRate(delta: -1 | 1) {
    setPlaybackRate((current) => {
      const currentIndex = PLAYBACK_RATES.indexOf(current as (typeof PLAYBACK_RATES)[number]);
      const baseIndex = currentIndex === -1 ? PLAYBACK_RATES.indexOf(1) : currentIndex;
      const nextIndex = Math.max(0, Math.min(PLAYBACK_RATES.length - 1, baseIndex + delta));
      return PLAYBACK_RATES[nextIndex];
    });
  }
  useEffect(() => {
    const key = (e: KeyboardEvent) => {
      // 弹窗内的空格、删除和撤销属于弹窗交互，不能穿透操作背后的剪辑草稿。
      if (document.querySelector('[data-dialog-layer][data-open]')) return;
      if ((e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable=true]'))
        return;
      if (e.key === 'Escape' && previewExpanded && !e.defaultPrevented) {
        if (!document.querySelector('[role=listbox], [role=menu]')) setPreviewExpanded(false);
        return;
      }
      if (e.key === ' ' && (e.target as HTMLElement)?.closest('.edit-preview-resize')) return;
      if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 'z') {
        e.preventDefault();
        e.shiftKey ? redo() : undo();
      } else if ((e.ctrlKey || e.metaKey) && e.key.toLowerCase() === 's') {
        e.preventDefault();
        void action(save);
      } else if (
        (e.ctrlKey || e.metaKey) &&
        !e.altKey &&
        !e.shiftKey &&
        !showSourceMonitor &&
        (e.key === 'ArrowLeft' || e.key === 'ArrowRight')
      ) {
        e.preventDefault();
        stepPlaybackRate(e.key === 'ArrowRight' ? 1 : -1);
      } else if (e.key === 'Delete') remove();
      else if (e.ctrlKey || e.metaKey || e.altKey || showSourceMonitor) return;
      else if (e.key === ' ') {
        e.preventDefault();
        if (duration) togglePlayback();
      } else if (e.key === 'ArrowLeft' || e.key === 'ArrowRight') {
        e.preventDefault();
        const frameSeconds = 1 / (doc?.spec.fps ?? 24);
        seek(playhead() + (e.key === 'ArrowLeft' ? -frameSeconds : frameSeconds));
      } else if (e.key.toLowerCase() === 's' && splitPointFor(selected) !== undefined) {
        e.preventDefault();
        split();
      }
    };
    // 空格切换播放已在 keydown 处理；焦点在按钮上时阻止 keyup 再触发一次按钮点击。
    const keyUp = (e: KeyboardEvent) => {
      if (document.querySelector('[data-dialog-layer][data-open]')) return;
      if (e.key !== ' ' || showSourceMonitor) return;
      if ((e.target as HTMLElement)?.closest('.edit-preview-resize')) return;
      if ((e.target as HTMLElement)?.closest('input,textarea,select,[contenteditable=true]'))
        return;
      e.preventDefault();
    };
    window.addEventListener('keydown', key);
    window.addEventListener('keyup', keyUp);
    return () => {
      window.removeEventListener('keydown', key);
      window.removeEventListener('keyup', keyUp);
    };
  }, [
    doc,
    past,
    future,
    selectedId,
    dirty,
    busy,
    time,
    playing,
    duration,
    showSourceMonitor,
    previewExpanded,
  ]);
  const rows = useMemo(
    () =>
      trackRows
        .map<TimelineEditor['editorData'][number]>((track) => ({
          id: track,
          actions: clips
            .filter((c) => c.track === track)
            .map((c) => ({
              id: c.id,
              start: c.startUs / 1e6,
              end: clipEndUs(c) / 1e6,
              effectId: track,
              selected: c.id === selectedId,
            })),
        }))
        .concat(
          // 图文轨：最上面一条在最前，和视频轨一样上层在上。
          graphicTracks.map((track) => ({
            id: graphicRowId(track),
            rowHeight: TEXT_ROW_HEIGHT,
            actions: graphics
              .filter((item) => (item.track ?? 1) === track)
              .map((item) => ({
                id: item.id,
                start: item.startUs / 1e6,
                end: item.endUs / 1e6,
                effectId: 'graphic',
                selected: item.id === selectedId,
              })),
          })),
          subtitleRows.map(({ id, cues }) => ({
            id,
            rowHeight: TEXT_ROW_HEIGHT,
            actions: cues.map((item) => ({
              id: item.id,
              start: item.startUs / 1e6,
              end: item.endUs / 1e6,
              effectId: SUBTITLE_ROW,
              selected: item.id === selectedId,
            })),
          })),
        ),
    [clips, subtitleRows, graphics, graphicTracks, selectedId, trackRows],
  );
  // 指针下方是哪条可换入的同类轨道：视频片段只能换到已有的视频轨，音频片段只能在配乐、音效之间换，
  // 图文只能在图文轨之间换；原轨道、不同类的轨道或轨道之外返回 undefined（拖动换轨不会新建轨道）。
  // sourceRow 是被拖动项当前所在的行 id。
  function crossTrackTargetAt(clientY: number, sourceRow: string) {
    const body = timelineBody.current;
    const area = body?.querySelector('.timeline-editor-edit-area');
    if (!body || !area) return undefined;
    const bodyTop = body.getBoundingClientRect().top;
    const rowBoxes = [...area.querySelectorAll('.timeline-editor-edit-row')].map((row) =>
      row.getBoundingClientRect(),
    );
    const rowIndex = rowBoxes.findIndex((box) => clientY >= box.top && clientY < box.bottom);
    const target = timelineRowIds[rowIndex];
    if (!target || target === sourceRow || !sameTrackKind(target, sourceRow)) return undefined;
    const box = rowBoxes[rowIndex];
    return { target, top: box.top - bodyTop, height: box.height };
  }
  function startCrossTrackDrag(itemId: string, sourceRow: string) {
    crossTrackDrag.current = { itemId };
    const follow = (event: PointerEvent) => {
      const found = crossTrackTargetAt(event.clientY, sourceRow);
      if (crossTrackDrag.current) crossTrackDrag.current.target = found?.target;
      setCrossTrackHighlight(found ? { top: found.top, height: found.height } : undefined);
    };
    // 拖动结束时组件先调 onChange 再调 onActionMoveEnd，这里在指针抬起后的下一轮清理，
    // 保证 onChange 还能读到目标轨道；拖动没有产生位移时也能清掉高亮。
    const finish = () => {
      window.removeEventListener('pointermove', follow);
      window.removeEventListener('pointerup', finish);
      setTimeout(() => {
        crossTrackDrag.current = undefined;
        setCrossTrackHighlight(undefined);
      });
    };
    window.addEventListener('pointermove', follow);
    window.addEventListener('pointerup', finish);
  }
  // 时间轴拖动、拉伸后：这里把动作换算成素材区间，轨道是否允许、V1 排序交给 applyTimelineMove。
  function timelineChange(next: TimelineEditor['editorData']) {
    if (!doc || !state || busy) return false;
    const crossTrack = crossTrackDrag.current;
    const placements: TimelinePlacement[] = [];
    // 字幕可以自由拖动和拉伸，时间取到毫秒，不能早于 0、短于最短显示时长。
    const subtitleActions = new Map(
      next
        .filter((row) => isSubtitleRow(row.id))
        .flatMap((row) => row.actions.map((action) => [action.id, action] as const)),
    );
    const nextSubtitles = subtitles.map((item) => {
      const placed = subtitleActions.get(item.id);
      // 其他轨上未拖动的句子保留识别时的微秒精度。
      if (!placed || (placed.start === item.startUs / 1e6 && placed.end === item.endUs / 1e6))
        return item;
      const startUs = Math.max(0, Math.round(placed.start * 1000) * 1000);
      const endUs = Math.round(placed.end * 1000) * 1000;
      return endUs - startUs >= MIN_SUBTITLE_US ? { ...item, startUs, endUs } : item;
    });
    // 图文同样自由拖动和拉伸；各行的出现时刻相对图文开始，拖动时跟着走，
    // 拉伸到比最晚出现的那一行还短时不接受。
    const graphicActions = next
      .filter((row) => graphicRowTrack(row.id))
      .flatMap((row) => row.actions);
    const nextGraphics = graphics.map((item) => {
      const placed = graphicActions.find((a) => a.id === item.id);
      if (!placed) return item;
      const startUs = Math.max(0, Math.round(placed.start * 1000) * 1000);
      const endUs = Math.round(placed.end * 1000) * 1000;
      const latestLineUs = Math.max(0, ...item.lines.map((line) => line.atUs));
      if (endUs - startUs < MIN_GRAPHIC_US || endUs - startUs <= latestLineUs) return item;
      // 整块拖动（时长不变）松手在另一条图文轨上时换到那条轨。
      const movedWhole = endUs - startUs === item.endUs - item.startUs;
      const targetTrack =
        movedWhole && crossTrack?.itemId === item.id && crossTrack.target
          ? graphicRowTrack(crossTrack.target)
          : 0;
      return targetTrack
        ? { ...item, startUs, endUs, track: targetTrack }
        : { ...item, startUs, endUs };
    });
    for (const row of next) {
      if (isSubtitleRow(row.id) || graphicRowTrack(row.id)) continue;
      for (const a of row.actions) {
        const c = clips.find((c) => c.id === a.id),
          s = state.sources.find((s) => s.id === c?.sourceId);
        if (c?.note) {
          placements.push({
            id: c.id,
            track: 'video',
            startUs: Math.max(0, Math.round(a.start * 1e6)),
            inUs: c.inUs,
            outUs: c.outUs,
          });
          continue;
        }
        if (!c || !s) return false;
        const oldStart = c.startUs / 1e6,
          oldEnd = clipEndUs(c) / 1e6,
          moved = Math.abs(a.end - a.start - (oldEnd - oldStart)) < 0.00001,
          step = s.kind === 'video' ? 1e6 / doc.spec.fps : 1000,
          round = (us: number) => Math.round(Math.round(us / step) * step);
        // 拖动边缘改的是时间轴长度，按速度换算成素材入点、出点的变化。
        const speed = clipSpeed(c);
        const inUs = moved ? c.inUs : round(c.inUs + (a.start - oldStart) * 1e6 * speed),
          outUs = moved ? c.outUs : round(c.outUs + (a.end - oldEnd) * 1e6 * speed);
        if (inUs < 0 || outUs > s.durationUs + 1 || outUs - inUs < step - 1) return false;
        const crossTarget =
          moved && crossTrack?.itemId === c.id
            ? (crossTrack.target as EditClip['track'] | undefined)
            : undefined;
        placements.push({
          id: c.id,
          track: crossTarget ?? (row.id as EditClip['track']),
          startUs: Math.max(0, round(a.start * 1e6)),
          inUs,
          outUs: Math.min(outUs, s.durationUs),
        });
      }
    }
    const moved = applyTimelineMove(doc.clips, placements, state.sources);
    edit({ ...doc, clips: moved ?? doc.clips, subtitles: nextSubtitles, graphics: nextGraphics });
    return false;
  }
  // 刻度尺：标签间隔随缩放变化；每个间隔仍按帧细分，拖动片段时继续吸附到帧。
  // 帧刻度太密（相邻不到 4px）时只显示标签刻度，避免刻度线糊成一片。
  const rulerStep = rulerStepSeconds(zoom);
  const denseFrameTicks = zoom / (doc?.spec.fps ?? 24) < 4;
  if (!doc || !state)
    return (
      <div className="workbench">
        <h1>{uiText('成片剪辑')}</h1>
        {error ? (
          <p role="alert">{error}</p>
        ) : (
          <p>
            <LoaderCircle className="spin" size={18} /> {uiText('正在载入剪辑工程…')}
          </p>
        )}
      </div>
    );
  const hiddenTracks = doc.hiddenTracks ?? [];
  const isTrackHidden = (rowId: string) => hiddenTracks.includes(rowId);
  const visiblePreviewClips = clips.filter(
    (clip) => !isOverlayTrack(clip.track) || !isTrackHidden(clip.track),
  );
  const visiblePreviewGraphics = graphics.filter(
    (item) => !isTrackHidden(`${GRAPHIC_ROW_PREFIX}${item.track ?? 1}`),
  );
  const renderTrackVisibilityButton = (rowId: string, label: string) => {
    const hidden = isTrackHidden(rowId);
    return (
      <button
        type="button"
        className="edit-track-visibility"
        data-hidden={hidden}
        aria-label={hidden ? uiText('显示{0}轨', label) : uiText('隐藏{0}轨', label)}
        aria-pressed={!hidden}
        title={hidden ? uiText('当前已隐藏，点击恢复显示') : uiText('点击在当前版式隐藏此轨道')}
        disabled={busy}
        onClick={() => toggleTrackVisibility(rowId)}
      >
        {hidden ? <EyeOff size={12} /> : <Eye size={12} />}
      </button>
    );
  };
  const variants = doc.variants ?? [];
  const currentRatio = variantRatioLabel(doc.spec.aspectRatio, doc.canvas);
  const suggestedVariantRatio: VariantRatio = currentRatio === '9:16' ? '16:9' : '9:16';
  const unusedVariantRatios = VARIANT_RATIOS.filter(
    (ratio) => !variants.some((variant) => variant.name === ratio),
  );
  return (
    <div className="workbench editing-workbench" data-preview-expanded={previewExpanded}>
      <div className="workbench-heading">
        <div className="edit-heading-title">
          <h1>{uiText('成片剪辑')}</h1>
          <p>
            {w.video.title} · {dirty ? uiText('有未保存修改') : uiText('已保存')} ·{' '}
            {labelTime(duration)}
          </p>
        </div>
        <div className="top-actions">
          {variants.length ? (
            <div className="edit-variant-bar" role="group" aria-label={uiText('成片版式')}>
              {variants.map((variant) => {
                const isActive = variant.id === doc.activeVariantId;
                return (
                  <div key={variant.id} className="edit-variant-tab" data-active={isActive}>
                    <button
                      type="button"
                      className="edit-variant-label"
                      aria-pressed={isActive}
                      disabled={busy}
                      onClick={() => switchEditingVariant(variant.id)}
                    >
                      {variant.name}
                    </button>
                    {variants.length > 1 && (
                      <button
                        type="button"
                        className="edit-variant-remove"
                        aria-label={uiText('删除版式 {0}', variant.name)}
                        title={uiText('删除版式 {0}', variant.name)}
                        disabled={busy}
                        onClick={() => void removeEditingVariant(variant.id)}
                      >
                        <X size={11} />
                      </button>
                    )}
                  </div>
                );
              })}
              {unusedVariantRatios.length > 0 && (
                <DropdownMenu>
                  <DropdownMenuTrigger
                    disabled={busy}
                    render={
                      <button
                        type="button"
                        className="edit-variant-add"
                        aria-label={uiText('添加版式')}
                        title={uiText('添加其他画幅版式')}
                      />
                    }
                  >
                    <Plus size={14} />
                  </DropdownMenuTrigger>
                  <DropdownMenuContent
                    align="end"
                    className="min-w-28"
                    aria-label={uiText('添加版式')}
                  >
                    <DropdownMenuGroup>
                      {unusedVariantRatios.map((ratio) => (
                        <DropdownMenuItem key={ratio} onSelect={() => addEditingVariant(ratio)}>
                          {ratio}
                        </DropdownMenuItem>
                      ))}
                    </DropdownMenuGroup>
                  </DropdownMenuContent>
                </DropdownMenu>
              )}
            </div>
          ) : (
            <Button
              small
              disabled={busy}
              title={uiText('共享当前时间轴，新增另一种画幅版式')}
              onClick={() => addEditingVariant(suggestedVariantRatio)}
            >
              <Plus size={15} />
              {uiText('{0} 版式', suggestedVariantRatio)}
            </Button>
          )}
          <Button
            small
            disabled={busy}
            primary={showCanvasSettings}
            aria-expanded={showCanvasSettings}
            aria-controls="edit-properties"
            onClick={toggleCanvasSettings}
          >
            <Proportions size={16} />
            {uiText('画布设置')}
          </Button>
          <Button
            small
            title={uiText('撤销 Ctrl+Z')}
            aria-label={uiText('撤销剪辑')}
            disabled={!past.length || busy}
            onClick={undo}
          >
            <Undo2 size={17} />
          </Button>
          <Button
            small
            title={uiText('重做 Ctrl+Shift+Z')}
            aria-label={uiText('重做剪辑')}
            disabled={!future.length || busy}
            onClick={redo}
          >
            <Redo2 size={17} />
          </Button>
          <Button small disabled={busy || !dirty} onClick={() => action(save)}>
            <Save size={16} />
            {uiText('保存剪辑')}
          </Button>
          <div className="split-button-group" role="group" aria-label={uiText('导出成片')}>
            {activeExport ? (
              // 导出进行中：按钮显示进度，点它重新打开进度弹窗（可取消）。两个按钮用不同的 key，
              // 免得复用「导出成片」点击后等待中的状态，导致这个按钮一直不可点。
              <Button
                key="export-running"
                primary
                small
                className="edit-export-running"
                onClick={() => setExportDialogOpen(true)}
              >
                <LoaderCircle className="spin" size={16} />
                {uiText('导出中 {0}%', exportPercent)}
              </Button>
            ) : (
              <Button
                key="export-start"
                primary
                small
                loading={busy}
                disabled={!duration || !!active}
                onClick={() => action(() => render('export'))}
              >
                <Download size={16} />
                {uiText('导出成片')}
              </Button>
            )}
            <SplitButtonMenu
              label={uiText('更多导出')}
              title={uiText('导出无字幕版或字幕文件')}
              disabled={busy || !!active || !duration}
            >
              {variants.length > 1 && (
                <DropdownMenuItem onSelect={() => void action(() => exportAllVariants(true))}>
                  <Download />
                  {uiText('导出全部版式')}
                </DropdownMenuItem>
              )}
              <DropdownMenuItem onSelect={() => void action(() => render('export', false))}>
                <Film />
                {uiText('导出无字幕版')}
              </DropdownMenuItem>
              <DropdownMenuItem onSelect={() => void action(exportSubtitles)}>
                <Captions />
                {uiText('导出字幕（SRT）')}
              </DropdownMenuItem>
            </SplitButtonMenu>
          </div>
        </div>
      </div>
      {error && (
        <div className="inline-error" role="alert">
          {error}
          <Button
            small
            disabled={busy}
            onClick={() =>
              action(async () => {
                if (dirty && !(await confirmAction(uiText('放弃本地剪辑修改并重新载入？')))) return;
                const next = await load();
                setDoc(next.document);
                setPast([]);
                setFuture([]);
                setError('');
              })
            }
          >
            {uiText('重新载入工程')}
          </Button>
          <button className="text-button" onClick={() => setError('')}>
            {uiText('关闭')}
          </button>
        </div>
      )}
      <div className={`edit-upper ${collapsed || previewExpanded ? 'edit-upper-collapsed' : ''}`}>
        {!collapsed && (
          <EditingSourceLibrary
            sources={state.sources}
            sharedAudioAssets={state.sharedAudioAssets}
            segments={w.segments}
            clips={doc.clips}
            busy={busy}
            previewSourceId={showSourceMonitor ? previewSourceId : ''}
            onPreview={previewInMonitor}
            onLocate={locateSource}
            onAppendAdopted={appendAdoptedVideos}
            appendAdoptedCount={
              missingMainTrackClips(doc.clips, state.initialClips, state.sources).length
            }
            onInsert={(source) =>
              insertVideoRange({
                sourceId: source.id,
                inUs: source.defaultInUs,
                outUs: source.defaultOutUs,
              })
            }
            onInsertSharedAudio={(shared) =>
              void action(() =>
                placeSharedAudio(
                  shared,
                  shared.type === 'sfx' ? 'sfx' : 'music',
                  Math.round(playhead() * 1e6),
                ),
              )
            }
            onImport={(kind) => action(() => importMedia(kind))}
            onCollapse={() => setCollapsed(true)}
            onThumbnail={(sourceId, fileId) =>
              setThumbs((current) => ({ ...current, [sourceId]: fileId }))
            }
            onLibraryChange={changeLibrary}
            onRemoveAudioSource={(target) => void removeAudioSource(target)}
            tab={libraryTab}
            onTabChange={setLibraryTab}
            noteCount={notes.length}
            notesPanel={
              <EditNotesPanel
                notes={notes}
                segments={w.segments}
                sources={state.sources}
                busy={busy}
                analyzing={analyzingNotes}
                onAnalyze={analyzeNotes}
                onPlace={placeNotes}
                onOpenSuggestion={(_note, suggestion, source) =>
                  previewInMonitor(source, { inUs: suggestion.inUs, outUs: suggestion.outUs })
                }
              />
            }
            graphicCount={graphicLibrary.length}
            graphicsPanel={
              <GraphicLibrary
                assets={graphicLibrary}
                sharedAssets={state?.sharedGraphicAssets ?? []}
                sharedImages={sharedImages}
                onShare={(asset) => void shareGraphicAsset(asset)}
                onCopyShared={copySharedGraphicAssets}
                onRemoveShared={(shared) => void removeSharedGraphicAsset(shared)}
                selectedId={selectedId}
                busy={busy}
                onExtract={() => void extractScriptAssets()}
                onCreate={createAsset}
                onCreateCanvas={() => {
                  stopPlayback(playhead());
                  setCanvasEditor({ kind: 'new' });
                }}
                onInsertMotionPreset={(presetId) => insertMotionPreset(presetId)}
                onImportImage={() => void importImageAsset()}
                onEditCanvas={(asset) => openGraphicCanvas('asset', asset)}
                onSelect={(asset) => selectItem(asset.id)}
                onInsert={(asset) => placeAsset(asset, Math.round(playhead() * 1e6), 1)}
                onRemove={(asset) =>
                  doc &&
                  edit({
                    ...doc,
                    graphicLibrary: graphicLibrary.filter((item) => item.id !== asset.id),
                  })
                }
              />
            }
          />
        )}
        <NoticeToast message={notice} />
        {canvasEditor && (
          <GraphicCanvasEditor
            sessionId={graphicSessionId}
            workspace={w}
            initial={canvasEditor.kind === 'new' ? undefined : canvasEditor.canvas}
            onApply={applyGraphicCanvas}
            onClose={() => setCanvasEditor(undefined)}
          />
        )}
        {subtitleDialogOpen && (
          <GenerateSubtitlesDialog
            existingLanguage={doc.translationTrack?.language}
            hasSubtitles={!!subtitles.length}
            onClose={() => setSubtitleDialogOpen(false)}
            onGenerate={generateSubtitles}
          />
        )}
        {exportDialogOpen && activeExport && (
          <ExportProgressDialog
            progress={exportProgress ?? activeExport.progress}
            cancelling={exportCancelling}
            onCancel={() => void cancelExport()}
            onHide={() => setExportDialogOpen(false)}
          />
        )}
        <section
          className="edit-preview"
          aria-label={uiText('剪辑预览')}
          data-gutter-controls={
            !showSourceMonitor && frame.height > frame.width && (!collapsed || previewExpanded)
          }
        >
          <div className="edit-preview-head">
            <div className="edit-preview-controls">
              {collapsed && !previewExpanded && (
                <Button small onClick={() => setCollapsed(false)}>
                  {uiText('素材栏')}
                </Button>
              )}
              <div className="edit-monitor-modes" role="group" aria-label={uiText('监视器')}>
                <button
                  aria-pressed={showSourceMonitor}
                  disabled={!previewSource}
                  title={
                    previewSource
                      ? uiText(sourceLabel(previewSource))
                      : uiText('在素材栏单击一个视频版本')
                  }
                  onClick={() => setMonitorMode('source')}
                >
                  {uiText('素材')}
                </button>
                <button aria-pressed={!showSourceMonitor} onClick={() => setMonitorMode('program')}>
                  {uiText('成片')}
                </button>
              </div>
            </div>
            <div className="edit-preview-controls">
              <span className="edit-monitor-status">
                {showSourceMonitor && previewSource
                  ? uiText(sourceLabel(previewSource))
                  : `${frame.aspectRatio} · ${frame.fps} fps`}
              </span>
              <Button
                small
                className="edit-preview-resize"
                aria-pressed={previewExpanded}
                title={previewExpanded ? uiText('还原预览（Esc）') : uiText('放大预览')}
                aria-label={previewExpanded ? uiText('还原预览（Esc）') : uiText('放大预览')}
                onClick={() => setPreviewExpanded((expanded) => !expanded)}
              >
                {previewExpanded ? <Minimize2 size={15} /> : <Maximize2 size={15} />}
              </Button>
            </div>
          </div>
          {showSourceMonitor && previewSource ? (
            <SourceMonitor
              key={`${previewSource.id}:${monitorRange?.inUs ?? ''}:${monitorRange?.outUs ?? ''}`}
              source={previewSource}
              initialRange={monitorRange?.sourceId === previewSource.id ? monitorRange : undefined}
              onRangeChange={(range) => {
                monitorSelection.current = range;
              }}
              fps={doc.spec.fps}
              busy={busy}
              canReplace={!!selected && isVideoTrack(selected.track)}
              onInsert={insertVideoRange}
              onReplace={replaceSelectedRange}
            />
          ) : (
            <>
              {duration > 0 ? (
                <ProgramMonitor
                  transitionSoundUrls={transitionSoundUrls}
                  maskUrls={maskUrls}
                  maskEditing={selected && isVideoTrack(selected.track) ? selected.mask : undefined}
                  onMaskMove={(centerX, centerY) =>
                    selected?.mask && patchClip({ mask: { ...selected.mask, centerX, centerY } })
                  }
                  clips={visiblePreviewClips}
                  sources={state.sources}
                  spec={doc.spec}
                  canvas={doc.canvas}
                  hiddenTracks={doc.hiddenTracks}
                  onCanvasMove={showCanvasSettings && !busy ? changeCanvas : undefined}
                  fps={doc.spec.fps}
                  timeUs={Math.round(time * 1e6)}
                  playing={playing}
                  playbackRate={playbackRate}
                  subtitle={isTrackHidden(SUBTITLE_ROW) ? undefined : currentSubtitle}
                  movableSubtitleId={canDragSubtitle ? selectedSubtitle.id : undefined}
                  onSubtitleMove={moveSelectedSubtitle}
                  translation={isTrackHidden(TRANSLATION_ROW) ? undefined : currentTranslation}
                  subtitleStyle={doc.subtitleStyle}
                  translationTrack={doc.translationTrack}
                  graphics={visiblePreviewGraphics}
                  graphicEditing={selectedGraphic}
                  onGraphicMove={(center) =>
                    selectedGraphic && patchGraphic({ ...selectedGraphic, center })
                  }
                  onTime={handlePlaybackTime}
                  onEnded={() => stopPlayback(duration)}
                  onError={setNotice}
                />
              ) : (
                <div className="edit-monitor">
                  <div className="edit-preview-placeholder">
                    <span>
                      <Play size={32} />
                      <strong>{uiText('添加视频，开始剪辑')}</strong>
                    </span>
                  </div>
                </div>
              )}
            </>
          )}
        </section>
        <aside
          key={showCanvasSettings ? 'canvas' : 'selection'}
          id="edit-properties"
          className="edit-properties"
          data-canvas-open={showCanvasSettings}
        >
          <div className="edit-panel-title">
            <strong>{propertiesTitle}</strong>
            {propertiesTrack && <span className="edit-property-track">{propertiesTrack}</span>}
          </div>
          {transitionClip ? (
            <TransitionProperties
              key={transitionClip.id}
              transition={transitionClip.transitionOut}
              last={mainClips.at(-1)?.id === transitionClip.id}
              busy={busy}
              soundUrls={transitionSoundUrls}
              onChange={(next) => changeTransition(transitionClip.id, next)}
              onApplyMotionPreset={(presetId) =>
                applyMotionTransitionPreset(transitionClip, presetId)
              }
              onChangeMotion={(nextMotion) => updateMotionTransition(transitionClip, nextMotion)}
            />
          ) : selectedAsset ? (
            <GraphicProperties
              key={selectedAsset.id}
              graphic={selectedAsset}
              busy={busy}
              onChange={patchAsset}
              onEditCanvas={() => openGraphicCanvas('asset', selectedAsset)}
              onRemove={remove}
              frame={frame}
              removeLabel={uiText('删除素材')}
            />
          ) : selectedGraphic ? (
            <GraphicProperties
              key={selectedGraphic.id}
              graphic={selectedGraphic}
              busy={busy}
              onChange={patchGraphic}
              onEditCanvas={() => openGraphicCanvas('clip', selectedGraphic)}
              onShare={() => {
                const { startUs: _start, endUs: _end, track: _track, ...content } = selectedGraphic;
                void shareGraphicAsset({
                  ...content,
                  id: crypto.randomUUID(),
                  origin: 'manual',
                });
              }}
              onRemove={remove}
              frame={frame}
              removeLabel={uiText('删除图文')}
              playheadUs={Math.round(time * 1e6)}
            />
          ) : selectedSubtitle ? (
            <SubtitleProperties
              key={selectedSubtitle.id}
              subtitle={selectedSubtitle}
              focusText={subtitleFocusId === selectedSubtitle.id}
              onTextFocused={() => setSubtitleFocusId('')}
              busy={busy}
              playheadUs={Math.round(time * 1e6)}
              trackStyle={trackSubtitleStyle}
              translationTrack={doc.translationTrack}
              onChange={patchSubtitle}
              scope={subtitleScope}
              onScopeChange={(scope) =>
                setSubtitleScopeSelection({ id: selectedSubtitle.id, scope })
              }
              onStyleChange={setSelectedSubtitleStyle}
              onRemove={remove}
            />
          ) : selected && source ? (
            <ClipProperties
              key={selected.id}
              clip={selected}
              source={source}
              busy={busy}
              isFirstMain={mainClips[0]?.id === selected.id}
              isLastMain={mainClips.at(-1)?.id === selected.id}
              onPatch={patchClip}
              onMove={move}
              onRenameSource={(title) => void action(() => renameAudioSource(source.id, title))}
            />
          ) : showCanvasSettings ? (
            <CanvasProperties
              spec={doc.spec}
              canvas={doc.canvas}
              busy={busy}
              onChange={changeCanvas}
            />
          ) : (
            <p className="muted">
              {uiText('选择时间轴上的片段、图文或字幕，调整时间、文字和音量。')}
            </p>
          )}
        </aside>
      </div>
      <section className="edit-timeline-panel" aria-label={uiText('剪辑时间轴')}>
        <div className="edit-timeline-toolbar">
          <div className="edit-timeline-toolbar-start">
            <Button
              small
              aria-label={uiText('添加轨道')}
              title={uiText(TIMELINE_HINT)}
              disabled={busy || !trackMenuActions().length}
              onClick={openTrackMenu}
            >
              <Plus size={16} />
            </Button>
            <div className="split-button-group" role="group" aria-label={uiText('字幕')}>
              <Button
                small
                primary
                title={
                  subtitles.length
                    ? uiText('按原声语言重新生成字幕（可撤销）')
                    : uiText('按视频原声语言生成字幕')
                }
                loading={!!subtitleProgress}
                disabled={subtitleGenerationDisabled}
                onClick={() => generateSubtitles()}
              >
                <Captions size={15} />
                {subtitleProgress?.phase === 'model'
                  ? uiText('准备多语言模型…')
                  : subtitleProgress
                    ? uiText(
                        subtitleProgress.phase === 'translation'
                          ? '翻译字幕 {0}/{1}'
                          : '识别字幕 {0}/{1}',
                        Math.min(subtitleProgress.done + 1, subtitleProgress.total),
                        subtitleProgress.total,
                      )
                    : uiText('自动生成字幕')}
              </Button>
              <SplitButtonMenu
                label={uiText('更多字幕选项')}
                disabled={subtitleGenerationDisabled && manualSubtitleDisabled}
              >
                <DropdownMenuItem
                  disabled={subtitleGenerationDisabled}
                  onSelect={() => setSubtitleDialogOpen(true)}
                >
                  <Languages />
                  {uiText('双语字幕')}
                </DropdownMenuItem>
                <DropdownMenuItem
                  disabled={manualSubtitleDisabled}
                  title={uiText('在播放头位置补录一条字幕')}
                  onSelect={() => addSubtitle()}
                >
                  <Plus />
                  {doc.translationTrack ? uiText('手动添加原文') : uiText('手动添加字幕')}
                </DropdownMenuItem>
                {doc.translationTrack && (
                  <DropdownMenuItem
                    disabled={manualSubtitleDisabled}
                    onSelect={() => addSubtitle('translation')}
                  >
                    <Plus />
                    {uiText('手动添加译文')}
                  </DropdownMenuItem>
                )}
              </SplitButtonMenu>
            </div>
            {hasMarkedBRoll && (
              <Button
                small
                title={uiText(
                  '在原句说完处切开主线片段，插入讲解等带标注的 B-roll（可撤销）；有字幕时插入点更准',
                )}
                disabled={busy || !clips.some((c) => c.track === 'video')}
                onClick={placeBRoll}
              >
                <ListPlus size={15} />
                {uiText('按标注插入')}
              </Button>
            )}
          </div>
          <div className="edit-timeline-transport">
            <Button
              small
              aria-label={uiText('上一帧')}
              disabled={!duration}
              onClick={() => seek(time - 1 / doc.spec.fps)}
            >
              <SkipBack size={15} />
            </Button>
            <Button
              small
              aria-label={playing ? uiText('暂停预览') : uiText('播放剪辑预览')}
              disabled={!duration}
              onClick={togglePlayback}
            >
              {playing ? <Pause size={16} /> : <Play size={16} />}
            </Button>
            <Button
              small
              aria-label={uiText('下一帧')}
              disabled={!duration}
              onClick={() => seek(time + 1 / doc.spec.fps)}
            >
              <SkipForward size={15} />
            </Button>
            <span className="edit-time">
              {labelTime(time)} <span>/ {labelTime(duration)}</span>
            </span>
            <NativeSelect
              aria-label={uiText('预览播放倍速')}
              title={uiText('预览播放倍速，不影响导出')}
              className="edit-playback-rate"
              size="sm"
              value={playbackRate}
              onChange={(event) => setPlaybackRate(Number(event.target.value))}
            >
              {PLAYBACK_RATES.map((rate) => (
                <option key={rate} value={rate}>
                  {rate}×
                </option>
              ))}
            </NativeSelect>
          </div>
          <div className="edit-timeline-toolbar-end">
            <input
              aria-label={uiText('时间轴缩放')}
              type="range"
              min={MIN_ZOOM}
              max={MAX_ZOOM}
              step={ZOOM_STEP}
              value={zoom}
              onChange={(e) => changeZoom(Number(e.target.value))}
            />
            <Button
              small
              aria-label={uiText('适应宽度')}
              title={uiText('适应宽度')}
              onClick={fitTimelineWidth}
            >
              <Maximize2 size={15} />
            </Button>
          </div>
        </div>
        <div
          ref={timelineBody}
          className={`edit-timeline-body ${denseFrameTicks ? 'dense-frame-ticks' : ''}`}
          onDragOver={handleTimelineDragOver}
          onDragLeave={handleTimelineDragLeave}
          onDrop={handleTimelineDrop}
        >
          {dropIndicator && (
            <div
              className={`edit-drop-indicator ${dropIndicator.track}`}
              style={{ left: dropIndicator.left }}
              aria-hidden="true"
            />
          )}
          {crossTrackHighlight && (
            <div
              className="edit-track-drop-target"
              style={crossTrackHighlight}
              aria-hidden="true"
            />
          )}
          <div className="edit-track-labels">
            <div>{labelTime(time)}</div>
            {trackRows.map((track, index) => (
              <div
                key={track}
                data-track={track}
                data-hidden={isVideoTrack(track) ? isTrackHidden(track) : undefined}
              >
                {isVideoTrack(track) &&
                  renderTrackVisibilityButton(track, uiText(trackLabels[track]))}
                <span
                  className={`edit-track-chip ${isVideoTrack(track) ? 'video' : 'audio'}`}
                  title={uiText(trackLabels[track])}
                  aria-label={uiText(trackLabels[track])}
                >
                  {isVideoTrack(track) ? (
                    <>
                      <Film size={12} aria-hidden="true" />
                      <span>{videoTrackNumber(track)}</span>
                    </>
                  ) : track === 'music' ? (
                    <Music size={12} aria-hidden="true" />
                  ) : (
                    <Volume2 size={12} aria-hidden="true" />
                  )}
                </span>
                {index === 0 && isOverlayTrack(track) && (
                  <button
                    className="edit-track-remove"
                    disabled={busy || !canRemoveVideoTrack(doc.clips, videoTrackCount)}
                    onClick={removeTopVideoTrack}
                    aria-label={uiText('删除视频轨 {0}', uiText(trackLabels[track]))}
                    title={uiText('删除这条空视频轨')}
                  >
                    <Trash2 size={13} />
                  </button>
                )}
                {(track === 'music' || track === 'sfx') && (
                  <button
                    className="edit-track-remove"
                    disabled={busy || !canRemoveAudioTrack(doc, track)}
                    onClick={() => removeAudioTrack(track)}
                    aria-label={uiText('删除{0}轨', uiText(trackLabels[track]))}
                    title={
                      canRemoveAudioTrack(doc, track)
                        ? uiText('删除这条空的{0}轨', uiText(trackLabels[track]))
                        : uiText('轨道上还有片段，删掉或移走后才能删除')
                    }
                  >
                    <Trash2 size={13} />
                  </button>
                )}
              </div>
            ))}
            {graphicTracks.map((track, index) => {
              const rowId = `${GRAPHIC_ROW_PREFIX}${track}`;
              const label = graphicTrackCount > 1 ? uiText('图文 {0}', track) : uiText('图文');
              return (
                <div
                  key={track}
                  className="edit-track-label-text"
                  data-graphic-track={track}
                  data-hidden={isTrackHidden(rowId)}
                >
                  {renderTrackVisibilityButton(rowId, label)}
                  <span className="edit-track-chip graphic" title={label} aria-label={label}>
                    <Type size={12} aria-hidden="true" />
                    {graphicTrackCount > 1 && <span>{track}</span>}
                  </span>
                  {index === 0 && track > 1 && (
                    <button
                      className="edit-track-remove"
                      disabled={busy || !canRemoveGraphicTrack}
                      onClick={removeTopGraphicTrack}
                      aria-label={uiText('删除图文轨 {0}', track)}
                      title={uiText('删除这条空图文轨')}
                    >
                      <Trash2 size={13} />
                    </button>
                  )}
                </div>
              );
            })}
            {subtitleRows.map((row) => (
              <div
                key={row.id}
                className="edit-track-label-text"
                data-subtitle-track={row.id}
                data-hidden={isTrackHidden(row.id)}
              >
                {renderTrackVisibilityButton(row.id, uiText(row.label))}
                <span
                  className="edit-track-chip subtitle"
                  title={uiText(row.label)}
                  aria-label={uiText(row.label)}
                >
                  {row.id === SUBTITLE_ROW ? (
                    <Captions size={12} aria-hidden="true" />
                  ) : (
                    <Languages size={12} aria-hidden="true" />
                  )}
                </span>
              </div>
            ))}
          </div>
          <Timeline
            ref={timeline}
            editorData={rows}
            effects={{
              video: { id: 'video', name: uiText('视频') },
              video2: { id: 'video2', name: uiText('V2 视频') },
              video3: { id: 'video3', name: uiText('V3 视频') },
              music: { id: 'music', name: uiText('配乐') },
              sfx: { id: 'sfx', name: uiText('音效') },
              graphic: { id: 'graphic', name: uiText('图文') },
              [SUBTITLE_ROW]: { id: SUBTITLE_ROW, name: uiText('字幕') },
            }}
            // 刻度区 42px、视频音频轨各 64px、图文轨和字幕轨各一行文字高，另留滚动条空间。
            style={{
              width: '100%',
              height:
                68 +
                trackRows.length * MEDIA_ROW_HEIGHT +
                (graphicTracks.length + subtitleRows.length) * TEXT_ROW_HEIGHT,
            }}
            rowHeight={MEDIA_ROW_HEIGHT}
            scale={rulerStep}
            scaleWidth={zoom * rulerStep}
            minScaleCount={Math.ceil((duration + 5) / rulerStep)}
            maxScaleCount={Math.ceil(Math.max(60, duration + 60) / rulerStep)}
            scaleSplitCount={doc.spec.fps * rulerStep}
            startLeft={TIMELINE_START_LEFT}
            gridSnap
            dragLine
            autoScroll
            autoReRender={false}
            disableDrag={busy}
            onActionResizing={({ action, row, start, end }) => {
              if (isSubtitleRow(row.id))
                return start >= 0 && (end - start) * 1e6 >= MIN_SUBTITLE_US;
              if (graphicRowTrack(row.id)) {
                const graphic = graphics.find((item) => item.id === action.id);
                const latestLineUs = Math.max(0, ...(graphic?.lines ?? []).map((l) => l.atUs));
                const lengthUs = (end - start) * 1e6;
                return start >= 0 && lengthUs >= MIN_GRAPHIC_US && lengthUs > latestLineUs;
              }
              const c = clips.find((c) => c.id === action.id),
                s = state.sources.find((s) => s.id === c?.sourceId);
              if (!c || !s) return false;
              const speed = clipSpeed(c);
              const input = c.inUs + (start - c.startUs / 1e6) * 1e6 * speed,
                output = c.outUs + (end - clipEndUs(c) / 1e6) * 1e6 * speed;
              return (
                input >= 0 &&
                output <= s.durationUs + 1 &&
                output - input >= (s.kind === 'video' ? 1e6 / doc.spec.fps : 1000) - 1
              );
            }}
            onActionMoveStart={({ action, row }) => {
              // 字幕块始终留在自己的语言轨上；占位块只在 V1 上。
              if (isSubtitleRow(row.id)) return;
              const dragged = clips.find((clip) => clip.id === action.id);
              if (dragged && isNoteClip(dragged)) return;
              startCrossTrackDrag(action.id, row.id);
            }}
            onChange={timelineChange}
            onClickActionOnly={(_e, p) => {
              selectItem(p.action.id);
              seekOnTimeline(p.time);
            }}
            onDoubleClickAction={(_event, { action, row }) => {
              if (!graphicRowTrack(row.id)) return;
              const graphic = graphics.find((item) => item.id === action.id);
              if (graphic) openGraphicCanvas('clip', graphic);
            }}
            // 点在轨道空白处才定位；点在片段上（含拖动结束）由 onClickActionOnly 处理，
            // 避免拖完片段播放头跳到松手位置。
            onClickRow={(event, p) => {
              if ((event.target as HTMLElement).closest('.timeline-editor-action')) return;
              seekOnTimeline(p.time);
            }}
            onClickTimeArea={(t) => {
              seekOnTimeline(t);
              return true;
            }}
            onCursorDrag={seekOnTimeline}
            onScroll={({ scrollLeft }) => {
              timelineScrollLeft.current = scrollLeft;
            }}
            getScaleRender={(t) => <span>{uiText(rulerLabel(t))}</span>}
            getActionRender={(action, row) => {
              if (graphicRowTrack(row.id)) {
                const graphic = graphics.find((item) => item.id === action.id);
                const text =
                  graphic?.template === 'image'
                    ? (graphic.image?.name ?? uiText('图片'))
                    : (graphic?.lines.map((line) => line.text).join(' / ') ?? '');
                return (
                  <div
                    className={`edit-timeline-clip graphic ${selectedId === action.id ? 'selected' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-label={uiText('选择图文：{0}', text)}
                    aria-pressed={selectedId === action.id}
                    title={graphic?.canvas ? uiText('{0}（双击编辑子画布）', text) : text}
                    onContextMenu={(event) => openClipMenu(event, action.id)}
                  >
                    <span className="edit-clip-name">
                      <strong>{graphic ? uiText(graphicLabel(graphic)) : ''}</strong> {text}
                    </span>
                  </div>
                );
              }
              if (isSubtitleRow(row.id)) {
                const subtitle = subtitles.find((item) => item.id === action.id);
                return (
                  <div
                    className={`edit-timeline-clip subtitle ${selectedId === action.id ? 'selected' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-label={uiText('选择字幕：{0}', subtitle?.text ?? '')}
                    aria-pressed={selectedId === action.id}
                    title={subtitle?.text}
                    onContextMenu={(event) => openClipMenu(event, action.id)}
                  >
                    <span className="edit-clip-name">{subtitle?.text}</span>
                  </div>
                );
              }
              const c = clips.find((c) => c.id === action.id),
                s = state.sources.find((s) => s.id === c?.sourceId);
              if (c?.note)
                return (
                  <div
                    className={`edit-timeline-clip ${row.id} note ${selectedId === action.id ? 'selected' : ''}`}
                    role="button"
                    tabIndex={0}
                    aria-label={uiText('选择剪辑占位：{0} {1}', c.note.kind, c.note.title)}
                    aria-pressed={selectedId === action.id}
                    title={uiText('{0}\n把素材拖到这里替换占位块', c.note.hint)}
                    onContextMenu={(event) => openClipMenu(event, action.id)}
                  >
                    <span className="edit-clip-name">
                      {c.note.kind} · {c.note.title}
                    </span>
                    {row.id === 'video' && (
                      <button
                        type="button"
                        className={`edit-transition-handle ${c?.transitionOut ? 'set' : ''} ${transitionClipId === action.id ? 'selected' : ''}`}
                        aria-label={
                          c?.transitionOut
                            ? uiText(
                                '转场：{0}',
                                uiText(TRANSITION_DEFAULTS[c.transitionOut.type].label),
                              )
                            : uiText('添加转场')
                        }
                        title={
                          c?.transitionOut
                            ? uiText(
                                '{0} {1} 秒',
                                uiText(TRANSITION_DEFAULTS[c.transitionOut.type].label),
                                (c.transitionOut.durationUs / 1e6).toFixed(2),
                              )
                            : uiText('在这里加转场')
                        }
                        onMouseDown={(event) => event.stopPropagation()}
                        onClick={(event) => {
                          event.stopPropagation();
                          selectTransition(action.id);
                        }}
                      >
                        <span>
                          {c?.transitionOut ? TRANSITION_DEFAULTS[c.transitionOut.type].short : ''}
                        </span>
                      </button>
                    )}
                  </div>
                );
              const displayName = uiText(clipDisplayLabel(c, s));
              return (
                <div
                  className={`edit-timeline-clip ${row.id} ${selectedId === action.id ? 'selected' : ''}`}
                  role="button"
                  tabIndex={0}
                  aria-label={uiText('选择剪辑片段：{0}', displayName)}
                  aria-pressed={selectedId === action.id}
                  onContextMenu={(event) => openClipMenu(event, action.id)}
                  onKeyDown={(e) => {
                    if (e.key === 'Enter') {
                      selectItem(action.id);
                      seek(action.start);
                    }
                  }}
                  style={
                    // 缩略图条生成之前，先用单张缩略图平铺占位。
                    s?.kind === 'video' && thumbs[s.id]
                      ? { backgroundImage: `url("${mediaUrl(thumbs[s.id])}")` }
                      : undefined
                  }
                >
                  {c && s && <ClipStrip clip={c} source={s} pixelsPerSecond={zoom} />}
                  <span className="edit-clip-name">
                    {displayName}
                    {c?.volume === 0 && (
                      <VolumeX size={12} role="img" aria-label={uiText('静音')} />
                    )}
                    {c?.speed && c.speed !== 1 && (
                      <span className="edit-clip-speed" aria-label={uiText('速度 {0} 倍', c.speed)}>
                        {c.speed}×
                      </span>
                    )}
                  </span>
                  {row.id === 'video' && (
                    <button
                      type="button"
                      className={`edit-transition-handle ${c?.transitionOut ? 'set' : ''} ${transitionClipId === action.id ? 'selected' : ''}`}
                      aria-label={
                        c?.transitionOut
                          ? uiText(
                              '转场：{0}',
                              uiText(TRANSITION_DEFAULTS[c.transitionOut.type].label),
                            )
                          : uiText('添加转场')
                      }
                      title={
                        c?.transitionOut
                          ? uiText(
                              '{0} {1} 秒',
                              uiText(TRANSITION_DEFAULTS[c.transitionOut.type].label),
                              (c.transitionOut.durationUs / 1e6).toFixed(2),
                            )
                          : uiText('在这里加转场')
                      }
                      onMouseDown={(event) => event.stopPropagation()}
                      onClick={(event) => {
                        event.stopPropagation();
                        selectTransition(action.id);
                      }}
                    >
                      <span>
                        {c?.transitionOut ? TRANSITION_DEFAULTS[c.transitionOut.type].short : ''}
                      </span>
                    </button>
                  )}
                </div>
              );
            }}
          />
        </div>
        {!clips.length && (
          <div className="edit-empty-timeline">
            {uiText('从左侧把素材拖到时间轴，或')}
            <Button
              small
              onClick={() => onStage(w.video.productionMode === 'continuous' ? 'plan' : 'review')}
            >
              {uiText('返回生成阶段')}
            </Button>
          </div>
        )}
      </section>
      {clipMenu && (selected ?? selectedSubtitle ?? selectedGraphic)?.id === clipMenu.clipId && (
        <ActionMenu
          left={clipMenu.left}
          top={clipMenu.top}
          label={uiText('剪辑片段操作')}
          actions={clipMenuActions()}
          onClose={closeClipMenu}
        />
      )}
      {trackMenu && (
        <ActionMenu
          left={trackMenu.left}
          top={trackMenu.top}
          label={uiText('添加轨道')}
          actions={trackMenuActions()}
          onClose={closeTrackMenu}
        />
      )}
    </div>
  );
}
