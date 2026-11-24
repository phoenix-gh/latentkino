import { isWritingCancelled } from '../authoring/useStreamingGeneration';
/**
 * 视频创作（原“分镜与生成”）：把脚本拆成分镜段，为每段确定内容、参考素材和生成方式，并在同一处生成视频。自由创作没有脚本，分镜段手动添加。
 *
 * 一个分镜段对应一次视频生成（ADR-0002）。左栏为分镜段列表，中栏编辑分镜段内容，
 * 右栏以标签页切换视频与可选的分镜图。分镜段保存后由服务端同步视频段落；
 * 本组件负责分镜草稿、各段最终提示词的草稿、保存和离开确认，各栏展示由子组件负责。
 */
import { uiText } from '../../renderer/i18n/text';
import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
  Clapperboard,
  Grid2X2,
  LayoutPanelLeft,
  Play,
  Plus,
  Save,
  Settings2,
  Sparkles,
} from 'lucide-react';
import { toast } from 'sonner';
import type {
  Mode,
  PromptPair,
  Segment,
  Settings,
  Stage,
  VideoGenerationTarget,
  Workspace,
} from '../../shared/domain';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { workflowAcceptsAudio } from '../../shared/segment-voices';
import {
  resolveSelectableVideoGenerationTarget,
  resolveVideoGenerationSettings,
} from '../../shared/video-settings';
import { confirmAction } from '../../renderer/dialogs';
import { Button, Empty, Modal, mediaUrl, unwrap, type ViewProps } from '../../renderer/ui';
import { ImageViewer } from '../../renderer/ImageViewer';
import {
  canRetryImageDownload,
  ImageGenerationHint,
  useImageGenerationTarget,
} from '../settings/ImageGenerationHint';
import { VideoSettingsDialog } from '../settings/VideoSettingsDialog';
import { GenerationDialog, type GenerationChoice } from '../jobs/GenerationDialog';
import { HistoryDrawer } from '../history/HistoryDrawer';
import { EpisodeAssetsWorkbench } from './EpisodeAssetsWorkbench';
import { mergeShotDrafts, newBoardShot } from './shot-drafts';
import { LAST_FRAME_ID, type BoardImageTarget, type BoardShot, type ShotBeat } from './types';
import {
  keyframeAt,
  keyframeReviewText,
  shotImageStatus,
  shotThumbnail,
  shotWithReferences,
  targetAssetId,
} from './board-view';
import { KeyframeSourcePicker, type KeyframeSource } from './KeyframeSourcePicker';
import type { KeyframeAction } from './ShotTimelineEditor';
import {
  activeSegmentJob,
  boardSegments,
  durationIssue,
  oneClickSegments,
  segmentResults,
  shotProductionStatus,
} from './board-production';
import { resolveShotMode, workflowSupportsReference } from './shot-mode';
import { ShotRail } from './ShotRail';
import { ShotContentPanel } from './ShotContentPanel';
import { ShotCopyDialog } from './ShotCopyDialog';
import { ShotReferencePicker } from './ShotReferencePicker';
import { ShotProductionPanel, type ProductionTab } from './ShotProductionPanel';
import { StoryboardImagePanel } from './StoryboardImagePanel';
import { StoryboardVideoPanel, type BeatPlayback } from './StoryboardVideoPanel';
import { StoryboardOverview } from './StoryboardOverview';
import './storyboard.css';

type Props = Partial<Pick<ViewProps, 'busy' | 'run'>> & {
  workspace: Workspace;
  settings?: Settings;
  refresh: () => Promise<void>;
  onStage: (stage: Stage) => void;
  onDirtyChange: (dirty: boolean) => void;
  setGuard: (fn: ((next: () => void) => void) | null) => void;
};

type ShotOperation = 'generatePrompt' | 'generateImage' | 'adopt' | 'clearAdoption';
type KeyframeOperation =
  | 'addKeyframe'
  | 'removeKeyframe'
  | 'setFirstFrame'
  | 'generateKeyframePrompt'
  | 'generateKeyframeImage'
  | 'pickKeyframeVersion'
  | 'adoptKeyframe'
  | 'clearKeyframeAdoption';
const GRID_TARGET: BoardImageTarget = { kind: 'grid' };
type PromptDrafts = Record<string, PromptPair>;

const PRODUCTION_COLLAPSED_KEY = 'storyboard-production-collapsed';
const PRODUCTION_TAB_KEY = 'storyboard-production-tab';

/** 保存分镜内容本身可能让翻译状态过期，核对并发修改时只比较可编辑的提示词字段。 */
function samePromptContent(left: PromptPair | undefined, right: PromptPair) {
  return (
    left?.zh === right.zh &&
    left.en === right.en &&
    left.submitLanguage === right.submitLanguage &&
    left.description === right.description
  );
}

/** 比较是否有未保存修改时忽略服务端派生和版本字段。 */
function editableContent(shots: BoardShot[]) {
  return JSON.stringify(
    shots.map(
      ({ revision, updatedAt, createdAt, imageNeedsReview, missingAssetNames, ...editable }) =>
        editable,
    ),
  );
}

/** 界面偏好只存在本机浏览器存储中，读取失败时使用默认值。 */
function readPreference(key: string) {
  try {
    return localStorage.getItem(key);
  } catch {
    return null;
  }
}

function writePreference(key: string, value: string) {
  try {
    localStorage.setItem(key, value);
  } catch {
    // 偏好写入失败不影响编辑。
  }
}

export function StoryboardWorkbench(props: Props) {
  return <BoardSession key={props.workspace.video.id} {...props} />;
}

