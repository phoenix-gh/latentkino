/**
 * 纯 AI 全绘制多平台封面与发布工作台：
 * - 左侧以大号「封面生图提示词」编辑框为核心（对齐图片生成工具：支持 @ 引用项目素材/上传参考图/示例封面、底部一体化工具栏与模型切换），顶部一行快速点选或编辑封面设计预设；
 * - 右侧：5 平台切换（YouTube / B 站 / 视频号 / 小红书 / 抖音）+ 完整无裁切的成品大图预览 + 版本切换 + 平台专属字数校验文案。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useMemo, useRef, useState } from 'react';
import { Check, Copy, Download, Eye, EyeOff, LayoutTemplate, Redo2, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  PUBLISH_VIDEO_LABEL,
  type ImageGenerationTarget,
  type ReferenceImage,
  type Settings,
  type Video,
  type Workspace,
} from '../../shared/domain';
import {
  COVER_PLATFORM_IDS,
  COVER_PLATFORMS,
  coverPlatformFileName,
  coverPublishTexts,
  defaultCoverTemplate,
  defaultPresetIdForPlatform,
  emptyVideoCover,
  MAIN_PUBLISH_LANGUAGE,
  patchPlatformPlan,
  publishLanguageLabel,
  resolveCoverDesignPresets,
  resolvePlatformPlan,
  type CoverAspectRatio,
  type CoverDesignPreset,
  type CoverPlatformId,
  type CoverPlatformPlan,
  type CoverTemplate,
  type PublishText,
  type VideoCover,
} from '../../shared/cover';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { Button, unwrap } from '../../renderer/ui';
import { confirmAction } from '../../renderer/dialogs';
import { readEditingPreference, writeEditingPreference } from '../../renderer/editing-session';
import { removeReferenceMention } from '../assets/reference-description';
import { CoverAiDesignDialog } from './CoverAiDesignDialog';
import { CoverPreviewStage } from './CoverPreviewStage';
import { CoverReferencePicker } from './CoverReferencePicker';
import { CoverTemplatePanel } from './CoverTemplatePanel';
import { resolveCoverReferences, type CoverReferenceItem } from './cover-references';
import {
  MAX_COVER_ASSET_REFERENCES,
  planAssetVersionIds,
  planWithAiDesign,
  platformAdoptedFileId,
} from './platform-cover-rules';
import { EditHistory } from './edit-history';
import { PlatformDesignPanel } from './PlatformDesignPanel';
import { PlatformPublishPanel } from './PlatformPublishPanel';
import './cover.css';

const SAVE_DELAY_MS = 800;
const MAX_COVER_UPLOAD_REFERENCES = 12;
const EMPTY_PUBLISH_TEXT: PublishText = { title: '', description: '' };

export interface CoverWorkbenchProps {
  workspace: Workspace;
  settings?: Settings;
  refresh: () => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
  setGuard: (fn: ((next: () => void) => void) | null) => void;
}

type CoverPlatformEdits = Omit<
  CoverPlatformPlan,
  'assetId' | 'backgroundVersionId' | 'adoptedFileId' | 'adoptedFileIdsByRatio'
>;

type CoverEdits = Pick<
  VideoCover,
  | 'scene'
  | 'scenesByLayout'
  | 'characterNames'
  | 'headlines'
  | 'headline'
  | 'layout'
  | 'publishLanguages'
  | 'publishTexts'
> & {
  platforms?: Partial<Record<CoverPlatformId, CoverPlatformEdits>>;
};

function stripPlatformServerFields(platforms: VideoCover['platforms']): CoverEdits['platforms'] {
  if (!platforms) return undefined;
  const cleaned: Partial<Record<CoverPlatformId, CoverPlatformEdits>> = {};
  for (const id of COVER_PLATFORM_IDS) {
    const plan = platforms[id];
    if (!plan) continue;
    const {
      assetId: _a,
      backgroundVersionId: _b,
      adoptedFileId: _c,
      adoptedFileIdsByRatio: _d,
      ...rest
    } = plan;
    cleaned[id] = rest;
  }
  return Object.keys(cleaned).length ? cleaned : undefined;
}

function mergePlatformServerFields(
  local: VideoCover['platforms'],
  server: VideoCover['platforms'],
): VideoCover['platforms'] {
  if (!local && !server) return undefined;
  const merged: Partial<Record<CoverPlatformId, CoverPlatformPlan>> = {};
  for (const id of COVER_PLATFORM_IDS) {
    const localPlan = local?.[id];
    const serverPlan = server?.[id];
    if (!localPlan && !serverPlan) continue;
    if (localPlan) {
      merged[id] = serverPlan
        ? {
            ...localPlan,
            assetId: serverPlan.assetId,
            backgroundVersionId: serverPlan.backgroundVersionId,
            adoptedFileId: serverPlan.adoptedFileId,
            adoptedFileIdsByRatio: serverPlan.adoptedFileIdsByRatio,
          }
        : localPlan;
    } else if (serverPlan) {
      merged[id] = serverPlan;
    }
  }
  return Object.keys(merged).length ? merged : undefined;
}

/**
 * 撤销/重做恢复平台编辑内容时，保留当前服务端生成的图片与采用状态：
 * - 历史快照中存在某平台方案时，覆盖编辑字段并沿用当前服务端图片状态；
 * - 历史快照中某平台尚未编辑过时，若当前也没有服务端图片状态则移除该平台键（确保首次编辑可完整撤销），
 *   若已有服务端图片状态则回退到空白基线方案并保留图片字段。
 */
