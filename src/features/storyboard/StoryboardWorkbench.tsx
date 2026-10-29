/**
 * 分镜与生成：把脚本拆成分镜段，为每段确定内容、参考素材和生成方式，并在同一处生成视频。
 *
 * 一个分镜段对应一次视频生成（ADR-0002）。左栏为分镜段列表，中栏编辑分镜段内容，
 * 右栏以标签页切换视频与可选的分镜图。分镜段保存后由服务端同步视频段落；
 * 本组件负责分镜草稿、各段最终提示词的草稿、保存和离开确认，各栏展示由子组件负责。
 */
import React, { useEffect, useRef, useState } from 'react';
import {
  ChevronRight,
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
import { VideoTemplateDialog } from '../prompts/VideoTemplateDialog';
import { GenerationDialog, type GenerationChoice } from '../jobs/GenerationDialog';
import { HistoryDrawer } from '../history/HistoryDrawer';
import { EpisodeAssetsWorkbench } from './EpisodeAssetsWorkbench';
import type { BoardShot } from './types';
import { shotWithReferences } from './board-view';
import {
  activeSegmentJob,
  boardSegments,
  durationIssue,
  pendingGenerationSegments,
  shotProductionStatus,
} from './board-production';
import { resolveShotMode, workflowSupportsReference } from './shot-mode';
import { ShotRail } from './ShotRail';
import { ShotContentPanel } from './ShotContentPanel';
import { ShotReferencePicker } from './ShotReferencePicker';
import { ShotProductionPanel, type ProductionTab } from './ShotProductionPanel';
import { StoryboardImagePanel } from './StoryboardImagePanel';
import { StoryboardVideoPanel } from './StoryboardVideoPanel';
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
type PromptDrafts = Record<string, PromptPair>;

const PRODUCTION_COLLAPSED_KEY = 'storyboard-production-collapsed';
const PRODUCTION_TAB_KEY = 'storyboard-production-tab';

/** 比较是否有未保存修改时忽略服务端派生和版本字段。 */
function editableContent(shots: BoardShot[]) {
  return JSON.stringify(
    shots.map(
      ({ revision, updatedAt, createdAt, imageNeedsReview, missingAssetNames, ...editable }) =>
        editable,
    ),
  );
}

/** 后台结果只更新未被本地再次编辑的字段，避免覆盖其他分镜段的草稿。 */
function mergeShotDrafts(fresh: BoardShot[], base: BoardShot[], local: BoardShot[]): BoardShot[] {
  const baseById = new Map(base.map((shot) => [shot.id, shot]));
  const freshById = new Map(fresh.map((shot) => [shot.id, shot]));
  const localById = new Map(local.map((shot) => [shot.id, shot]));
  const localOrder = local.map((shot) => shot.id);
  const baseOrder = base.map((shot) => shot.id);
  const ordered =
    JSON.stringify(localOrder) === JSON.stringify(baseOrder)
      ? fresh.map((shot) => shot.id)
      : [
          ...localOrder,
          ...fresh
            .filter((shot) => !baseById.has(shot.id) && !localById.has(shot.id))
            .map((shot) => shot.id),
        ];
  const editableKeys = [
    'title',
    'description',
    'motionIntent',
    'seconds',
    'referenceVersionIds',
    'assetNames',
    'imagePrompt',
    'generationMode',
    'active',
  ] as const;
  return ordered
    .flatMap((id) => {
      const current = localById.get(id);
      const previous = baseById.get(id);
      const remote = freshById.get(id);
      if (!current) return previous ? [] : remote ? [remote] : [];
      if (!previous || !remote) return [current];
      const merged = { ...remote };
      for (const key of editableKeys) {
        if (JSON.stringify(current[key]) !== JSON.stringify(previous[key])) {
          if (
            JSON.stringify(remote[key]) !== JSON.stringify(previous[key]) &&
            JSON.stringify(remote[key]) !== JSON.stringify(current[key])
          )
            throw new Error('分镜内容已在其他操作中修改，请先核对当前草稿。');
          Object.assign(merged, { [key]: current[key] });
        }
      }
      return [merged];
    })
    .map((shot, order) => ({ ...shot, order }));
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
  const [historyPart, setHistoryPart] = useState({ shotId: '', index: 0 });
  const [productionTab, setProductionTab] = useState<ProductionTab>(() =>
    readPreference(PRODUCTION_TAB_KEY) === 'image' ? 'image' : 'video',
  );
  const [generationChoices, setGenerationChoices] = useState<
    Partial<Record<Mode, VideoGenerationTarget>>
  >({});
  const [serviceId, setServiceId] = useState<string>();
  const [pending, setPending] = useState('');
  const [shotPending, setShotPending] = useState<Record<string, string>>({});
  const [zoomFileId, setZoomFileId] = useState<string>();
  const [referencePickerOpen, setReferencePickerOpen] = useState(false);
  const [batchOpen, setBatchOpen] = useState(false);
  const [historySegment, setHistorySegment] = useState<Segment>();
  const [supplementOpen, setSupplementOpen] = useState(false);
  const [supplementDirty, setSupplementDirty] = useState(false);
  const [settingsOpen, setSettingsOpen] = useState(false);
  const [settingsDirty, setSettingsDirty] = useState(false);
  const [template, setTemplate] = useState<'storyboard' | 'storyboardImage'>();
  const [templateDirty, setTemplateDirty] = useState(false);
  const imageGeneration = useImageGenerationTarget(workspace.project, settings);
  const live = useRef(true);
  const locked = useRef(false);
  const shotLocks = useRef(new Map<string, string>());
  const promptRequests = useRef(new Map<string, string>());
  const cancelledPrompts = useRef(new Set<string>());
  const savedShotsRef = useRef<BoardShot[] | null>(null);
  const syncQueue = useRef<Promise<unknown>>(Promise.resolve());
  const selectedIdRef = useRef(selectedId);
  selectedIdRef.current = selectedId;
  const revision = useRef(workspace.video.revision);
  const draftRef = useRef(shots);
  const promptDraftRef = useRef(promptDrafts);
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
  const anyDirty = dirty || supplementDirty || settingsDirty || templateDirty;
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
  const pendingSegments = pendingGenerationSegments(productionWorkspace);
  const adoptedCount = shots.filter(
    (shot) => shotProductionStatus(productionWorkspace, shot.id) === '已采用',
  ).length;
  const imageJobs = workspace.jobs.filter(
    (job) => !!current?.imageAssetId && job.assetId === current.imageAssetId,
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
    return () => {
      live.current = false;
    };
  }, [workspace.video.id]);

  useEffect(() => {
    onDirtyChange(anyDirty);
    setGuard(async (next) => {
      if (locked.current || shotLocks.current.size) {
        toast.info('操作进行中，请稍候。');
        return;
      }
      if (!anyDirty || (await confirmAction('分镜有未保存修改，放弃修改并离开？'))) next();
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
        if (JSON.stringify(remaining[segmentId]) === JSON.stringify(prompts))
          delete remaining[segmentId];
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
      if (
        live.current &&
        (reason instanceof Error ? reason.message : String(reason)) !== '已取消编写。'
      )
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
      if (
        live.current &&
        (reason instanceof Error ? reason.message : String(reason)) !== '已取消编写。'
      )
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
            if (JSON.stringify(segment.prompts) !== JSON.stringify(prompts))
              await unwrap(window.studio.segments.save({ ...segment, prompts }));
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
    const next = { ...promptDraftRef.current, [segment.id]: prompts };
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
    const now = new Date().toISOString();
    const shot: BoardShot = {
      id: crypto.randomUUID(),
      videoId: workspace.video.id,
      revision: 0,
      createdAt: now,
      updatedAt: now,
      order: shots.length,
      title: `分镜段 ${shots.length + 1}`,
      description: '',
      motionIntent: '',
      seconds: 5,
      referenceVersionIds: [],
      imagePrompt: { zh: '', en: '' },
      active: true,
    };
    updateShots((rows) => [...rows, shot]);
    selectShot(shot.id);
  }

  async function removeCurrent() {
    if (!current || shotLocks.current.size) return;
    if (!(await confirmAction('将当前分镜段移出分镜？已有图片和视频会保留在历史中。'))) return;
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

  /** 只在尚无配置时预选兼容方案；已有绑定失效时由用户重新选择。 */
  function generationFor(mode: Mode) {
    return resolveSelectableVideoGenerationTarget(
      workspace.video,
      workspace.project,
      settings ?? { workflows: [] },
      generationChoices[mode],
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
    return shotAction(current!.id, 'image', () => shotOperation('generateImage'));
  }

  function adoptImage(versionId: string) {
    return shotAction(current!.id, 'adopt', async () => {
      await shotOperation('adopt', versionId);
      // 采用分镜图后通常接着生成视频。
      if (selectedIdRef.current === current?.id) setProductionTab('video');
    });
  }

  /** 上一分镜段已采用视频时，提取其尾帧作为本段分镜图。 */
  function useTailFrame() {
    if (!current) return;
    const shotId = current.id;
    return shotAction(current!.id, 'tail-frame', async () => {
      const saved = await save();
      await unwrap(
        window.studio.storyboard.useTailFrame({
          videoId: workspace.video.id,
          shotId,
          expectedRevision: saved.video.revision,
        }),
      );
      await reload();
      if (selectedIdRef.current === shotId) setProductionTab('video');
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
          !(await confirmAction('重新编写将替换本段的最终提示词，继续？'))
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

  async function cancelPrompt(shotId: string) {
    const requestId = promptRequests.current.get(shotId);
    if (!requestId || !(await confirmAction('确定取消当前提示词编写？'))) return;
    if (promptRequests.current.get(shotId) !== requestId) return;
    cancelledPrompts.current.add(requestId);
    await unwrap(window.studio.authoring.cancel({ requestId }));
    toast.info('已取消编写。');
  }

  function writeImagePrompt(shotId: string) {
    if (locked.current || shotLocks.current.has(shotId)) return;
    const requestId = crypto.randomUUID();
    promptRequests.current.set(shotId, requestId);
    return shotAction(shotId, 'prompt', async () => {
      try {
        await shotOperation('generatePrompt', undefined, requestId);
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
          !(await confirmAction('本段生成方式已改变，请确认最终提示词已按当前方式核对。继续生成？'))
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
            serviceId,
            mode,
            videoGeneration: target,
            videoGenerations: { [mode]: target },
          }),
        );
        await reload();
        toast.success('已提交生成任务，完成后会显示在视频栏。', { duration: 3500 });
      },
    );
  }

  /** 批量生成：只提交已写好提示词、尚未生成过的段落。 */
  function generateBatch(choice: GenerationChoice) {
    return action('batch', async () => {
      await save();
      const latest = await unwrap(window.studio.videos.get({ videoId: workspace.video.id }));
      const segmentIds = pendingGenerationSegments(latest).map((segment) => segment.id);
      setBatchOpen(false);
      if (!segmentIds.length) {
        toast.info('没有需要生成的段落。');
        return;
      }
      await unwrap(
        window.studio.authoring.confirm({ videoId: workspace.video.id, stage: 'plan', segmentIds }),
      );
      await unwrap(
        window.studio.jobs.enqueue({ videoId: workspace.video.id, segmentIds, ...choice }),
      );
      await reload();
      toast.success(`已提交 ${segmentIds.length} 个段落的生成任务。`, { duration: 3500 });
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
          '重新规划将更新分镜段，内容未变的分镜段保留已生成的视频，其余需重新生成。继续？',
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
  const historyPartIndex = historyPart.shotId === current?.id ? historyPart.index : 0;
  const previousShot = currentIndex > 0 ? shots[currentIndex - 1] : undefined;
  const previousAdopted =
    !!previousShot && !!boardSegments(productionWorkspace, previousShot.id).at(-1)?.adoptedResultId;

  return (
    <div className="workbench storyboard-workbench">
      <div className="workbench-heading">
        <div>
          <h1>分镜与生成</h1>
          <p>
            {shots.length} 个分镜段 · {totalSeconds} 秒 · 已采用 {adoptedCount}/{shots.length} ·{' '}
            {dirty ? '有未保存修改' : '已保存'}
          </p>
        </div>
        <div className="top-actions">
          <Button
            disabled={globalBusy || !ready || !shots.length}
            onClick={() => setOverview(!overview)}
          >
            {overview ? <LayoutPanelLeft size={16} /> : <Grid2X2 size={16} />}
            {overview ? '编辑模式' : '总览'}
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
            视频设置
          </Button>
          <Button
            disabled={globalBusy || anyShotBusy || !ready}
            loading={pending === 'plan'}
            onClick={() => void planStoryboard()}
          >
            <Sparkles size={16} />
            {shots.length ? '重新规划' : '规划分镜'}
          </Button>
          <Button
            disabled={globalBusy || !dirty}
            loading={pending === 'save'}
            onClick={() => action('save', save)}
          >
            <Save size={16} />
            保存修改
          </Button>
          <Button
            disabled={globalBusy || anyShotBusy || !pendingSegments.length}
            loading={pending === 'batch'}
            title="提交已写好提示词、尚未生成过的段落"
            onClick={() => setBatchOpen(true)}
          >
            <Play size={16} />
            {pendingSegments.length ? `生成 ${pendingSegments.length} 个待生成段` : '批量生成'}
          </Button>
          <Button
            primary
            disabled={globalBusy || anyShotBusy || !shots.length}
            onClick={() => void continueToEditing()}
          >
            进入成片剪辑
            <ChevronRight size={16} />
          </Button>
        </div>
      </div>

      {!ready ? (
        <p>正在载入分镜…</p>
      ) : !shots.length ? (
        <Empty
          title="把故事变成分镜段"
          description="根据脚本规划分镜段，每段确定画面、参考素材和生成方式后生成一段视频。"
        >
          <Button primary disabled={busy} onClick={addShot}>
            <Plus size={16} />
            手动添加分镜段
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
              onPickReferences={() => setReferencePickerOpen(true)}
              onSupplement={() => void openSupplement()}
            />
            <ShotProductionPanel
              workspace={productionWorkspace}
              shot={current}
              tab={productionTab}
              collapsed={productionCollapsed}
              onTabChange={(tab) => {
                setProductionTab(tab);
                setHistoryPart({ shotId: current.id, index: 0 });
              }}
              onToggle={() => setProductionCollapsed(!productionCollapsed)}
              historyDisabled={globalBusy || !!currentPending || !currentSegments.length}
              onHistory={() => {
                const segment =
                  currentSegments[Math.min(historyPartIndex, currentSegments.length - 1)];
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
                  serviceId={serviceId}
                  onPromptsChange={changePrompts}
                  onWritePrompt={(segment) =>
                    void (currentPending === 'write-prompt'
                      ? cancelPrompt(current.id)
                      : writePrompt(segment))
                  }
                  onTranslate={(segment, from) => void translatePrompt(segment, from)}
                  onGenerate={(segment, workflow) => void generateSegment(segment, workflow)}
                  onAdopt={(segment, resultId) => void adoptVideo(segment, resultId)}
                  onPartChange={(index) => setHistoryPart({ shotId: current.id, index })}
                />
              }
              image={
                <StoryboardImagePanel
                  key={`image-${current.id}`}
                  workspace={workspace}
                  shot={current}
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
                  onChange={changeCurrent}
                  onGeneratePrompt={() =>
                    void (currentPending === 'prompt'
                      ? cancelPrompt(current.id)
                      : writeImagePrompt(current.id))
                  }
                  onGenerateImage={() => void generateOrRecoverImage()}
                  onAdopt={(versionId) => void adoptImage(versionId)}
                  onClearAdoption={() =>
                    void shotAction(current.id, 'clear', () => shotOperation('clearAdoption'))
                  }
                  onImport={() => void importImage()}
                  onUseTailFrame={
                    previousAdopted && currentSegments.length
                      ? () => void useTailFrame()
                      : undefined
                  }
                  onZoom={setZoomFileId}
                />
              }
            />
          </div>
        )
      )}

      {referencePickerOpen && current && (
        <ShotReferencePicker
          workspace={workspace}
          shot={current}
          onToggle={toggleReference}
          onSupplement={() => void openSupplement()}
          onClose={() => setReferencePickerOpen(false)}
        />
      )}
      {batchOpen && (
        <GenerationDialog
          workspace={{ ...workspace, segments: pendingSegments }}
          settings={settings}
          scope="batch"
          initialServiceId={serviceId}
          busy={busy}
          onClose={() => setBatchOpen(false)}
          onSubmit={(choice) => void generateBatch(choice)}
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
      {zoomFileId && (
        <Modal title="分镜图片预览" wide onClose={() => setZoomFileId(undefined)}>
          <ImageViewer src={mediaUrl(zoomFileId)} />
        </Modal>
      )}
      {supplementOpen && (
        <Modal
          title="补充本集素材"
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
      {settingsOpen && settings && (
        <VideoSettingsDialog
          video={workspace.video}
          project={workspace.project}
          settings={settings}
          executionSelection={
            current
              ? {
                  mode: modeOf(current),
                  videoGeneration: generationChoices[modeOf(current)],
                  serviceId,
                  onGenerationChange: (target) =>
                    setGenerationChoices((choices) => ({
                      ...choices,
                      [modeOf(current)]: target,
                    })),
                  onServiceChange: setServiceId,
                }
              : undefined
          }
          onDirtyChange={setSettingsDirty}
          onSaved={async () => {
            await refresh();
            if (!dirty) await reload();
          }}
          onClose={() => {
            setSettingsOpen(false);
            setSettingsDirty(false);
          }}
          templateActions={(['storyboard', 'storyboardImage'] as const).map((operation) => ({
            label: {
              storyboard: '编辑分镜规划模板',
              storyboardImage: '编辑分镜图片模板',
            }[operation],
            onClick: () => {
              setSettingsOpen(false);
              setTemplate(operation);
            },
          }))}
        />
      )}
      {template && (
        <VideoTemplateDialog
          videoId={workspace.video.id}
          operation={template}
          shotId={current?.id}
          segmentId={currentSegments[0]?.id}
          onDirtyChange={setTemplateDirty}
          onClose={() => {
            setTemplate(undefined);
            setTemplateDirty(false);
            void action('refresh', reload);
          }}
        />
      )}
    </div>
  );
}