function BoardSession({
  workspace,
  settings,
  refresh,
  run,
  onStage,
  onDirtyChange,
  setGuard,
}: Props) {
  // 自由创作没有脚本：不显示规划分镜，分镜段全部手动添加。
  const freeCreation = workspace.video.productionMode === 'free';
  const [shots, setShots] = useState<BoardShot[]>([]);
  const [savedContent, setSavedContent] = useState('[]');
  const [promptDrafts, setPromptDrafts] = useState<PromptDrafts>({});
  const [ready, setReady] = useState(false);
  const [selectedId, setSelectedId] = useState(
    () => readPreference(`storyboard-selected-shot:${workspace.video.id}`) ?? '',
  );
  const [overview, setOverview] = useState(
    () => readPreference(`storyboard-overview:${workspace.video.id}`) === 'true',
  );
  const [productionCollapsed, setProductionCollapsed] = useState(
    () => readPreference(PRODUCTION_COLLAPSED_KEY) === 'true',
  );
  const [productionTab, setProductionTab] = useState<ProductionTab>(() =>
    readPreference(PRODUCTION_TAB_KEY) === 'image' ? 'image' : 'video',
  );
  const [pending, setPending] = useState('');
  const [shotPending, setShotPending] = useState<Record<string, string>>({});
  // 放大查看的图片：分镜图栏的图片或参考素材，标题说明看的是哪一张。
  const [zoom, setZoom] = useState<{ fileId: string; title: string }>();
  const [referencePickerOpen, setReferencePickerOpen] = useState(false);
  // 复制分镜段对话框（复制当前选中的分镜段）。
  const [copyOpen, setCopyOpen] = useState(false);
  // 分镜图栏正在编辑的对象，按分镜段记住；切换分镜段时回到宫格故事板。
  const [imageTargets, setImageTargets] = useState<Record<string, BoardImageTarget>>({});
  const [keyframeSource, setKeyframeSource] = useState<KeyframeSource>();
  const [batchOpen, setBatchOpen] = useState(false);
  // 一键生成写提示词的进度：done 是已处理的段数，total 是需要写提示词的段数。
  const [oneClickProgress, setOneClickProgress] = useState<{ done: number; total: number }>();
  const [historySegment, setHistorySegment] = useState<Segment>();
  // 中栏请求播放的镜头区间，只对发出请求的分镜段有效。
  const [beatPlayback, setBeatPlayback] = useState<BeatPlayback & { shotId: string }>();
  const [supplementOpen, setSupplementOpen] = useState(false);
  const [supplementDirty, setSupplementDirty] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const imageGeneration = useImageGenerationTarget(workspace.project, settings);
  const live = useRef(true);
  const locked = useRef(false);
  const shotLocks = useRef(new Map<string, string>());
  const promptRequests = useRef(new Map<string, string>());
  const cancelledPrompts = useRef(new Set<string>());
  // 正在进行的一键生成；取消时标记 cancelled 并中止当前提示词请求。
  const oneClickRun = useRef<{ cancelled: boolean; requestId?: string }>(undefined);
  const savedShotsRef = useRef<BoardShot[] | null>(null);
  const syncQueue = useRef<Promise<unknown>>(Promise.resolve());
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const revision = useRef(workspace.video.revision);
  const draftRef = useRef(shots);
  const promptDraftRef = useRef(promptDrafts);
  const originalPrompts = useRef(new Map<string, PromptPair>());
  const supplementGuard = useRef<((next: () => void) => void) | null>(null);
  draftRef.current = shots;
  promptDraftRef.current = promptDrafts;

  const boardDirty = editableContent(shots) !== savedContent;
  // 各段最终提示词的草稿合并到段落上显示；与已保存内容相同的草稿不算修改。
  const segments = workspace.segments.map((segment) =>
    promptDrafts[segment.id] ? { ...segment, prompts: promptDrafts[segment.id] } : segment,
  );
  const promptDirty = segments.some(
    (segment, index) =>
      JSON.stringify(segment.prompts) !== JSON.stringify(workspace.segments[index].prompts),
  );
  const dirty = boardDirty || promptDirty;
  const anyDirty = dirty || supplementDirty || settingsDirty;
  const globalBusy = !!pending;
  const anyShotBusy = Object.keys(shotPending).length > 0;
  const currentPending = shotPending[selectedId] ?? '';
  const currentIndex = Math.max(
    0,
    shots.findIndex((shot) => shot.id === selectedId),
  );
  const current = shots[currentIndex];
  const referenceGeneration = resolveVideoGenerationSettings(
    workspace.video,
    workspace.project,
    settings ?? { workflows: [] },
    undefined,
    'Reference',
  ).resolvedTarget;
  const supportsReference = workflowSupportsReference(referenceGeneration);
  const productionWorkspace = { ...workspace, segments };
  // 一键生成的对象：已有提示词的直接提交，没有的先写提示词再提交。
  const oneClick = oneClickSegments(productionWorkspace);
  const oneClickCount = oneClick.ready.length + oneClick.needsPrompt.length;
  const adoptedCount = shots.filter(
    (shot) => shotProductionStatus(productionWorkspace, shot.id) === '已采用',
  ).length;
  // 宫格和每个关键帧的任务挂在各自的素材上，只显示分镜图栏当前对象的进度。
  const storedTarget = current ? imageTargets[current.id] : undefined;
  const imageTarget: BoardImageTarget =
    storedTarget?.kind === 'keyframe' && current && keyframeAt(current, storedTarget.beatId)
      ? storedTarget
      : GRID_TARGET;
  const selectedBeatId = imageTarget.kind === 'keyframe' ? imageTarget.beatId : undefined;
  const currentImageAssetId = current ? targetAssetId(current, imageTarget) : undefined;
  const imageJobs = workspace.jobs.filter(
    (job) => !!currentImageAssetId && job.assetId === currentImageAssetId,
  );
  const activeImageJob = imageJobs.find((job) => isJobFollowUpActive(job));
  const latestImageJob = imageJobs.at(-1);
  const recoverableJob = canRetryImageDownload(activeImageJob ?? latestImageJob)
    ? (activeImageJob ?? latestImageJob)
    : undefined;
  const activeVideoJob =
    current &&
    boardSegments(productionWorkspace, current.id).some(
      (segment) => !!activeSegmentJob(workspace, segment),
    );
  const busy =
    globalBusy || !!currentPending || !!activeVideoJob || (!!activeImageJob && !recoverableJob);
  const totalSeconds = shots.reduce((sum, shot) => sum + shot.seconds, 0);

  useEffect(() => {
    live.current = true;
    void reload().catch((reason) => toast.error(reason.message));
    const unsubscribe = window.studio.subscribe((event) => {
      if (event.type === 'agent.storyboard.updated' && event.entityId === workspace.video.id)
        void reload().catch((reason) => toast.error(reason.message));
    });
    return () => {
      live.current = false;
      unsubscribe();
    };
  }, [workspace.video.id]);

  useEffect(() => {
    onDirtyChange(anyDirty);
    setGuard(async (next) => {
      if (locked.current || shotLocks.current.size) {
        toast.info(uiText('操作进行中，请稍候。'));
        return;
      }
      if (!anyDirty || (await confirmAction(uiText('分镜有未保存修改，放弃修改并离开？')))) next();
    });
    return () => {
      onDirtyChange(false);
      setGuard(null);
    };
  }, [anyDirty, globalBusy, anyShotBusy]);

  useEffect(
    () => writePreference(PRODUCTION_COLLAPSED_KEY, String(productionCollapsed)),
    [productionCollapsed],
  );
  useEffect(() => writePreference(PRODUCTION_TAB_KEY, productionTab), [productionTab]);
  useEffect(() => {
    if (ready && selectedId)
      writePreference(`storyboard-selected-shot:${workspace.video.id}`, selectedId);
  }, [ready, selectedId, workspace.video.id]);
  useEffect(() => {
    if (ready) writePreference(`storyboard-overview:${workspace.video.id}`, String(overview));
  }, [ready, overview, workspace.video.id]);

  async function fetchState() {
    const state = await unwrap(window.studio.storyboard.get({ videoId: workspace.video.id }));
    const fresh = await unwrap(window.studio.videos.get({ videoId: workspace.video.id }));
    return { state, video: fresh.video, segments: fresh.segments };
  }

  function apply(
    value: Awaited<ReturnType<typeof fetchState>>,
    savedSnapshot?: BoardShot[],
    savedPrompts?: PromptDrafts,
  ) {
    if (!live.current) return;
    const base = savedSnapshot ?? savedShotsRef.current;
    const merged = base
      ? mergeShotDrafts(value.state.shots, base, draftRef.current)
      : value.state.shots;
    revision.current = value.video.revision;
    savedShotsRef.current = value.state.shots;
    draftRef.current = merged;
    setShots(merged);
    setSavedContent(editableContent(value.state.shots));
    if (savedPrompts) {
      const remaining = { ...promptDraftRef.current };
      for (const [segmentId, prompts] of Object.entries(savedPrompts)) {
        if (JSON.stringify(remaining[segmentId]) === JSON.stringify(prompts)) {
          delete remaining[segmentId];
          originalPrompts.current.delete(segmentId);
        }
      }
      promptDraftRef.current = remaining;
      setPromptDrafts(remaining);
    }
    setSelectedId((id) => (merged.some((shot) => shot.id === id) ? id : (merged[0]?.id ?? '')));
    setReady(true);
  }

  function synchronize<T>(task: () => Promise<T>): Promise<T> {
    const result = syncQueue.current.then(task, task);
    syncQueue.current = result.catch(() => {});
    return result;
  }

  async function reloadNow(savedSnapshot?: BoardShot[], savedPrompts?: PromptDrafts) {
    const next = await fetchState();
    apply(next, savedSnapshot, savedPrompts);
    await refresh();
    return next;
  }

  function reload() {
    return synchronize(() => reloadNow());
  }

  async function action(key: string, task: () => Promise<unknown>) {
    if (locked.current) return;
    locked.current = true;
    setPending(key);
    try {
      await task();
    } catch (reason) {
      if (live.current && !isWritingCancelled(reason))
        toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      locked.current = false;
      if (live.current) setPending('');
    }
  }

  async function shotAction(shotId: string, key: string, task: () => Promise<unknown>) {
    if (locked.current || shotLocks.current.has(shotId)) return;
    shotLocks.current.set(shotId, key);
    setShotPending((pendingShots) => ({ ...pendingShots, [shotId]: key }));
    try {
      await task();
    } catch (reason) {
      if (live.current && !isWritingCancelled(reason))
        toast.error(reason instanceof Error ? reason.message : String(reason));
    } finally {
      shotLocks.current.delete(shotId);
      if (live.current)
        setShotPending((pendingShots) => {
          const next = { ...pendingShots };
          delete next[shotId];
          return next;
        });
    }
  }

  /** 保存过程串行化；等待服务端时允许其他分镜继续产生草稿。 */
  function save() {
    return synchronize(async () => {
      // 后台任务可能刚写入另一段，先合并最新结果，再按最新版本保存草稿。
      apply(await fetchState());
      let snapshot = draftRef.current;
      let boardSaved = false;
      const promptsToSave = { ...promptDraftRef.current };
      const savedPrompts: PromptDrafts = {};
      try {
        for (let attempt = 0; attempt < 3; attempt += 1) {
          snapshot = draftRef.current;
          if (editableContent(snapshot) === editableContent(savedShotsRef.current ?? [])) break;
          const result = await window.studio.storyboard.save({
            videoId: workspace.video.id,
            shots: snapshot,
            expectedRevision: revision.current,
          });
          if (result.ok) {
            boardSaved = true;
            break;
          }
          if (result.error.code !== 'REVISION_CONFLICT' || attempt === 2)
            throw new Error(result.error.message);
          apply(await fetchState());
        }
        if (Object.keys(promptsToSave).length) {
          const latest = await unwrap(window.studio.videos.get({ videoId: workspace.video.id }));
          for (const [segmentId, prompts] of Object.entries(promptsToSave)) {
            const segment = latest.segments.find((item) => item.id === segmentId);
            if (!segment) continue;
            if (!samePromptContent(segment.prompts, prompts)) {
              if (!samePromptContent(originalPrompts.current.get(segmentId), segment.prompts))
                throw new Error(uiText('本段提示词已在其他位置更新，请重新打开视频后核对。'));
              const saved = await unwrap(window.studio.segments.save({ ...segment, prompts }));
              originalPrompts.current.set(segmentId, saved.prompts);
            } else {
              originalPrompts.current.set(segmentId, segment.prompts);
            }
            savedPrompts[segmentId] = prompts;
          }
        }
      } catch (error) {
        await reloadNow(boardSaved ? snapshot : undefined, savedPrompts);
        throw error;
      }
      return reloadNow(boardSaved ? snapshot : undefined, savedPrompts);
    });
  }

  function updateShots(update: (rows: BoardShot[]) => BoardShot[]) {
    const next = update(draftRef.current);
    draftRef.current = next;
    setShots(next);
  }

  function changeCurrent(patch: Partial<BoardShot>) {
    if (!current || busy) return;
    updateShots((rows) =>
      rows.map((shot) => (shot.id === current.id ? { ...shot, ...patch } : shot)),
    );
  }

  function changePrompts(segment: Segment, prompts: PromptPair) {
    if (busy) return;
    // 首次编辑时记下屏幕上的正文，保存时与数据库比较，避免覆盖 agent 的并发修改。
    const original = originalPrompts.current.get(segment.id) ?? segment.prompts;
    const next = { ...promptDraftRef.current, [segment.id]: prompts };
    if (samePromptContent(prompts, original)) {
      delete next[segment.id];
      originalPrompts.current.delete(segment.id);
    } else {
      originalPrompts.current.set(segment.id, original);
    }
    promptDraftRef.current = next;
    setPromptDrafts(next);
  }

  function selectShot(shotId: string) {
    selectedIdRef.current = shotId;
    setSelectedId(shotId);
    setOverview(false);
  }

  function moveShot(shotId: string, to: number) {
    if (busy || shotLocks.current.size) return;
    updateShots((rows) => {
      const next = [...rows];
      const from = next.findIndex((shot) => shot.id === shotId);
      if (from < 0 || to < 0 || to >= next.length) return rows;
      next.splice(to, 0, next.splice(from, 1)[0]);
      return next.map((shot, order) => ({ ...shot, order }));
    });
  }

  function addShot() {
    const shot = newBoardShot(
      workspace.video.id,
      shots.length,
      uiText('分镜段 {0}', shots.length + 1),
    );
    updateShots((rows) => [...rows, shot]);
    selectShot(shot.id);
  }

  /**
   * 复制当前分镜段：先保存本页草稿，后台按已保存的内容复制。复制到本视频时载入新分镜段并选中；
   * 复制到其他视频时本页内容不变，只提示结果。成功返回 true，失败用 Toast 提示。
   */
  async function copyCurrent(target: { videoId: string; title: string }, position: number) {
    if (!current) return false;
    const shotId = current.id;
    try {
      await save();
      const result = await unwrap(
        window.studio.storyboard.copyShot({
          videoId: workspace.video.id,
          shotId,
          targetVideoId: target.videoId,
          position,
        }),
      );
      if (target.videoId === workspace.video.id) {
        await reload();
        selectShot(result.shotId);
        toast.success(uiText('已复制为第 {0} 段。', position + 1));
      } else {
        await refresh();
        toast.success(uiText('已复制到「{0}」第 {1} 段。', target.title, position + 1));
      }
      return true;
    } catch (reason) {
      if (live.current) toast.error(reason instanceof Error ? reason.message : String(reason));
      return false;
    }
  }

  async function removeCurrent() {
    if (!current || shotLocks.current.size) return;
    if (!(await confirmAction(uiText('将当前分镜段移出分镜？已有图片和视频会保留在历史中。'))))
      return;
    updateShots((rows) =>
      rows.filter((shot) => shot.id !== current.id).map((shot, order) => ({ ...shot, order })),
    );
  }

  function toggleReference(versionId: string) {
    if (!current) return;
    const ids = current.referenceVersionIds.includes(versionId)
      ? current.referenceVersionIds.filter((id) => id !== versionId)
      : [...current.referenceVersionIds, versionId];
    changeCurrent(shotWithReferences(workspace, current, ids));
  }

  /** 截取的画面保存为素材后加入当前分镜段参考图；同一帧再次截取时不重复加入。 */
  async function addCapturedFrame(versionId: string) {
    const shotId = current?.id;
    await refresh();
    const latest = draftRef.current.find((shot) => shot.id === shotId);
    if (!latest || latest.referenceVersionIds.includes(versionId)) return;
    changeCurrent(
      shotWithReferences(workspace, latest, [...latest.referenceVersionIds, versionId]),
    );
  }

  /** 只在尚无配置时预选兼容方案；已有绑定失效时由用户重新选择。 */
  function generationFor(mode: Mode) {
    return resolveSelectableVideoGenerationTarget(
      workspace.video,
      workspace.project,
      settings ?? { workflows: [] },
      undefined,
      mode,
    );
  }

  /** 分镜图操作前先保存草稿，服务端按最新分镜段内容校验来源。 */
  async function shotOperation(name: ShotOperation, versionId?: string, requestId?: string) {
    if (!current) return;
    const shotId = current.id;
    const saved = await save();
    if (requestId && cancelledPrompts.current.has(requestId)) return;
    await unwrap<unknown>(
      window.studio.storyboard[name]({
        videoId: workspace.video.id,
        shotId,
        expectedRevision: saved.video.revision,
        versionId: versionId!,
        requestId,
      }),
    );
    await reload();
  }

  function generateOrRecoverImage() {
    if (recoverableJob) {
      return shotAction(current!.id, 'retry-image', async () => {
        await unwrap(window.studio.jobs.retryImageDownload({ jobId: recoverableJob.id }));
        await refresh();
      });
    }
    const target = imageTarget;
    return shotAction(current!.id, 'image', () =>
      target.kind === 'grid'
        ? shotOperation('generateImage')
        : keyframeOperation('generateKeyframeImage', target.beatId),
    );
  }

  function adoptImage(versionId: string) {
    const target = imageTarget;
    return shotAction(current!.id, 'adopt', () =>
      target.kind === 'grid'
        ? shotOperation('adopt', versionId)
        : keyframeOperation('adoptKeyframe', target.beatId, { versionId }),
    );
  }

  function clearImageAdoption() {
    const target = imageTarget;
    return shotAction(current!.id, 'clear', () =>
      target.kind === 'grid'
        ? shotOperation('clearAdoption')
        : keyframeOperation('clearKeyframeAdoption', target.beatId),
    );
  }

  function selectImageTarget(target: BoardImageTarget) {
    if (!current) return;
    setImageTargets((targets) => ({ ...targets, [current.id]: target }));
  }

  /** 关键帧操作前先保存草稿，服务端按最新镜头内容校验来源。 */
  async function keyframeOperation(
    name: KeyframeOperation,
    beatId: string,
    extra: Record<string, unknown> = {},
  ) {
    if (!current) return;
    const shotId = current.id;
    const saved = await save();
    if (typeof extra.requestId === 'string' && cancelledPrompts.current.has(extra.requestId))
      return;
    await unwrap<unknown>(
      (window.studio.storyboard[name] as (input: unknown) => Promise<unknown>)({
        videoId: workspace.video.id,
        shotId,
        beatId,
        expectedRevision: saved.video.revision,
        ...extra,
      }) as never,
    );
    await reload();
  }

  /** 时间线里的关键帧操作：添加后直接在分镜图栏打开它。 */
  function changeKeyframe(beatId: string, action: KeyframeAction) {
    if (!current) return;
    const shotId = current.id;
    return shotAction(shotId, 'keyframe', async () => {
      if (action === 'add') {
        await keyframeOperation('addKeyframe', beatId);
        setImageTargets((targets) => ({ ...targets, [shotId]: { kind: 'keyframe', beatId } }));
        setProductionTab('image');
        setProductionCollapsed(false);
      } else if (action === 'remove') {
        // 已有图片的关键帧移除前确认；图片保留在本集画面中，可从素材选择找回。
        const keyframe = keyframeAt(current, beatId);
        const number = current.shots.findIndex((item) => item.id === beatId) + 1;
        const name =
          beatId === LAST_FRAME_ID ? uiText('尾帧') : uiText(' Shot {0} 的关键帧', number);
        const hasImages =
          !!keyframe &&
          workspace.assetVersions.some((version) => version.assetId === keyframe.assetId);
        if (
          hasImages &&
          !(await confirmAction(
            uiText('移除{0}？已有图片保留在本集画面中，之后可以从素材选择找回。', name),
            {
              title: beatId === LAST_FRAME_ID ? uiText('移除尾帧') : uiText('移除关键帧'),
              confirmLabel: uiText('移除'),
            },
          ))
        )
          return;
        await keyframeOperation('removeKeyframe', beatId);
      } else {
        await keyframeOperation('setFirstFrame', beatId, {
          enabled: action === 'first-frame-on',
        });
      }
    });
  }

  /** 在右侧视频预览里播放一个镜头：切到视频栏并展开，从镜头开始时间播到结束时间。 */
  function playBeat(beat: ShotBeat) {
    if (!current) return;
    setBeatPlayback({
      shotId: current.id,
      start: beat.start,
      end: beat.end,
      requestId: Date.now(),
    });
    setProductionTab('video');
    setProductionCollapsed(false);
  }

  function selectKeyframe(beatId: string) {
    selectImageTarget({ kind: 'keyframe', beatId });
    setProductionTab('image');
    setProductionCollapsed(false);
  }

  /** 从素材或截帧选中的图片加入当前关键帧并采用。 */
  function pickKeyframe(versionId: string) {
    if (!current || imageTarget.kind !== 'keyframe') return Promise.resolve();
    const beatId = imageTarget.beatId;
    return shotAction(current.id, 'pick-keyframe', async () => {
      await keyframeOperation('pickKeyframeVersion', beatId, { versionId });
      setKeyframeSource(undefined);
    });
  }

  function importImage() {
    if (!current) return;
    const shotId = current.id;
    return shotAction(current!.id, 'import', async () => {
      await save();
      const asset = await unwrap(
        window.studio.storyboard.imageAsset({ videoId: workspace.video.id, shotId }),
      );
      await unwrap(window.studio.assets.import({ assetId: asset.id }));
      await reload();
    });
  }

  /** 根据分镜内容和所选工作流直接编写最终提示词。 */
  function writePrompt(segment: Segment) {
    const shotId = segment.planSource?.boardShotId ?? current!.id;
    if (locked.current || shotLocks.current.has(shotId)) return;
    const requestId = crypto.randomUUID();
    promptRequests.current.set(shotId, requestId);
    return shotAction(shotId, 'write-prompt', async () => {
      try {
        if (
          (segment.prompts.zh || segment.prompts.en) &&
          !(await confirmAction(uiText('重新编写将替换本段的最终提示词，继续？')))
        )
          return;
        await save();
        if (cancelledPrompts.current.has(requestId)) return;
        await unwrap(
          window.studio.authoring.generatePrompts({
            videoId: workspace.video.id,
            segmentId: segment.id,
            step: 'adapt',
            direct: true,
            videoGeneration: generationFor(segment.generationMode ?? 'T2VA')?.target,
            requestId,
          }),
        );
        await reload();
      } finally {
        promptRequests.current.delete(shotId);
        cancelledPrompts.current.delete(requestId);
      }
    });
  }

  /**
   * 按本段简述重写镜头：先保存当前编辑（简述可能刚改过），再让模型按简述重写镜头和环境声，
   * 结果放进编辑内容，和手动修改一样保存。旧镜头上的关键帧对不上新镜头，确认时一并说明。
   */
  function rewriteShots(shot: BoardShot) {
    const shotId = shot.id;
    if (shotPending[shotId] === 'rewrite-shots') return void cancelRewrite(shotId);
    if (locked.current || shotLocks.current.has(shotId)) return;
    const requestId = crypto.randomUUID();
    promptRequests.current.set(shotId, requestId);
    return shotAction(shotId, 'rewrite-shots', async () => {
      try {
        const keyframeCount = shot.shots.filter((beat) => beat.keyframe).length;
        const replaced = uiText('按简述重写会替换本段现有的 {0} 个镜头和环境声', shot.shots.length);
        const message = keyframeCount
          ? uiText('{0}，挂在镜头上的 {1} 张关键帧会一起移除。继续？', replaced, keyframeCount)
          : uiText('{0}。继续？', replaced);
        if (
          !(await confirmAction(message, {
            title: uiText('按简述重写镜头'),
            confirmLabel: uiText('重写'),
          }))
        )
          return;
        await save();
        if (cancelledPrompts.current.has(requestId)) return;
        const result = await unwrap(
          window.studio.authoring.rewriteBoardShots({
            videoId: workspace.video.id,
            shotId,
            requestId,
          }),
        );
        if (cancelledPrompts.current.has(requestId) || !live.current) return;
        updateShots((rows) =>
          rows.map((row) =>
            row.id === shotId ? { ...row, shots: result.shots, ambience: result.ambience } : row,
          ),
        );
        toast.success(uiText('已按简述重写镜头。'));
      } finally {
        promptRequests.current.delete(shotId);
        cancelledPrompts.current.delete(requestId);
      }
    });
  }

  async function cancelRewrite(shotId: string) {
    const requestId = promptRequests.current.get(shotId);
    if (!requestId || !(await confirmAction(uiText('确定取消按简述重写镜头？')))) return;
    if (promptRequests.current.get(shotId) !== requestId) return;
    cancelledPrompts.current.add(requestId);
    await unwrap(window.studio.authoring.cancel({ requestId }));
    toast.info(uiText('已取消重写。'));
  }

  async function cancelPrompt(shotId: string) {
    const requestId = promptRequests.current.get(shotId);
    if (!requestId || !(await confirmAction(uiText('确定取消当前提示词编写？')))) return;
    if (promptRequests.current.get(shotId) !== requestId) return;
    cancelledPrompts.current.add(requestId);
    await unwrap(window.studio.authoring.cancel({ requestId }));
    toast.info(uiText('已取消编写。'));
  }

  function writeImagePrompt(shotId: string) {
    if (locked.current || shotLocks.current.has(shotId)) return;
    const requestId = crypto.randomUUID();
    promptRequests.current.set(shotId, requestId);
    const target = imageTarget;
    return shotAction(shotId, 'prompt', async () => {
      try {
        if (target.kind === 'grid') await shotOperation('generatePrompt', undefined, requestId);
        else await keyframeOperation('generateKeyframePrompt', target.beatId, { requestId });
      } finally {
        promptRequests.current.delete(shotId);
        cancelledPrompts.current.delete(requestId);
      }
    });
  }

  function translatePrompt(segment: Segment, from: 'zh' | 'en') {
    return shotAction(segment.planSource?.boardShotId ?? current!.id, 'translate', async () => {
      await save();
      await unwrap(
        window.studio.authoring.translate({
          videoId: workspace.video.id,
          segmentId: segment.id,
          from,
        }),
      );
      await reload();
    });
  }

  /** 生成单段：保存、确认本段提示词，再提交任务。 */
  function generateSegment(segment: Segment, target: VideoGenerationTarget) {
    return shotAction(
      segment.planSource?.boardShotId ?? current!.id,
      'generate-video',
      async () => {
        const mode = segment.generationMode ?? 'T2VA';
        if (
          (segment.prompts.zh || segment.prompts.en) &&
          (segment.promptsForMode ?? mode) !== mode &&
          !(await confirmAction(
            uiText('本段生成方式已改变，请确认最终提示词已按当前方式核对。继续生成？'),
          ))
        )
          return;
        await save();
        await unwrap(
          window.studio.authoring.confirm({
            videoId: workspace.video.id,
            stage: 'plan',
            segmentIds: [segment.id],
          }),
        );
        await unwrap(
          window.studio.jobs.enqueue({
            videoId: workspace.video.id,
            segmentIds: [segment.id],
            mode,
            videoGeneration: target,
            videoGenerations: { [mode]: target },
          }),
        );
        await reload();
        toast.success(uiText('已提交生成任务，完成后会显示在视频栏。'), { duration: 3500 });
      },
    );
  }

  /** 批量生成：只提交已写好提示词、尚未生成过的段落。 */
  async function submitSegments(segmentIds: string[], choice: GenerationChoice) {
    await unwrap(
      window.studio.authoring.confirm({ videoId: workspace.video.id, stage: 'plan', segmentIds }),
    );
    await unwrap(
      window.studio.jobs.enqueue({ videoId: workspace.video.id, segmentIds, ...choice }),
    );
  }

  /**
   * 一键生成：已有提示词的段落先一起提交；没有提示词的段落逐段按所选视频方案编写提示词，
   * 写好一段立即提交一段，视频生成和后续编写同时进行。某段失败时跳过继续，最后汇总。
   * 编写在页面里进行，离开本页后剩余段落不再编写，已提交的任务不受影响。
   */
  function generateOneClick(choice: GenerationChoice) {
    return action('batch', async () => {
      await save();
      const latest = await unwrap(window.studio.videos.get({ videoId: workspace.video.id }));
      const { ready, needsPrompt } = oneClickSegments(latest);
      setBatchOpen(false);
      if (!ready.length && !needsPrompt.length) {
        toast.info(uiText('没有需要生成的段落。'));
        return;
      }
      const run: { cancelled: boolean; requestId?: string } = { cancelled: false };
      oneClickRun.current = run;
      let submitted = 0;
      const failed: string[] = [];
      try {
        if (ready.length) {
          await submitSegments(
            ready.map((segment) => segment.id),
            choice,
          );
          submitted += ready.length;
          await reload();
        }
        for (const [index, segment] of needsPrompt.entries()) {
          if (run.cancelled || !live.current) break;
          setOneClickProgress({ done: index, total: needsPrompt.length });
          const mode = segment.generationMode ?? 'T2VA';
          run.requestId = crypto.randomUUID();
          try {
            await unwrap(
              window.studio.authoring.generatePrompts({
                videoId: workspace.video.id,
                segmentId: segment.id,
                step: 'adapt',
                direct: true,
                videoGeneration: choice.videoGenerations[mode] ?? choice.videoGeneration,
                requestId: run.requestId,
              }),
            );
            if (run.cancelled) break;
            await submitSegments([segment.id], choice);
            submitted += 1;
          } catch {
            if (run.cancelled) break;
            failed.push(segment.title);
          }
          await reload();
        }
      } finally {
        oneClickRun.current = undefined;
        if (live.current) setOneClickProgress(undefined);
      }
      if (!live.current) return;
      await reload();
      const summary = [
        submitted ? uiText('已提交 {0} 段', submitted) : uiText('没有提交任何段落'),
        failed.length ? uiText('{0} 段写提示词失败：{1}', failed.length, failed.join('、')) : '',
        run.cancelled ? uiText('其余段落已停止') : '',
      ]
        .filter(Boolean)
        .join('；');
      if (failed.length) toast.error(`${summary}。`);
      else toast.success(`${summary}。`, { duration: 3500 });
    });
  }

  /** 停止一键生成：不再编写后面的段落；已提交的生成任务照常进行。 */
  async function cancelOneClick() {
    const run = oneClickRun.current;
    if (!run || !(await confirmAction(uiText('停止一键生成？已提交的段落会继续生成。')))) return;
    if (oneClickRun.current !== run) return;
    run.cancelled = true;
    if (run.requestId) await unwrap(window.studio.authoring.cancel({ requestId: run.requestId }));
  }

  /** 音色覆盖不影响分镜内容，先保存未保存的修改，再按最新段落写入覆盖。 */
  function changeVoiceOverrides(segment: Segment, voiceOverrides: Segment['voiceOverrides']) {
    return shotAction(segment.planSource?.boardShotId ?? current!.id, 'voice', async () => {
      await save();
      const latest = await unwrap(window.studio.videos.get({ videoId: workspace.video.id }));
      const saved = latest.segments.find((item) => item.id === segment.id);
      if (!saved) return;
      await unwrap(window.studio.segments.save({ ...saved, voiceOverrides }));
      await reload();
    });
  }

  function adoptVideo(segment: Segment, resultId: string) {
    return shotAction(segment.planSource?.boardShotId ?? current!.id, 'adopt-video', async () => {
      await save();
      await unwrap(
        window.studio.history.adopt({
          videoId: workspace.video.id,
          segmentId: segment.id,
          resultId,
        }),
      );
      await reload();
    });
  }

  function planStoryboard() {
    return action('plan', async () => {
      if (
        shots.length &&
        !(await confirmAction(
          uiText('重新规划将更新分镜段，内容未变的分镜段保留已生成的视频，其余需重新生成。继续？'),
        ))
      )
        return;
      await save();
      await unwrap(
        window.studio.authoring.generate({ videoId: workspace.video.id, stage: 'storyboard' }),
      );
      await reload();
    });
  }

  /**
   * 生成 B-roll：让模型按剧本里的【B-roll】标记设计 B-roll 分镜段，排在主线之后。
   * 已有 B-roll 段时先确认：内容不变的保留已生成的视频，剧本里删掉的标记对应的段移出分镜。
   */
  function generateBRoll() {
    return action('b-roll', async () => {
      const hasBRoll = shots.some((shot) => shot.bRollKey);
      if (
        hasBRoll &&
        !(await confirmAction(
          uiText(
            '将按剧本里的 B-roll 设计更新 B-roll 段：镜头没变的保留已生成的视频，剧本里删掉的设计对应的段会移出分镜。继续？',
          ),
          { title: uiText('生成 B-roll'), confirmLabel: uiText('更新') },
        ))
      )
        return;
      await save();
      const result = await unwrap(
        window.studio.authoring.generateBRoll({ videoId: workspace.video.id }),
      );
      await reload();
      const missing = result.missing.length
        ? uiText('；{0} 条设计没有生成，可以再试一次', result.missing.length)
        : '';
      toast.success(uiText('已生成 {0} 个 B-roll 段{1}', result.generated, missing));
    });
  }

  function continueToEditing() {
    return action('confirm', async () => {
      await save();
      await unwrap(
        window.studio.authoring.confirm({ videoId: workspace.video.id, stage: 'storyboard' }),
      );
      await refresh();
      onStage('export');
    });
  }

  function openSupplement() {
    return action('supplement', async () => {
      await save();
      setReferencePickerOpen(false);
      setSupplementOpen(true);
    });
  }

  function closeSupplement() {
    setSupplementOpen(false);
    setSupplementDirty(false);
    void action('refresh', reload);
  }

  const modeOf = (shot: BoardShot) => resolveShotMode(shot, supportsReference);
  const currentSegments = current ? boardSegments(productionWorkspace, current.id) : [];

  return (
    <div className="workbench storyboard-workbench">
      <div className="workbench-heading">
        <div>
          <h1>{uiText('视频创作')}</h1>
          <p>
            {uiText(
              '{0} 个分镜段 · {1} 秒 · 已采用 {2}/{3} · {4}',
              shots.length,
              totalSeconds,
              adoptedCount,
              shots.length,
              dirty ? uiText('有未保存修改') : uiText('已保存'),
            )}
          </p>
        </div>
        <div className="top-actions">
          <Button
            disabled={globalBusy || !ready || !shots.length}
            onClick={() => setOverview(!overview)}
          >
            {overview ? <LayoutPanelLeft size={16} /> : <Grid2X2 size={16} />}
            {overview ? uiText('编辑模式') : uiText('总览')}
          </Button>
          <Button
            disabled={busy}
            onClick={() =>
              action('settings', async () => {
                await save();
                setSettingsOpen(true);
              })
            }
          >
            <Settings2 size={16} />
            {uiText('视频设置')}
          </Button>
          {!freeCreation && (
            <Button
              disabled={globalBusy || anyShotBusy || !ready}
              loading={pending === 'plan'}
              onClick={() => void planStoryboard()}
            >
              <Sparkles size={16} />
              {shots.length ? uiText('重新规划') : uiText('规划分镜')}
            </Button>
          )}
          {!freeCreation && (
            <Button
              disabled={globalBusy || anyShotBusy || !ready}
              loading={pending === 'b-roll'}
              title={uiText(
                '按剧本里的【B-roll】标记设计 B-roll 段（讲解、空镜、特写等），排在主线之后',
              )}
              onClick={() => void generateBRoll()}
            >
              <Clapperboard size={16} />
              {uiText('生成 B-roll')}
            </Button>
          )}
          <Button
            disabled={globalBusy || !dirty}
            loading={pending === 'save'}
            onClick={() => action('save', save)}
          >
            <Save size={16} />
            {uiText('保存修改')}
          </Button>
          {oneClickProgress ? (
            <Button
              loading
              cancelable
              title={uiText('停止编写后面的段落，已提交的继续生成')}
              onClick={() => cancelOneClick()}
            >
              {uiText('写提示词 {0}/{1} · 停止', oneClickProgress.done + 1, oneClickProgress.total)}
            </Button>
          ) : (
            <Button
              disabled={globalBusy || anyShotBusy || !oneClickCount}
              loading={pending === 'batch'}
              title={uiText('还没生成过的段落：没有提示词的先写提示词，再提交视频生成')}
              onClick={() => setBatchOpen(true)}
            >
              <Play size={16} />
              {oneClickCount ? uiText('一键生成 {0} 段', oneClickCount) : uiText('一键生成')}
            </Button>
          )}
          <Button
            primary
            disabled={globalBusy || anyShotBusy || !shots.length}
            onClick={() => void continueToEditing()}
          >
            {uiText('进入成片剪辑')}
            <ChevronRight size={16} />
          </Button>
        </div>
      </div>

      {!ready ? (
        <p>{uiText('正在载入分镜…')}</p>
      ) : !shots.length ? (
        <Empty
          title={freeCreation ? uiText('添加一段开始创作') : uiText('把故事变成分镜段')}
          description={
            freeCreation
              ? uiText('添加一段，写好内容和参考素材后生成视频。')
              : uiText('根据脚本规划分镜段，每段确定画面、参考素材和生成方式后生成一段视频。')
          }
        >
          <Button primary disabled={busy} onClick={addShot}>
            <Plus size={16} />
            {freeCreation ? uiText('添加一段') : uiText('手动添加分镜段')}
          </Button>
        </Empty>
      ) : overview ? (
        <StoryboardOverview
          workspace={productionWorkspace}
          shots={shots}
          busy={globalBusy}
          structuralBusy={anyShotBusy}
          modeOf={modeOf}
          onSelect={selectShot}
          onAdd={addShot}
        />
      ) : (
        current && (
          <div className={`board-layout${productionCollapsed ? ' production-collapsed' : ''}`}>
            <ShotRail
              workspace={productionWorkspace}
              shots={shots}
              selectedId={current.id}
              busy={globalBusy}
              reorderBusy={globalBusy || anyShotBusy}
              shotPending={shotPending}
              modeOf={modeOf}
              onSelect={selectShot}
              onMove={moveShot}
              onAdd={addShot}
            />
            <ShotContentPanel
              key={current.id}
              workspace={workspace}
              shot={current}
              index={currentIndex}
              count={shots.length}
              busy={busy}
              structuralBusy={anyShotBusy}
              supportsReference={supportsReference}
              durationHint={durationIssue(current.seconds, generationFor(modeOf(current)))}
              onChange={changeCurrent}
              onMove={(order) => moveShot(current.id, order)}
              onRemove={() => void removeCurrent()}
              onCopy={() => setCopyOpen(true)}
              onPickReferences={() => setReferencePickerOpen(true)}
              onZoomReference={(fileId, name) =>
                setZoom({ fileId, title: uiText('素材预览：{0}', name) })
              }
              voiceSegment={currentSegments[0]}
              acceptsAudio={workflowAcceptsAudio(generationFor(modeOf(current))?.workflow)}
              onVoiceOverridesChange={(segment, voiceOverrides) =>
                void changeVoiceOverrides(segment, voiceOverrides)
              }
              onSupplement={() => void openSupplement()}
              selectedBeatId={selectedBeatId}
              keyframeThumbnail={(beat) => {
                const target: BoardImageTarget = { kind: 'keyframe', beatId: beat.id };
                return {
                  fileId: shotThumbnail(workspace, current, target)?.fileId,
                  status: shotImageStatus(workspace, current, target),
                };
              }}
              onSelectKeyframe={selectKeyframe}
              onKeyframeAction={(beatId, action) => void changeKeyframe(beatId, action)}
              canPlayBeats={currentSegments.some(
                (segment) => segmentResults(productionWorkspace, segment).length > 0,
              )}
              onPlayBeat={playBeat}
              rewriting={currentPending === 'rewrite-shots'}
              onRewriteShots={() => void rewriteShots(current)}
            />
            <ShotProductionPanel
              workspace={productionWorkspace}
              shot={current}
              tab={productionTab}
              collapsed={productionCollapsed}
              onTabChange={(tab) => {
                setProductionTab(tab);
              }}
              onToggle={() => setProductionCollapsed(!productionCollapsed)}
              historyDisabled={globalBusy || !!currentPending || !currentSegments.length}
              onHistory={() => {
                const segment = currentSegments[0];
                if (segment) setHistorySegment(segment);
              }}
              video={
                <StoryboardVideoPanel
                  key={`video-${current.id}`}
                  workspace={productionWorkspace}
                  settings={settings}
                  segments={currentSegments}
                  busy={busy}
                  pending={currentPending}
                  generationFor={generationFor}
                  onPromptsChange={changePrompts}
                  onWritePrompt={(segment) =>
                    void (currentPending === 'write-prompt'
                      ? cancelPrompt(current.id)
                      : writePrompt(segment))
                  }
                  onTranslate={(segment, from) => void translatePrompt(segment, from)}
                  onGenerate={(segment, workflow) => void generateSegment(segment, workflow)}
                  onAdopt={(segment, resultId) => void adoptVideo(segment, resultId)}
                  keyframeNotice={keyframeReviewText(current)}
                  playback={beatPlayback?.shotId === current.id ? beatPlayback : undefined}
                />
              }
              image={
                <StoryboardImagePanel
                  key={`image-${current.id}`}
                  workspace={workspace}
                  shot={current}
                  target={imageTarget}
                  busy={busy}
                  pending={currentPending}
                  activeJob={activeImageJob}
                  latestJob={latestImageJob}
                  recoverableJob={recoverableJob}
                  generationAvailable={imageGeneration.available}
                  generationHint={
                    <ImageGenerationHint
                      project={workspace.project}
                      settings={imageGeneration.settings}
                      spec={workspace.video.spec}
                    />
                  }
                  onTargetChange={selectImageTarget}
                  onChange={changeCurrent}
                  onGeneratePrompt={() =>
                    void (currentPending === 'prompt'
                      ? cancelPrompt(current.id)
                      : writeImagePrompt(current.id))
                  }
                  onGenerateImage={() => void generateOrRecoverImage()}
                  onAdopt={(versionId) => void adoptImage(versionId)}
                  onClearAdoption={() => void clearImageAdoption()}
                  onImport={() => void importImage()}
                  onPickSource={setKeyframeSource}
                  onZoom={(fileId) => setZoom({ fileId, title: uiText('分镜图片预览') })}
                />
              }
            />
          </div>
        )
      )}

      {keyframeSource && current && imageTarget.kind === 'keyframe' && (
        <KeyframeSourcePicker
          workspace={workspace}
          shots={shots}
          shot={current}
          source={keyframeSource}
          shotNumber={
            imageTarget.beatId === LAST_FRAME_ID
              ? current.shots.length
              : current.shots.findIndex((beat) => beat.id === imageTarget.beatId) + 1
          }
          beatId={imageTarget.beatId}
          onPick={pickKeyframe}
          onClose={() => setKeyframeSource(undefined)}
        />
      )}

      {referencePickerOpen && current && (
        <ShotReferencePicker
          workspace={workspace}
          shots={shots}
          shot={current}
          onToggle={toggleReference}
          onCaptured={addCapturedFrame}
          onSupplement={() => void openSupplement()}
          onClose={() => setReferencePickerOpen(false)}
        />
      )}
      {batchOpen && (
        <GenerationDialog
          workspace={{ ...workspace, segments: [...oneClick.ready, ...oneClick.needsPrompt] }}
          settings={settings}
          scope="batch"
          note={
            oneClick.needsPrompt.length
              ? uiText(
                  '其中 {0} 段还没有提示词，会按所选视频方案逐段编写，写好一段提交一段。',
                  oneClick.needsPrompt.length,
                )
              : undefined
          }
          busy={busy}
          onClose={() => setBatchOpen(false)}
          onSubmit={(choice) => void generateOneClick(choice)}
        />
      )}
      {historySegment && run && (
        <HistoryDrawer
          workspace={workspace}
          segment={historySegment}
          busy={busy}
          run={run}
          refresh={refresh}
          onClose={() => {
            setHistorySegment(undefined);
            void action('refresh', reload);
          }}
          onAdopt={() => void action('refresh', reload)}
          onRestore={() => void action('refresh', reload)}
        />
      )}
      {zoom && (
        <Modal title={zoom.title} wide onClose={() => setZoom(undefined)}>
          <ImageViewer src={mediaUrl(zoom.fileId)} />
        </Modal>
      )}
      {supplementOpen && (
        <Modal
          title={uiText('补充本集素材')}
          wide
          onClose={() =>
            supplementGuard.current ? supplementGuard.current(closeSupplement) : closeSupplement()
          }
        >
          <EpisodeAssetsWorkbench
            workspace={workspace}
            settings={settings}
            refresh={refresh}
            onStage={closeSupplement}
            onDirtyChange={setSupplementDirty}
            setGuard={(guard) => {
              supplementGuard.current = guard;
            }}
          />
        </Modal>
      )}
      {copyOpen && current && (
        <ShotCopyDialog
          videoId={workspace.video.id}
          shotTitle={current.title || '未命名分镜段'}
          onCopy={copyCurrent}
          onClose={() => setCopyOpen(false)}
        />
      )}
      {settingsOpen && settings && (
        <VideoSettingsDialog
          video={workspace.video}
          project={workspace.project}
          settings={settings}
          onDirtyChange={setSettingsDirty}
          onSaved={async () => {
            await refresh();
            if (!dirty) await reload();
          }}
          onClose={() => {
            setSettingsOpen(false);
            setSettingsDirty(false);
          }}
        />
      )}
    </div>
  );
}