function restorePlatformEdits(
  baseWithoutPlatforms: VideoCover,
  editsPlatforms: CoverEdits['platforms'],
  currentPlatforms: VideoCover['platforms'],
): VideoCover['platforms'] {
  if (!editsPlatforms && !currentPlatforms) return undefined;
  const restored: Partial<Record<CoverPlatformId, CoverPlatformPlan>> = {};
  for (const id of COVER_PLATFORM_IDS) {
    const editedPlan = editsPlatforms?.[id];
    const currentPlan = currentPlatforms?.[id];
    if (editedPlan) {
      restored[id] = {
        ...editedPlan,
        assetId: currentPlan?.assetId,
        backgroundVersionId: currentPlan?.backgroundVersionId,
        adoptedFileId: currentPlan?.adoptedFileId,
        adoptedFileIdsByRatio: currentPlan?.adoptedFileIdsByRatio,
      };
      continue;
    }
    if (
      currentPlan &&
      (currentPlan.assetId ||
        currentPlan.backgroundVersionId ||
        currentPlan.adoptedFileId ||
        currentPlan.adoptedFileIdsByRatio)
    ) {
      const baseline = resolvePlatformPlan(baseWithoutPlatforms, id).plan;
      restored[id] = {
        ...baseline,
        assetId: currentPlan.assetId,
        backgroundVersionId: currentPlan.backgroundVersionId,
        adoptedFileId: currentPlan.adoptedFileId,
        adoptedFileIdsByRatio: currentPlan.adoptedFileIdsByRatio,
      };
    }
  }
  return Object.keys(restored).length ? restored : undefined;
}

function coverEdits(cover: VideoCover): CoverEdits {
  return {
    scene: cover.scene,
    scenesByLayout: cover.scenesByLayout,
    characterNames: cover.characterNames,
    headlines: cover.headlines,
    headline: cover.headline,
    layout: cover.layout,
    platforms: stripPlatformServerFields(cover.platforms),
    publishLanguages: cover.publishLanguages,
    publishTexts: cover.publishTexts,
  };
}

function editedFields(cover: VideoCover) {
  return JSON.stringify(coverEdits(cover));
}

function errorText(reason: unknown) {
  return reason instanceof Error ? reason.message : String(reason);
}

const COVER_PLATFORM_PREFERENCE_KEY = 'cover-selected-platform';

/** 记住上次查看的发布渠道，切换视频或重新打开应用后保持在同一渠道。 */
function readPreferredCoverPlatform(): CoverPlatformId {
  const saved = readEditingPreference(COVER_PLATFORM_PREFERENCE_KEY);
  return COVER_PLATFORM_IDS.includes(saved as CoverPlatformId)
    ? (saved as CoverPlatformId)
    : 'youtube';
}

function isTextInput(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    !!target.closest('input, textarea, select, [contenteditable="true"]')
  );
}

export function CoverWorkbench(props: CoverWorkbenchProps) {
  const { workspace, refresh, onDirtyChange, setGuard } = props;
  const { project, video } = workspace;

  const [template, setTemplate] = useState<CoverTemplate>(
    () => project.coverTemplate ?? defaultCoverTemplate(project.name),
  );
  const [cover, setCover] = useState<VideoCover>(
    () =>
      video.cover ??
      emptyVideoCover(project.coverTemplate ?? defaultCoverTemplate(project.name), video.title),
  );
  const [settings, setSettings] = useState<Settings | undefined>(props.settings);
  const [imageTarget, setImageTarget] = useState<ImageGenerationTarget | undefined>();
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState('');
  const [platform, setPlatform] = useState<CoverPlatformId>(readPreferredCoverPlatform);
  useEffect(() => {
    writeEditingPreference(COVER_PLATFORM_PREFERENCE_KEY, platform);
  }, [platform]);
  const [showSafeZones, setShowSafeZones] = useState(false);
  const [templateOpen, setTemplateOpen] = useState(false);
  const [assetPickerOpen, setAssetPickerOpen] = useState(false);
  const [designDialogOpen, setDesignDialogOpen] = useState(false);
  const [publishLanguage, setPublishLanguage] = useState(MAIN_PUBLISH_LANGUAGE);
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });

  const revision = useRef(video.revision);
  const projectRevision = useRef(project.revision);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latestCover = useRef(cover);
  const savedEdits = useRef(editedFields(cover));
  const history = useRef(new EditHistory<CoverEdits>());
  const commitCounter = useRef(0);
  const seenVersions = useRef<{ assetId?: string; count: number; lastId?: string }>({ count: 0 });

  // ---- 派生数据 ----

  const spec = COVER_PLATFORMS[platform];
  const { plan: rawPlan } = resolvePlatformPlan(cover, platform);
  const aspectRatio: CoverAspectRatio = spec.aspectRatios.includes(rawPlan.aspectRatio)
    ? rawPlan.aspectRatio
    : spec.defaultAspectRatio;
  const activePlan: CoverPlatformPlan =
    rawPlan.aspectRatio === aspectRatio ? rawPlan : { ...rawPlan, aspectRatio };
  const presets = useMemo(() => resolveCoverDesignPresets(template), [template]);
  const activePresetId = activePlan.presetId ?? defaultPresetIdForPlatform(platform);
  const activePreset = presets.find((item) => item.id === activePresetId) ?? presets[0];
  const promptValue = activePlan.imagePrompt ?? activePlan.scene ?? '';
  const references = resolveCoverReferences(workspace, template, activePlan);

  const activeAssetId =
    activePlan.assetId ??
    (platform === 'youtube'
      ? cover.assetId
      : platform === 'wechat'
        ? cover.portraitAssetId
        : undefined);
  const versions = workspace.assetVersions.filter(
    (version) => !!activeAssetId && version.assetId === activeAssetId,
  );
  const chosenVersion =
    versions.find((version) => version.id === activePlan.backgroundVersionId) ?? versions.at(-1);
  const activeCoverFileId = chosenVersion?.fileId;
  const activeAdoptedFileId = platformAdoptedFileId(cover, platform, activePlan.aspectRatio);
  const isCurrentAdopted = !!activeCoverFileId && activeCoverFileId === activeAdoptedFileId;

  const coverJobs = workspace.jobs.filter(
    (job) => !!activeAssetId && job.assetId === activeAssetId,
  );
  const activeJob = coverJobs.find((job) => isJobFollowUpActive(job));
  const failedJob = coverJobs.at(-1)?.status === 'failed' ? coverJobs.at(-1) : undefined;
  const busy = !!pending;

  // ---- 副作用 ----

  useEffect(() => {
    let alive = true;
    async function loadSettings() {
      try {
        const loaded = await unwrap(window.studio.settings.list());
        if (alive) setSettings(loaded);
      } catch {
        // 读取模型清单失败时不阻断封面页，生图时仍可回退项目默认模型。
      }
    }
    void loadSettings();
    const unsubscribe = window.studio.subscribe((event) => {
      if (['settings.updated', 'workflow.inspected', 'cloud.updated'].includes(event.type)) {
        void loadSettings();
      }
    });
    return () => {
      alive = false;
      unsubscribe();
    };
  }, []);

  useEffect(() => {
    if (video.revision <= revision.current) return;
    revision.current = video.revision;
    const server = video.cover ?? emptyVideoCover(template, video.title);
    if (editedFields(latestCover.current) === savedEdits.current) {
      savedEdits.current = editedFields(server);
      applyLocal(server);
    } else {
      applyServerFields(server);
    }
  }, [video.revision]);

  useEffect(() => {
    if (project.revision === projectRevision.current) return;
    projectRevision.current = project.revision;
    setTemplate(project.coverTemplate ?? defaultCoverTemplate(project.name));
  }, [project.revision]);

  useEffect(() => {
    onDirtyChange(dirty);
    setGuard((next) => {
      flushSave().then(next, async () => {
        if (await confirmAction(uiText('发布视频页的修改没有保存成功。放弃修改并离开？'))) next();
      });
    });
    return () => {
      onDirtyChange(false);
      setGuard(null);
    };
  }, [dirty]);

  useEffect(() => () => clearTimeout(saveTimer.current), []);

  // 同平台封面新生成一版后，若此前停留在旧历史版本，自动切到刚生成的最新封面。
  useEffect(() => {
    const lastVersion = versions.at(-1);
    const previous = seenVersions.current;
    const grewOnSameAsset =
      !!activeAssetId &&
      previous.assetId === activeAssetId &&
      versions.length > previous.count &&
      !!lastVersion &&
      lastVersion.id !== previous.lastId;
    seenVersions.current = {
      assetId: activeAssetId,
      count: versions.length,
      lastId: lastVersion?.id,
    };
    if (
      grewOnSameAsset &&
      lastVersion &&
      activePlan.backgroundVersionId &&
      activePlan.backgroundVersionId !== lastVersion.id
    ) {
      void pickCoverVersion(lastVersion.id);
    }
  }, [activeAssetId, versions.length, versions.at(-1)?.id]);

  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (templateOpen || assetPickerOpen || designDialogOpen || isTextInput(event.target)) return;
      const command = event.ctrlKey || event.metaKey;
      if (!command || event.altKey) return;
      const key = event.key.toLowerCase();
      if (key === 'z' && !event.shiftKey) undo();
      else if ((key === 'z' && event.shiftKey) || key === 'y') redo();
      else return;
      event.preventDefault();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  });

  // ---- 状态写入与持久化 ----

  function currentPlan(): CoverPlatformPlan {
    const resolved = resolvePlatformPlan(latestCover.current, platform).plan;
    const ratio = spec.aspectRatios.includes(resolved.aspectRatio)
      ? resolved.aspectRatio
      : spec.defaultAspectRatio;
    return resolved.aspectRatio === ratio ? resolved : { ...resolved, aspectRatio: ratio };
  }

  function updateRoot(patch: Partial<VideoCover>, group = Object.keys(patch).sort().join(',')) {
    history.current.record(coverEdits(latestCover.current), group, Date.now());
    syncHistory();
    write({ ...latestCover.current, ...patch });
  }

  function updatePlan(
    patch: Partial<CoverPlatformPlan>,
    group = Object.keys(patch).sort().join(','),
  ) {
    history.current.record(coverEdits(latestCover.current), `${platform}-${group}`, Date.now());
    syncHistory();
    const basePlan = currentPlan();
    write(patchPlatformPlan(latestCover.current, platform, { ...basePlan, ...patch }));
  }

  function stepPlan(patch: Partial<CoverPlatformPlan>) {
    commitCounter.current += 1;
    history.current.breakGroup();
    updatePlan(patch, `step-${commitCounter.current}`);
    history.current.breakGroup();
  }

  function syncHistory() {
    setHistoryState({ canUndo: history.current.canUndo, canRedo: history.current.canRedo });
  }

  function restore(edits: CoverEdits | undefined) {
    syncHistory();
    if (!edits) return;
    const current = latestCover.current;
    const baseWithoutPlatforms: VideoCover = {
      ...current,
      ...edits,
      platforms: undefined,
    };
    write({
      ...baseWithoutPlatforms,
      platforms: restorePlatformEdits(baseWithoutPlatforms, edits.platforms, current.platforms),
    });
  }

  function undo() {
    restore(history.current.undo(coverEdits(latestCover.current)));
  }

  function redo() {
    restore(history.current.redo(coverEdits(latestCover.current)));
  }

  function write(next: VideoCover) {
    latestCover.current = next;
    setCover(next);
    setDirty(true);
    clearTimeout(saveTimer.current);
    saveTimer.current = setTimeout(() => void flushSave().catch(() => {}), SAVE_DELAY_MS);
  }

  function applyLocal(next: VideoCover) {
    latestCover.current = next;
    setCover(next);
  }

  function applyServerFields(server: VideoCover | undefined) {
    applyLocal({
      ...latestCover.current,
      assetId: server?.assetId,
      backgroundVersionId: server?.backgroundVersionId,
      portraitAssetId: server?.portraitAssetId,
      portraitBackgroundVersionId: server?.portraitBackgroundVersionId,
      adoptedFileId: server?.adoptedFileId,
      platforms: mergePlatformServerFields(latestCover.current.platforms, server?.platforms),
    });
  }

  function acceptServerVideo(saved: Video) {
    revision.current = saved.revision;
    applyServerFields(saved.cover);
  }

  async function flushSave() {
    clearTimeout(saveTimer.current);
    const edits = editedFields(latestCover.current);
    if (edits === savedEdits.current) {
      setDirty(false);
      return;
    }
    try {
      const current = latestCover.current;
      let result = await window.studio.covers.save({
        videoId: video.id,
        expectedRevision: revision.current,
        cover: current,
      });
      if (!result.ok && result.error.code === 'REVISION_CONFLICT') {
        const latest = await unwrap(window.studio.videos.get({ videoId: video.id }));
        acceptServerVideo(latest.video);
        result = await window.studio.covers.save({
          videoId: video.id,
          expectedRevision: revision.current,
          cover: latestCover.current,
        });
      }
      const saved = await unwrap(Promise.resolve(result));
      acceptServerVideo(saved);
      savedEdits.current = edits;
      if (editedFields(latestCover.current) === edits) setDirty(false);
    } catch (reason) {
      toast.error(uiText('保存封面失败：{0}', errorText(reason)));
      throw reason;
    }
  }

  async function runAction(name: string, action: () => Promise<void>) {
    setPending(name);
    try {
      await flushSave();
      await action();
    } catch (reason) {
      toast.error(errorText(reason));
    } finally {
      setPending('');
    }
  }

  // ---- 参考素材管理（对齐图片生成工具） ----

  function currentAssetVersionIds(plan: CoverPlatformPlan): string[] {
    return planAssetVersionIds(workspace, plan);
  }

  function addAssetReferences(versionIds: string[]) {
    setAssetPickerOpen(false);
    const basePlan = currentPlan();
    const existing = currentAssetVersionIds(basePlan);
    const additions = versionIds.filter((id) => !existing.includes(id));
    if (!additions.length) return;
    const remainingSlots = Math.max(0, MAX_COVER_ASSET_REFERENCES - existing.length);
    const accepted = additions.slice(0, remainingSlots);
    if (accepted.length < additions.length) {
      toast.warning(uiText('参考素材最多添加 {0} 项。', MAX_COVER_ASSET_REFERENCES));
    }
    if (!accepted.length) return;
    const nextIds = [...existing, ...accepted];
    const nextCharacterNames = nextIds
      .map((id) => {
        const version = workspace.assetVersions.find((item) => item.id === id);
        const asset = version
          ? workspace.assets.find(
              (item) => item.id === version.assetId && item.type === 'character',
            )
          : undefined;
        return asset?.name.trim();
      })
      .filter((name): name is string => Boolean(name));
    stepPlan({
      referenceAssetVersionIds: nextIds,
      characterNames: [...new Set(nextCharacterNames)],
    });
  }

  function addUploadedReferences(images: ReferenceImage[]) {
    const basePlan = currentPlan();
    const existing = basePlan.referenceImages ?? [];
    const additions = images
      .filter((image) => !existing.some((item) => item.id === image.id))
      .map((image) => ({ id: image.id, fileId: image.fileId, name: image.name }));
    if (!additions.length) return;
    const remainingSlots = Math.max(0, MAX_COVER_UPLOAD_REFERENCES - existing.length);
    const accepted = additions.slice(0, remainingSlots);
    if (accepted.length < additions.length) {
      toast.warning(uiText('本地参考图最多添加 {0} 张。', MAX_COVER_UPLOAD_REFERENCES));
    }
    if (!accepted.length) return;
    const merged = [...existing, ...accepted];
    stepPlan({ referenceImages: merged });
  }

  function removeReference(item: CoverReferenceItem) {
    const basePlan = currentPlan();
    const currentPrompt = basePlan.imagePrompt ?? basePlan.scene ?? '';
    const nextPrompt = removeReferenceMention(currentPrompt, item.id);
    if (item.kind === 'asset') {
      const nextIds = currentAssetVersionIds(basePlan).filter((id) => id !== item.id);
      const nextCharacterNames = nextIds
        .map((id) => {
          const version = workspace.assetVersions.find((entry) => entry.id === id);
          const asset = version
            ? workspace.assets.find(
                (entry) => entry.id === version.assetId && entry.type === 'character',
              )
            : undefined;
          return asset?.name.trim();
        })
        .filter((name): name is string => Boolean(name));
      stepPlan({
        referenceAssetVersionIds: nextIds,
        characterNames: [...new Set(nextCharacterNames)],
        imagePrompt: nextPrompt,
      });
      return;
    }
    if (item.kind === 'upload') {
      stepPlan({
        referenceImages: (basePlan.referenceImages ?? []).filter((entry) => entry.id !== item.id),
        imagePrompt: nextPrompt,
      });
      return;
    }
    stepPlan({
      useSampleReference: false,
      imagePrompt: nextPrompt,
    });
  }

  // ---- 预设、AI 设计与绘图 ----

  function saveDesignPresets(
    nextPresets: CoverDesignPreset[],
    message: string,
    selectPresetId?: string,
  ) {
    return runAction('save-preset', async () => {
      const latestProjects = await unwrap(window.studio.projects.list());
      const currentProject = latestProjects.find((item) => item.id === project.id) ?? project;
      const latestTemplate = currentProject.coverTemplate ?? template;
      const nextTemplate: CoverTemplate = {
        ...latestTemplate,
        designPresets: nextPresets,
      };
      await unwrap(
        window.studio.covers.saveTemplate({
          projectId: project.id,
          expectedRevision: currentProject.revision,
          template: nextTemplate,
        }),
      );
      if (selectPresetId) stepPlan({ presetId: selectPresetId });
      setTemplate(nextTemplate);
      if (selectPresetId) await flushSave();
      await refresh();
      toast.success(message);
    });
  }

  function switchAspectRatio(nextRatio: CoverAspectRatio) {
    if (nextRatio === aspectRatio) return;
    stepPlan({ aspectRatio: nextRatio });
    // 切换画幅时，如果目标画幅已有采用封面，自动把画布切到对应的历史版本，方便分别核对 16:9 与 4:3。
    const targetAdoptedFileId = platformAdoptedFileId(latestCover.current, platform, nextRatio);
    const matchedVersion = targetAdoptedFileId
      ? versions.find((item) => item.fileId === targetAdoptedFileId)
      : undefined;
    if (matchedVersion && matchedVersion.id !== chosenVersion?.id && !busy) {
      void pickCoverVersion(matchedVersion.id);
    }
  }

  function designPlatform(
    scope: 'all' | 'layout' | 'publish',
    presetPromptOverride?: string,
    presetIdOverride?: string,
  ) {
    return runAction(`design-${scope}`, async () => {
      const basePlan = currentPlan();
      const targetPresetId = presetIdOverride ?? activePreset.id;
      const targetPreset = presets.find((item) => item.id === targetPresetId) ?? activePreset;
      const design = await unwrap(
        window.studio.covers.designPlatform({
          videoId: video.id,
          platform,
          aspectRatio: basePlan.aspectRatio,
          presetId: targetPreset.id,
          presetPrompt: presetPromptOverride?.trim() || targetPreset.prompt,
        }),
      );
      // 套用规则与外部 agent 共用，见 platform-cover-rules。
      stepPlan(
        planWithAiDesign({
          workspace,
          template,
          plan: basePlan,
          design,
          scope,
          presetId: targetPreset.id,
        }),
      );
      await flushSave();
      if (scope === 'all') {
        toast.success(uiText('已为 {0} 生成封面提示词与合规文案。', uiText(spec.label)));
      } else if (scope === 'layout') {
        toast.success(uiText('已重新生成 {0} 封面生图提示词。', uiText(spec.label)));
      } else {
        toast.success(uiText('已生成 {0} 合规标题与简介。', uiText(spec.label)));
      }
    });
  }

  function startDesignFromDialog(input: { presetId?: string; presetPrompt: string }) {
    setDesignDialogOpen(false);
    void designPlatform('all', input.presetPrompt, input.presetId);
  }

  function generateCover(refineInstruction?: string) {
    const actionKey = refineInstruction ? 'refine' : 'image';
    return runAction(actionKey, async () => {
      const basePlan = currentPlan();
      await unwrap(
        window.studio.covers.generateImage({
          videoId: video.id,
          expectedRevision: revision.current,
          platform,
          aspectRatio: basePlan.aspectRatio,
          imageGeneration: imageTarget,
          useSampleReference: basePlan.useSampleReference ?? template.sampleFileIds.length > 0,
          ...(refineInstruction ? { refineInstruction, baseVersionId: chosenVersion?.id } : {}),
        }),
      );
      await refresh();
    });
  }

  function pickCoverVersion(versionId: string) {
    return runAction('pick', async () => {
      const saved: Video = await unwrap(
        window.studio.covers.pickBackground({
          videoId: video.id,
          expectedRevision: revision.current,
          versionId,
          platform,
          aspectRatio,
        }),
      );
      acceptServerVideo(saved);
    });
  }

  async function removeCoverVersion(version: { id: string; fileId: string }) {
    const isAdoptedVersion = !!activeAdoptedFileId && version.fileId === activeAdoptedFileId;
    const confirmed = await confirmAction(
      isAdoptedVersion
        ? uiText(
            '这张封面已被设为「{0}」最终封面，删除后将取消采用且无法恢复。',
            uiText(spec.label),
          )
        : uiText('删除这张历史封面？删除后无法恢复。'),
      {
        title: isAdoptedVersion ? uiText('删除已采用的封面') : uiText('删除历史封面'),
        confirmLabel: uiText('删除'),
      },
    );
    if (!confirmed) return;
    return runAction('remove-version', async () => {
      const saved: Video = await unwrap(
        window.studio.covers.removeVersion({
          videoId: video.id,
          expectedRevision: revision.current,
          versionId: version.id,
          platform,
        }),
      );
      acceptServerVideo(saved);
      await refresh();
      toast.success(uiText('已删除历史封面。'));
    });
  }

  // ---- 发布文案 ----

  function changePlatformPublishText(patch: {
    publishTitle?: string;
    publishDescription?: string;
  }) {
    updatePlan(patch, `publish-${Object.keys(patch).join(',')}`);
  }

  async function writeDescription() {
    const code = MAIN_PUBLISH_LANGUAGE;
    const label = publishLanguageLabel(code);
    const existing = coverPublishTexts(latestCover.current)[code];
    const hasContent = !!(existing?.title.trim() || existing?.description.trim());
    if (
      hasContent &&
      !(await confirmAction(
        uiText('重新生成会替换现在的{0}标题和简介（可撤销），继续吗？', uiText(label)),
      ))
    )
      return;
    return runAction('description', async () => {
      const result = await unwrap(
        window.studio.covers.writeDescription({ videoId: video.id, languages: [code] }),
      );
      updateRoot(
        { publishTexts: { ...coverPublishTexts(latestCover.current), ...result } },
        'write-description',
      );
      await flushSave();
      toast.success(uiText('已写好{0}标题和简介。', label));
    });
  }

  async function translateDescription(code: string) {
    const label = publishLanguageLabel(code);
    const existing = coverPublishTexts(latestCover.current)[code];
    const hasContent = !!(existing?.title.trim() || existing?.description.trim());
    if (
      hasContent &&
      !(await confirmAction(
        uiText('重新翻译会替换现在的{0}标题和简介（可撤销），继续吗？', uiText(label)),
      ))
    )
      return;
    return runAction('description', async () => {
      await flushSave();
      const result = await unwrap(
        window.studio.covers.translateDescription({ videoId: video.id, languages: [code] }),
      );
      updateRoot(
        { publishTexts: { ...coverPublishTexts(latestCover.current), ...result } },
        'write-description',
      );
      await flushSave();
      setPublishLanguage(code);
      toast.success(uiText('已翻译成{0}。', label));
    });
  }

  function changeMultiLanguageText(code: string, patch: Partial<PublishText>) {
    const texts = coverPublishTexts(latestCover.current);
    updateRoot(
      { publishTexts: { ...texts, [code]: { ...(texts[code] ?? EMPTY_PUBLISH_TEXT), ...patch } } },
      `publish-${code}-${Object.keys(patch).join(',')}`,
    );
  }

  async function copyText(text: string, label: string) {
    try {
      await navigator.clipboard.writeText(text);
      toast.success(uiText('已复制{0}', label));
    } catch (reason) {
      toast.error(uiText('复制失败：{0}', errorText(reason)));
    }
  }

  function copyPublishInfo() {
    const targetPlatform = platform;
    return runAction('copy-publish', async () => {
      const info =
        targetPlatform === 'youtube'
          ? await unwrap(window.studio.editing.youtubePublishInfo({ videoId: video.id }))
          : targetPlatform === 'bilibili'
            ? await unwrap(window.studio.editing.bilibiliPublishInfo({ videoId: video.id }))
            : targetPlatform === 'douyin'
              ? await unwrap(window.studio.editing.douyinPublishInfo({ videoId: video.id }))
              : await unwrap(window.studio.editing.wechatPublishInfo({ videoId: video.id }));
      await navigator.clipboard.writeText(JSON.stringify(info, null, 2));
      const messages = [
        targetPlatform === 'youtube'
          ? uiText('已复制 YouTube 发布 JSON。')
          : targetPlatform === 'bilibili'
            ? uiText('已复制 B 站发布 JSON。')
            : targetPlatform === 'douyin'
              ? uiText('已复制抖音发布 JSON。')
              : uiText('已复制视频号发布 JSON。'),
      ];
      if (!info.videoPath)
        messages.push(uiText('要带上成片路径，请先在「成片剪辑」导出当前版本。'));
      const hasCover = Boolean(info.coverPath || ('coverPath4x3' in info && info.coverPath4x3));
      if (!hasCover) messages.push(uiText('要带上封面路径，请先采用封面。'));
      toast.success(messages.join(' '));
    });
  }

  // ---- 采用与导出 ----

  function adopt() {
    if (!activeCoverFileId) return;
    return runAction('adopt', async () => {
      const saved: Video = await unwrap(
        window.studio.covers.adopt({
          videoId: video.id,
          expectedRevision: revision.current,
          fileId: activeCoverFileId,
          platform,
          aspectRatio: activePlan.aspectRatio,
        }),
      );
      acceptServerVideo(saved);
      toast.success(
        spec.aspectRatios.length > 1
          ? uiText('已采用 {0}（{1}）封面', uiText(spec.label), activePlan.aspectRatio)
          : uiText('已采用 {0} 封面', uiText(spec.label)),
      );
      await refresh();
    });
  }

  function exportCover() {
    if (!activeCoverFileId) return;
    return runAction('export', async () => {
      const result = await unwrap(
        window.studio.media.saveAs({
          fileId: activeCoverFileId,
          defaultName: coverPlatformFileName(video.title, platform, aspectRatio),
        }),
      );
      if (result) toast.success(uiText('已导出 {0} 封面。', uiText(spec.label)));
    });
  }

  // ---- 界面 ----

  return (
    <div className="workbench cover-workbench">
      <div className="workbench-heading">
        <div className="cover-heading-title">
          <h1>{uiText(PUBLISH_VIDEO_LABEL)}</h1>
          <p>
            {video.title} · {dirty ? uiText('保存中…') : uiText('已保存')}
            {activeAdoptedFileId ? uiText(' · 已采用') : ''}
          </p>
        </div>
        <div className="top-actions">
          <Button
            small
            aria-label={uiText('撤销封面修改')}
            title={uiText('撤销 Ctrl+Z')}
            disabled={!historyState.canUndo}
            onClick={undo}
          >
            <Undo2 size={15} />
          </Button>
          <Button
            small
            aria-label={uiText('重做封面修改')}
            title={uiText('重做 Ctrl+Shift+Z')}
            disabled={!historyState.canRedo}
            onClick={redo}
          >
            <Redo2 size={15} />
          </Button>
          <Button small disabled={busy} onClick={() => setTemplateOpen(true)}>
            <LayoutTemplate size={15} />
            {uiText('系列风格')}
          </Button>
          <Button
            small
            loading={pending === 'export'}
            disabled={busy || !activeCoverFileId}
            title={
              activeCoverFileId ? uiText('将当前预览封面另存为本地图片') : uiText('请先生成封面图')
            }
            onClick={() => void exportCover()}
          >
            <Download size={15} />
            {uiText('导出封面')}
          </Button>
          <Button
            small
            loading={pending === 'copy-publish'}
            disabled={busy}
            onClick={() => void copyPublishInfo()}
          >
            <Copy size={15} />
            {platform === 'youtube'
              ? uiText('复制 YouTube 发布 JSON')
              : platform === 'bilibili'
                ? uiText('复制 B 站发布 JSON')
                : platform === 'douyin'
                  ? uiText('复制抖音发布 JSON')
                  : uiText('复制视频号发布 JSON')}
          </Button>
        </div>
      </div>

      <div className="cover-editor">
        <aside className="cover-sidebar" aria-label={uiText('封面设计栏')}>
          <PlatformDesignPanel
            platform={platform}
            plan={activePlan}
            activePreset={activePreset}
            promptValue={promptValue}
            references={references}
            settings={settings}
            imageTarget={imageTarget}
            hasCoverImage={!!activeCoverFileId}
            busy={busy}
            pending={pending}
            generating={!!activeJob}
            generateError={failedJob?.error}
            onOpenDesignDialog={() => setDesignDialogOpen(true)}
            onChangeImageTarget={setImageTarget}
            onUpdatePlan={updatePlan}
            onOpenReferencePicker={() => setAssetPickerOpen(true)}
            onRemoveReference={removeReference}
            onGenerateImage={() => void generateCover()}
            onRefineImage={(instruction) => void generateCover(instruction)}
          />
        </aside>

        <section className="cover-center" aria-label={uiText('封面画布')}>
          <div className="cover-canvas-bar">
            <div className="cover-platform-tabs" role="tablist" aria-label={uiText('发布平台')}>
              {COVER_PLATFORM_IDS.map((id) => {
                const itemSpec = COVER_PLATFORMS[id];
                const isAdopted = !!platformAdoptedFileId(cover, id);
                return (
                  <button
                    type="button"
                    role="tab"
                    key={id}
                    aria-selected={platform === id}
                    onClick={() => setPlatform(id)}
                  >
                    <span>{uiText(itemSpec.label)}</span>
                    {isAdopted && <i className="cover-tab-dot" aria-hidden="true" />}
                  </button>
                );
              })}
            </div>

            <div className="cover-canvas-controls">
              {spec.aspectRatios.length > 1 && (
                <div className="cover-chips" role="group" aria-label={uiText('画幅比例')}>
                  {spec.aspectRatios.map((ratio) => {
                    const ratioAdopted = Boolean(platformAdoptedFileId(cover, platform, ratio));
                    return (
                      <button
                        type="button"
                        key={ratio}
                        aria-pressed={aspectRatio === ratio}
                        title={
                          ratioAdopted
                            ? uiText('{0} 已采用封面', ratio)
                            : uiText('切换到 {0} 制作并采用封面', ratio)
                        }
                        onClick={() => switchAspectRatio(ratio)}
                      >
                        <span>{ratio}</span>
                        {ratioAdopted && <i className="cover-tab-dot" aria-hidden="true" />}
                      </button>
                    );
                  })}
                </div>
              )}
              <div className="cover-chips">
                <button
                  type="button"
                  aria-pressed={showSafeZones}
                  title={uiText('显示或隐藏平台遮挡安全区参考线（仅预览，导出不含此线）')}
                  onClick={() => setShowSafeZones((value) => !value)}
                >
                  {showSafeZones ? <Eye size={13} /> : <EyeOff size={13} />}
                  {uiText('安全区')}
                </button>
              </div>
              <Button
                small
                primary={!isCurrentAdopted}
                className={
                  isCurrentAdopted ? 'cover-adopt-button cover-adopted-state' : 'cover-adopt-button'
                }
                loading={pending === 'adopt'}
                disabled={busy || !activeCoverFileId || isCurrentAdopted}
                title={
                  !activeCoverFileId
                    ? uiText('请先生成封面图')
                    : isCurrentAdopted
                      ? uiText('当前预览图已设为 {0} 最终采用封面', uiText(spec.label))
                      : uiText(
                          '将当前预览图设为 {0} 最终采用封面，用于发布和导出',
                          uiText(spec.label),
                        )
                }
                onClick={() => void adopt()}
              >
                <Check size={14} />
                {isCurrentAdopted ? uiText('已设为封面') : uiText('采用为封面')}
              </Button>
            </div>
          </div>

          <CoverPreviewStage
            platform={platform}
            aspectRatio={aspectRatio}
            fileId={activeCoverFileId}
            adoptedFileId={activeAdoptedFileId}
            generating={!!activeJob}
            showSafeZones={showSafeZones}
            versions={versions}
            activeVersionId={chosenVersion?.id}
            busy={busy}
            onPickVersion={(versionId) => void pickCoverVersion(versionId)}
            onDeleteVersion={(version) => void removeCoverVersion(version)}
          />

          <section className="cover-publish" aria-label={uiText('标题与简介')}>
            <PlatformPublishPanel
              platform={platform}
              plan={activePlan}
              cover={cover}
              language={publishLanguage}
              busy={busy}
              pending={pending}
              onChangePlatformText={changePlatformPublishText}
              onGeneratePlatformPublish={() => void designPlatform('publish')}
              onCopy={(text, label) => void copyText(text, label)}
              onPickLanguage={setPublishLanguage}
              onChangeMultiLanguageText={changeMultiLanguageText}
              onWriteDescription={() => void writeDescription()}
              onTranslate={(code) => void translateDescription(code)}
            />
          </section>
        </section>
      </div>

      {templateOpen && (
        <CoverTemplatePanel
          project={project}
          template={template}
          onSaved={refresh}
          onClose={() => setTemplateOpen(false)}
        />
      )}
      {assetPickerOpen && (
        <CoverReferencePicker
          workspace={workspace}
          existingVersionIds={currentAssetVersionIds(activePlan)}
          onPickAssets={addAssetReferences}
          onUploadedReferences={addUploadedReferences}
          onClose={() => setAssetPickerOpen(false)}
        />
      )}
      {designDialogOpen && (
        <CoverAiDesignDialog
          platform={platform}
          aspectRatio={aspectRatio}
          presets={presets}
          activePresetId={activePreset.id}
          saving={pending === 'save-preset'}
          designing={pending === 'design-all' || pending === 'design-layout'}
          onSavePresets={saveDesignPresets}
          onStartDesign={startDesignFromDialog}
          onClose={() => setDesignDialogOpen(false)}
        />
      )}
    </div>
  );
}
