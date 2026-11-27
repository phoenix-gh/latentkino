/**
 * 封面编辑器：左侧栏（画面 / 元素）+ Konva 画布（下方是多语言标题与简介）+ 右侧属性面板，三栏底部对齐。
 *
 * - 打开时先加载字体，再把旧格式的模板与封面迁移成元素（迁移要测量文字），迁移结果随自动保存写回。
 * - 本集的编辑自动保存（800 ms 防抖），可撤销/重做；一次拖动或变换是一步。
 * - 系列层面的操作（设为系列默认、移到系列、从系列删除）直接写模板，不进撤销历史，
 *   会影响其他集的先确认。
 * - 采用与导出在本页离屏渲染 PNG，再交给后台存文件，与预览用同一套绘制。
 */
import { uiText } from '../../renderer/i18n/text';
import { useEffect, useRef, useState } from 'react';
import { Check, ChevronDown, Copy, Download, LayoutTemplate, Redo2, Undo2 } from 'lucide-react';
import { toast } from 'sonner';
import {
  PUBLISH_VIDEO_LABEL,
  type Settings,
  type Video,
  type Workspace,
} from '../../shared/domain';
import {
  applyLayoutPreset,
  COVER_EXPORTS,
  coverFileName,
  coverGroups,
  MAIN_PUBLISH_LANGUAGE,
  coverPublishTexts,
  defaultCoverTemplate,
  emptyVideoCover,
  headlineWords,
  migrateCoverTemplate,
  migrateVideoCover,
  newImageElement,
  newTextElement,
  publishLanguageLabel,
  resolveCoverElements,
  setCoverScene,
  type CoverElement,
  type CoverElementPatch,
  type CoverHeadline,
  type CoverLayoutId,
  type CoverMeasure,
  type CoverTemplate,
  type CoverTextElement,
  type PublishText,
  type VideoCover,
} from '../../shared/cover';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { Button, Modal, unwrap } from '../../renderer/ui';
import { confirmAction } from '../../renderer/dialogs';
import { installedGraphicFonts } from '../editing/graphics-fonts';
import { AssetImagePicker } from './AssetImagePicker';
import { CoverStage } from './CoverStage';
import { CoverTemplatePanel } from './CoverTemplatePanel';
import { ensureCoverFonts } from './cover-fonts';
import {
  addEpisodeElement,
  copyToEpisode,
  deleteFromSeries,
  duplicateElements,
  elementScope,
  groupElements,
  hideSeriesElements,
  moveElementTo,
  moveToSeries,
  patchElement,
  removeOrHideEpisodeElements,
  reorderElement,
  resetOverrides,
  saveAsSeriesDefault,
  ungroupElements,
  type EditorDocs,
} from './cover-editor-state';
import { EditHistory } from './edit-history';
import { LayersPanel, type LayerItem } from './LayersPanel';
import { collectTitleGroupIds, nudgeElementPosition } from './node-attrs';
import { createCanvasMeasure } from './paint';
import { PropertiesPanel, type SelectedItem } from './PropertiesPanel';
import { PublishPanel } from './PublishPanel';
import { renderCoverPng } from './render-png';
import { ScenePanel } from './ScenePanel';
import './cover.css';

type Platform = keyof typeof COVER_EXPORTS;
type SideTab = 'scene' | 'elements';

const SAVE_DELAY_MS = 800;
const EMPTY_PUBLISH_TEXT: PublishText = { title: '', description: '' };
const SIDE_TABS: { id: SideTab; label: string }[] = [
  { id: 'scene', label: '画面' },
  { id: 'elements', label: '元素' },
];
const ZOOMS: { value: 'fit' | number; label: string }[] = [
  { value: 'fit', label: '适应' },
  { value: 0.5, label: '50%' },
  { value: 1, label: '100%' },
];

export interface CoverWorkbenchProps {
  workspace: Workspace;
  settings?: Settings;
  refresh: () => Promise<void>;
  onDirtyChange: (dirty: boolean) => void;
  setGuard: (fn: ((next: () => void) => void) | null) => void;
}

/** 本集编辑的字段；素材、底图和采用结果由后台接口写入，不算未保存修改，也不进撤销历史。 */
type CoverEdits = Pick<
  VideoCover,
  | 'scene'
  | 'scenesByLayout'
  | 'characterNames'
  | 'headlines'
  | 'headline'
  | 'layout'
  | 'elements'
  | 'overrides'
  | 'groups'
  | 'publishLanguages'
  | 'publishTexts'
>;

function coverEdits(cover: VideoCover): CoverEdits {
  return {
    scene: cover.scene,
    scenesByLayout: cover.scenesByLayout,
    characterNames: cover.characterNames,
    headlines: cover.headlines,
    headline: cover.headline,
    layout: cover.layout,
    elements: cover.elements,
    overrides: cover.overrides,
    groups: cover.groups,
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

/** 焦点在输入控件里时，快捷键留给控件自己。 */
function isTextInput(target: EventTarget | null) {
  return (
    target instanceof HTMLElement &&
    !!target.closest('input, textarea, select, [contenteditable="true"]')
  );
}

/** 旧模板里用到的字体：迁移前先加载，测量才准确；加载失败不阻止打开。 */
async function loadLegacyFonts(template: CoverTemplate) {
  const styles = [template.brandStyle, template.subtitleStyle, template.headlineStyle].flatMap(
    (style) => (style ? [style] : []),
  );
  await ensureCoverFonts(
    styles.map((style) => ({ kind: 'text', style }) as unknown as CoverElement),
  ).catch(() => {});
}

export function CoverWorkbench(props: CoverWorkbenchProps) {
  const [measure] = useState<CoverMeasure>(() => createCanvasMeasure());
  const [initial, setInitial] = useState<{ template: CoverTemplate; cover: VideoCover }>();
  const { project, video } = props.workspace;

  // 先加载字体再迁移；之后的编辑交给 CoverEditor。
  useEffect(() => {
    let cancelled = false;
    const rawTemplate = project.coverTemplate ?? defaultCoverTemplate(project.name);
    void loadLegacyFonts(rawTemplate).then(() => {
      if (cancelled) return;
      const rawCover = video.cover ?? emptyVideoCover(rawTemplate, video.title);
      setInitial({
        template: migrateCoverTemplate(rawTemplate, measure),
        cover: migrateVideoCover(rawCover, rawTemplate, measure),
      });
    });
    return () => {
      cancelled = true;
    };
  }, []);

  if (!initial)
    return (
      <div className="workbench cover-workbench">
        <p className="cover-muted">{uiText('正在载入封面…')}</p>
      </div>
    );
  return <CoverEditor {...props} measure={measure} initial={initial} />;
}

function CoverEditor({
  workspace,
  refresh,
  onDirtyChange,
  setGuard,
  measure,
  initial,
}: CoverWorkbenchProps & {
  measure: CoverMeasure;
  initial: { template: CoverTemplate; cover: VideoCover };
}) {
  const { project, video } = workspace;

  const [template, setTemplate] = useState(initial.template);
  const [cover, setCover] = useState(initial.cover);
  const [dirty, setDirty] = useState(false);
  const [pending, setPending] = useState('');
  const [platform, setPlatform] = useState<Platform>('youtube');
  const [zoom, setZoom] = useState<'fit' | number>('fit');
  const [sideTab, setSideTab] = useState<SideTab>('scene');
  const [templateOpen, setTemplateOpen] = useState(false);
  const [exportMenu, setExportMenu] = useState(false);
  const [assetPicker, setAssetPicker] = useState(false);
  const [deleteDialog, setDeleteDialog] = useState<string[]>();
  // 画布上选中的元素；只影响显示，不保存。
  const [selected, setSelected] = useState<string[]>([]);
  /** 标题与简介当前显示的语言，只在本页记住，不保存。 */
  const [publishLanguage, setPublishLanguage] = useState(MAIN_PUBLISH_LANGUAGE);
  const [historyState, setHistoryState] = useState({ canUndo: false, canRedo: false });
  const revision = useRef(video.revision);
  const projectRevision = useRef(project.revision);
  const saveTimer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const latestCover = useRef(cover);
  // 最近一次写入后台的编辑内容，防抖回调据此判断还有没有未保存的修改。
  const savedEdits = useRef(editedFields(video.cover ?? emptyVideoCover(template, video.title)));
  const history = useRef(new EditHistory<CoverEdits>());
  const commitCounter = useRef(0);

  // 派生数据。
  const docs: EditorDocs = { template, cover };
  const versions = workspace.assetVersions.filter(
    (version) => !!cover.assetId && version.assetId === cover.assetId,
  );
  const coverJobs = workspace.jobs.filter(
    (job) => !!cover.assetId && job.assetId === cover.assetId,
  );
  const activeJob = coverJobs.find((job) => isJobFollowUpActive(job));
  const failedJob = coverJobs.at(-1)?.status === 'failed' ? coverJobs.at(-1) : undefined;
  const background =
    versions.find((version) => version.id === cover.backgroundVersionId) ?? versions.at(-1);
  const allIds = [...(template.elements ?? []), ...(cover.elements ?? [])].map(
    (element) => element.id,
  );
  const groups = coverGroups(template, cover, allIds);
  const visible = resolveCoverElements(template, cover);
  const selectedItems: SelectedItem[] = visible.filter((item) =>
    selected.includes(item.element.id),
  );
  const selectedGroup = groups.find(
    (group) => group.length === selected.length && group.every((id) => selected.includes(id)),
  );
  const busy = !!pending;
  // 本集可用的角色名：共享角色和本集角色同名时只列一次。
  const characterOptions = [
    ...new Set(
      workspace.assets
        .filter((asset) => asset.type === 'character' && !asset.deletedAt)
        .map((asset) => asset.name.trim())
        .filter(Boolean),
    ),
  ];
  const fonts = installedGraphicFonts();
  // 系列和本集元素里用到的导入字体，同名只列一次。
  const importedFonts = [...(template.elements ?? []), ...(cover.elements ?? [])]
    .flatMap((element) =>
      element.kind === 'text' && element.style.fontFileId
        ? [{ font: element.style.font, fontFileId: element.style.fontFileId }]
        : [],
    )
    .filter((font, index, list) => list.findIndex((other) => other.font === font.font) === index);

  // 迁移后的封面与保存的不同（首次打开旧封面）时安排保存，把迁移结果写回。
  useEffect(() => {
    if (editedFields(latestCover.current) !== savedEdits.current) write(latestCover.current);
  }, []);

  // 后台改动（如生成画面后挂上封面素材）同步进来：后台字段总是采用；
  // 编辑字段只在没有未保存修改时替换。
  useEffect(() => {
    if (video.revision <= revision.current) return;
    revision.current = video.revision;
    const server = migrateVideoCover(
      video.cover ?? emptyVideoCover(template, video.title),
      template,
      measure,
    );
    if (editedFields(latestCover.current) === savedEdits.current) {
      savedEdits.current = editedFields(server);
      applyLocal(server);
    } else {
      applyServerFields(server);
    }
  }, [video.revision]);

  // 模板在别处（系列模板弹窗、系列操作）保存后重新迁移。
  useEffect(() => {
    if (project.revision === projectRevision.current) return;
    projectRevision.current = project.revision;
    setTemplate(
      migrateCoverTemplate(project.coverTemplate ?? defaultCoverTemplate(project.name), measure),
    );
  }, [project.revision]);

  useEffect(() => {
    onDirtyChange(dirty);
    // 离开前先保存；保存失败时让用户决定是否放弃修改离开，不把页面卡住。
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

  // 快捷键；弹窗打开或焦点在输入控件时不响应。每次渲染重新绑定，拿到最新状态。
  useEffect(() => {
    function handleKey(event: KeyboardEvent) {
      if (templateOpen || assetPicker || deleteDialog || isTextInput(event.target)) return;
      const key = event.key.toLowerCase();
      const command = event.ctrlKey || event.metaKey;
      if (event.key === 'Escape') setSelected([]);
      else if (event.key === 'Delete' && selected.length) deleteSelection();
      else if (event.key.startsWith('Arrow') && selected.length && !command) {
        event.preventDefault();
        nudgeSelection(event.key, event.shiftKey ? 10 : 1);
      } else if (!command || event.altKey) return;
      else if (key === 'z' && !event.shiftKey) undo();
      else if ((key === 'z' && event.shiftKey) || key === 'y') redo();
      else if (key === 'g' && event.shiftKey) ungroupSelection();
      else if (key === 'g') groupSelection();
      else if (key === 'd') duplicateSelection();
      else if (event.key === ']') reorderSelection('up');
      else if (event.key === '[') reorderSelection('down');
      else return;
      event.preventDefault();
    }
    window.addEventListener('keydown', handleKey);
    return () => window.removeEventListener('keydown', handleKey);
  });

  /**
   * 修改封面、记入撤销历史并安排自动保存。group 是修改的类别，
   * 连续的同类修改（打字、拖滑块）合并为一步撤销；默认按改动的字段分类。
   */
  function update(patch: Partial<VideoCover>, group = Object.keys(patch).sort().join(',')) {
    history.current.record(coverEdits(latestCover.current), group, Date.now());
    syncHistory();
    const next = { ...latestCover.current, ...patch };
    write(patch.scene === undefined ? next : setCoverScene(next, patch.scene));
  }

  /** 每次调用都是独立的一步（画布拖动、添加删除等）。 */
  function step(patch: Partial<VideoCover>) {
    commitCounter.current += 1;
    history.current.breakGroup();
    update(patch, `step-${commitCounter.current}`);
    history.current.breakGroup();
  }

  function syncHistory() {
    setHistoryState({ canUndo: history.current.canUndo, canRedo: history.current.canRedo });
  }

  /** 撤销或重做到某一步：只换编辑内容，素材、底图和采用结果保持最新。 */
  function restore(edits: CoverEdits | undefined) {
    syncHistory();
    if (!edits) return;
    write({ ...latestCover.current, ...edits });
  }

  function undo() {
    restore(history.current.undo(coverEdits(latestCover.current)));
  }

  function redo() {
    restore(history.current.redo(coverEdits(latestCover.current)));
  }

  /** 写入新的封面内容并安排自动保存。 */
  function write(next: VideoCover) {
    latestCover.current = next;
    setCover(next);
    setDirty(true);
    clearTimeout(saveTimer.current);
    // 失败已在 flushSave 里提示，这里只防止未处理的 Promise 错误。
    saveTimer.current = setTimeout(() => void flushSave().catch(() => {}), SAVE_DELAY_MS);
  }

  function applyLocal(next: VideoCover) {
    latestCover.current = next;
    setCover(next);
  }

  /** 采用后台写入的素材、底图和采用结果，保留界面里的编辑内容。 */
  function applyServerFields(server: VideoCover | undefined) {
    applyLocal({
      ...latestCover.current,
      assetId: server?.assetId,
      backgroundVersionId: server?.backgroundVersionId,
      adoptedFileId: server?.adoptedFileId,
    });
  }

  function acceptServerVideo(saved: Video) {
    revision.current = saved.revision;
    applyServerFields(saved.cover);
  }

  /** 立即写入未保存的修改；后台操作前和离开页面时调用。 */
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
      // 视频在别处被改过：编辑内容只有本页会改，取最新版本号重试一次。
      if (!result.ok && result.error.code === 'REVISION_CONFLICT') {
        const latest = await unwrap(window.studio.videos.get({ videoId: video.id }));
        acceptServerVideo(latest.video);
        result = await window.studio.covers.save({
          videoId: video.id,
          expectedRevision: revision.current,
          cover: current,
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

  /** 系列层面的写入：先保存本集，再写模板与本集，刷新后提示。不进撤销历史。 */
  function applySeries(next: EditorDocs, message: string) {
    return runAction('series', async () => {
      await unwrap(
        window.studio.covers.saveTemplate({
          projectId: project.id,
          expectedRevision: projectRevision.current,
          template: next.template,
        }),
      );
      setTemplate(next.template);
      // 旧快照里的元素与新模板对不上（例如移到系列的元素还在本集里），撤销会造成重复，清空历史。
      history.current.clear();
      syncHistory();
      write(next.cover);
      await flushSave();
      await refresh();
      toast.success(message);
    });
  }

  // ---- 元素编辑 ----

  /** 改一个或多个元素；连续同类修改（属性面板输入）合并为一步。 */
  function patchElements(ids: string[], patch: CoverElementPatch, group?: string) {
    let next = latestCover.current;
    for (const id of ids) next = patchElement({ template, cover: next }, id, patch);
    update(
      { elements: next.elements, overrides: next.overrides },
      group ?? `patch-${ids.join(',')}-${Object.keys(patch).sort().join(',')}`,
    );
  }

  /** 画布一次拖动或变换结束：一步撤销。 */
  function commitCanvas(patches: Record<string, CoverElementPatch>) {
    let next = latestCover.current;
    for (const [id, patch] of Object.entries(patches))
      next = patchElement({ template, cover: next }, id, patch);
    step({ elements: next.elements, overrides: next.overrides });
  }

  function editText(id: string, text: string) {
    const element = visible.find((item) => item.element.id === id)?.element;
    if (element?.kind === 'text' && element.role === 'headline') changeHeadlineText(text);
    else patchElements([id], { text }, `step-text-${id}`);
  }

  function selectFromLayers(ids: string[], additive: boolean) {
    const unit = groups.find((group) => group.includes(ids[0])) ?? ids;
    if (!additive) setSelected(unit);
    else
      setSelected(
        unit.every((id) => selected.includes(id))
          ? selected.filter((id) => !unit.includes(id))
          : [...selected, ...unit.filter((id) => !selected.includes(id))],
      );
  }

  function addElement(element: CoverElement) {
    step({ elements: addEpisodeElement(latestCover.current, element).elements });
    setSelected([element.id]);
    setSideTab('elements');
  }

  function addText() {
    addElement(newTextElement({ text: '文字', font: template.defaultFont ?? 'Arial Black' }));
  }

  function addLocalImage() {
    return runAction('image-import', async () => {
      const imported = await unwrap(window.studio.covers.importImage({ projectId: project.id }));
      if (imported) addElement(newImageElement({ fileId: imported.fileId, name: imported.name }));
    });
  }

  function addAssetImage(versionId: string) {
    setAssetPicker(false);
    return runAction('image-asset', async () => {
      const picked = await unwrap(
        window.studio.covers.assetImage({ projectId: project.id, versionId }),
      );
      addElement(newImageElement({ fileId: picked.fileId, name: picked.name }));
    });
  }

  function replaceImage(id: string) {
    return runAction('image-replace', async () => {
      const imported = await unwrap(window.studio.covers.importImage({ projectId: project.id }));
      if (imported) patchElements([id], { fileId: imported.fileId }, `step-replace-${id}`);
    });
  }

  function importFont(id: string) {
    return runAction('font', async () => {
      const font = await unwrap(window.studio.covers.importFont({ projectId: project.id }));
      const element = visible.find((item) => item.element.id === id)?.element;
      if (!font || element?.kind !== 'text') return;
      patchElements(
        [id],
        { style: { ...element.style, font: font.family, fontFileId: font.fileId } },
        `step-font-${id}`,
      );
    });
  }

  function duplicateSelection() {
    if (!selected.length) return;
    const { cover: next, newIds } = duplicateElements(docs, selected);
    step({ elements: next.elements });
    setSelected(newIds);
  }

  /** 删除：本集元素直接删（本集标题改为隐藏）；含系列元素时让用户选只在本集隐藏还是从系列删。 */
  function deleteSelection() {
    if (selected.some((id) => elementScope(docs, id) === 'series')) {
      setDeleteDialog(selected);
      return;
    }
    const next = removeOrHideEpisodeElements(latestCover.current, selected);
    step({ elements: next.elements, groups: next.groups });
    setSelected([]);
  }

  async function confirmDelete(mode: 'hide' | 'series') {
    const ids = deleteDialog ?? [];
    setDeleteDialog(undefined);
    const seriesIds = ids.filter((id) => elementScope(docs, id) === 'series');
    const episodeIds = ids.filter((id) => elementScope(docs, id) === 'episode');
    if (mode === 'hide') {
      let next = hideSeriesElements(latestCover.current, seriesIds);
      next = removeOrHideEpisodeElements(next, episodeIds);
      step({ elements: next.elements, overrides: next.overrides, groups: next.groups });
    } else {
      const next = deleteFromSeries(
        { template, cover: removeOrHideEpisodeElements(latestCover.current, episodeIds) },
        seriesIds,
      );
      await applySeries(next, uiText('已从系列模板删除。'));
    }
    setSelected([]);
  }

  function reorderSelection(direction: 'up' | 'down') {
    if (selected.length !== 1) return;
    const next = reorderElement(docs, selected[0], direction);
    if (next.template !== template) void applySeries(next, uiText('已调整系列图层顺序。'));
    else step({ elements: next.cover.elements });
  }

  function moveLayer(id: string, index: number) {
    const next = moveElementTo(docs, id, index);
    if (next.template !== template) void applySeries(next, uiText('已调整系列图层顺序。'));
    else step({ elements: next.cover.elements });
  }

  function nudgeSelection(key: string, pixels: number) {
    const frame = COVER_EXPORTS[platform];
    const dx = key === 'ArrowLeft' ? -pixels : key === 'ArrowRight' ? pixels : 0;
    const dy = key === 'ArrowUp' ? -pixels : key === 'ArrowDown' ? pixels : 0;
    const frameContext = {
      layout: latestCover.current.layout,
      titleGroupIds: collectTitleGroupIds(template, latestCover.current),
    };
    const patches = Object.fromEntries(
      selectedItems.map(({ element }) => [
        element.id,
        nudgeElementPosition(element, { dx, dy }, frame, frameContext),
      ]),
    );
    let next = latestCover.current;
    for (const [id, patch] of Object.entries(patches))
      next = patchElement({ template, cover: next }, id, patch);
    update({ elements: next.elements, overrides: next.overrides }, `nudge-${selected.join(',')}`);
  }

  function toggleHidden(id: string) {
    const scope = elementScope(docs, id);
    if (scope === 'series') {
      const hidden = !!latestCover.current.overrides?.[id]?.hidden;
      const next = hidden
        ? patchElement(docs, id, { hidden: undefined })
        : hideSeriesElements(latestCover.current, [id]);
      step({ overrides: next.overrides });
    } else {
      const element = cover.elements?.find((item) => item.id === id);
      patchElements([id], { hidden: !element?.hidden }, `step-hide-${id}`);
    }
  }

  function groupSelection() {
    if (selected.length < 2 || selectedGroup) return;
    step({ groups: groupElements(docs, selected).groups });
  }

  function ungroupSelection() {
    if (!selected.length) return;
    step({ groups: ungroupElements(docs, selected).groups });
  }

  async function setSeriesDefault(ids: string[]) {
    if (!(await confirmAction(uiText('其他集没有单独调整过的，也会按这个样子显示。继续吗？'))))
      return;
    await applySeries(saveAsSeriesDefault(docs, ids), uiText('已设为系列默认。'));
  }

  async function moveSelectionToSeries(ids: string[]) {
    if (!(await confirmAction(uiText('移到系列后，每一集都会显示这个元素。继续吗？')))) return;
    await applySeries(moveToSeries(docs, ids), uiText('已移到系列。'));
  }

  /** 套用版式：记下版式（生图留白按它来），并把品牌标题、副标题、角标和本集标题摆到该版式的位置。 */
  function applyLayout(layout: CoverLayoutId) {
    step(applyLayoutPreset({ template, cover: latestCover.current, layout, measure }));
  }

  // ---- 标题、方案、生成 ----

  function changeHeadlineText(text: string) {
    // 改字后词的位置可能变化，只保留仍然存在的下标。
    const count = headlineWords(text).length;
    update({
      headline: {
        text,
        emphasis: latestCover.current.headline.emphasis.filter((index) => index < count),
      },
    });
  }

  function toggleEmphasis(index: number) {
    const emphasis = cover.headline.emphasis.includes(index)
      ? cover.headline.emphasis.filter((item) => item !== index)
      : [...cover.headline.emphasis, index].sort((first, second) => first - second);
    update({ headline: { ...cover.headline, emphasis } });
  }

  function chooseHeadline(headline: CoverHeadline) {
    update({ headline: { ...headline, emphasis: [...headline.emphasis] } });
  }

  /** 点选或取消一个出场角色，最多 3 个。 */
  function toggleCharacter(name: string) {
    const current = latestCover.current.characterNames;
    const next = current.includes(name)
      ? current.filter((item) => item !== name)
      : [...current, name].slice(0, 3);
    update({ characterNames: next }, 'characters');
  }

  /** AI 写画面与标题备选；当前标题还是默认值（视频名）时直接用第一个备选。 */
  function writeBrief() {
    return runAction('brief', async () => {
      const layout = latestCover.current.layout;
      const brief = await unwrap(window.studio.covers.writeBrief({ videoId: video.id, layout }));
      const untouched =
        !latestCover.current.headline.text.trim() ||
        latestCover.current.headline.text === video.title.trim().toUpperCase();
      update({
        ...setCoverScene(latestCover.current, brief.scene, layout),
        characterNames: brief.characterNames,
        headlines: brief.headlines,
        ...(untouched && brief.headlines[0] ? { headline: brief.headlines[0] } : {}),
      });
      await flushSave();
      toast.success(uiText('已写好封面方案。'));
    });
  }

  function generateImage() {
    return runAction('image', async () => {
      await unwrap(
        window.studio.covers.generateImage({
          videoId: video.id,
          expectedRevision: revision.current,
        }),
      );
      await refresh();
    });
  }

  function pickBackground(versionId: string) {
    return runAction('pick', async () => {
      const saved: Video = await unwrap(
        window.studio.covers.pickBackground({
          videoId: video.id,
          expectedRevision: revision.current,
          versionId,
        }),
      );
      acceptServerVideo(saved);
    });
  }

  // ---- 发布 ----

  /** 按剧本写主语言的标题和简介；已有内容时先确认（可撤销）。 */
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
      update(
        { publishTexts: { ...coverPublishTexts(latestCover.current), ...result } },
        'write-description',
      );
      await flushSave();
      toast.success(uiText('已写好{0}标题和简介。', label));
    });
  }

  /** 按主语言翻译成另一种语言，翻好后切到这种语言；已有内容时先确认（可撤销）。 */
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
      // 先保存，后台按已保存的主语言内容翻译。
      await flushSave();
      const result = await unwrap(
        window.studio.covers.translateDescription({ videoId: video.id, languages: [code] }),
      );
      update(
        { publishTexts: { ...coverPublishTexts(latestCover.current), ...result } },
        'write-description',
      );
      await flushSave();
      setPublishLanguage(code);
      toast.success(uiText('已翻译成{0}。', label));
    });
  }

  function changePublishText(code: string, patch: Partial<PublishText>) {
    const texts = coverPublishTexts(latestCover.current);
    update(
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

  function copyWechatPublishInfo() {
    return runAction('copy-publish', async () => {
      const info = await unwrap(window.studio.editing.wechatPublishInfo({ videoId: video.id }));
      await navigator.clipboard.writeText(JSON.stringify(info, null, 2));
      const messages = [uiText('已复制视频号发布 JSON。')];
      if (!info.videoPath)
        messages.push(uiText('要带上成片路径，请先在「成片剪辑」导出当前版本。'));
      if (!info.coverPath) messages.push(uiText('要带上封面路径，请先采用封面。'));
      toast.success(messages.join(' '));
    });
  }

  // ---- 采用与导出 ----

  function renderFor(target: Platform) {
    return renderCoverPng({
      template,
      cover: latestCover.current,
      backgroundFileId: background?.fileId,
      size: COVER_EXPORTS[target],
    });
  }

  function adopt() {
    return runAction('adopt', async () => {
      const dataUrl = await renderFor(platform);
      const { fileId } = await unwrap(
        window.studio.covers.saveRender({ videoId: video.id, dataUrl }),
      );
      const saved: Video = await unwrap(
        window.studio.covers.adopt({
          videoId: video.id,
          expectedRevision: revision.current,
          fileId,
        }),
      );
      acceptServerVideo(saved);
      toast.success(uiText('已采用封面'));
      await refresh();
    });
  }

  function exportCover(target: Platform) {
    setExportMenu(false);
    return runAction(`export-${target}`, async () => {
      const dataUrl = await renderFor(target);
      const { fileId } = await unwrap(
        window.studio.covers.saveRender({ videoId: video.id, dataUrl }),
      );
      const result = await unwrap(
        window.studio.media.saveAs({ fileId, defaultName: coverFileName(video.title, target) }),
      );
      if (result) toast.success(uiText('已导出 {0} 封面。', COVER_EXPORTS[target].label));
    });
  }

  // ---- 界面 ----

  function layerItems(elements: CoverElement[], scope: 'series' | 'episode'): LayerItem[] {
    return elements.map((element) => ({
      id: element.id,
      name: element.name,
      kind: element.kind,
      hidden: scope === 'series' ? !!cover.overrides?.[element.id]?.hidden : !!element.hidden,
    }));
  }

  const seriesLayers = layerItems(
    (template.elements ?? []).map(
      (element) => ({ ...element, ...cover.overrides?.[element.id] }) as CoverElement,
    ),
    'series',
  );

  return (
    <div className="workbench cover-workbench">
      <div className="workbench-heading">
        <div className="cover-heading-title">
          <h1>{uiText(PUBLISH_VIDEO_LABEL)}</h1>
          <p>
            {video.title} · {dirty ? uiText('保存中…') : uiText('已保存')}
            {cover.adoptedFileId ? uiText(' · 已采用') : ''}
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
            {uiText('系列模板')}
          </Button>
          <Button small primary loading={pending === 'adopt'} disabled={busy} onClick={adopt}>
            <Check size={15} />
            {uiText('采用封面')}
          </Button>
          <span className="cover-menu-anchor">
            <Button
              small
              aria-label={uiText('导出')}
              aria-haspopup="menu"
              aria-expanded={exportMenu}
              loading={pending.startsWith('export')}
              disabled={busy}
              onClick={() => setExportMenu(!exportMenu)}
            >
              <Download size={15} />
              {uiText('导出')}
              <ChevronDown size={13} />
            </Button>
            {exportMenu && (
              <div className="cover-menu align-right" role="menu">
                {(Object.keys(COVER_EXPORTS) as Platform[]).map((target) => (
                  <button
                    type="button"
                    role="menuitem"
                    key={target}
                    onClick={() => void exportCover(target)}
                  >
                    {uiText('导出')} {uiText(COVER_EXPORTS[target].label)}
                    <span>
                      {COVER_EXPORTS[target].width}×{COVER_EXPORTS[target].height}
                    </span>
                  </button>
                ))}
              </div>
            )}
          </span>
          <Button
            small
            loading={pending === 'copy-publish'}
            disabled={busy}
            onClick={copyWechatPublishInfo}
          >
            <Copy size={15} />
            {uiText('复制视频号发布 JSON')}
          </Button>
        </div>
      </div>

      <div className="cover-editor">
        <aside className="cover-sidebar">
          <div className="cover-tabs" role="tablist" aria-label={uiText('封面侧栏')}>
            {SIDE_TABS.map((tab) => (
              <button
                type="button"
                role="tab"
                key={tab.id}
                aria-selected={sideTab === tab.id}
                onClick={() => setSideTab(tab.id)}
              >
                {uiText(tab.label)}
              </button>
            ))}
          </div>
          {sideTab === 'scene' && (
            <ScenePanel
              cover={cover}
              characterOptions={characterOptions}
              busy={busy}
              pending={pending}
              generating={!!activeJob}
              generateError={failedJob?.error}
              onUpdate={(patch) => update(patch)}
              onToggleCharacter={toggleCharacter}
              onWriteBrief={() => void writeBrief()}
              onGenerateImage={() => void generateImage()}
              onApplyLayout={applyLayout}
            />
          )}
          {sideTab === 'elements' && (
            <LayersPanel
              episode={layerItems(cover.elements ?? [], 'episode')}
              series={seriesLayers}
              groups={groups}
              selected={selected}
              busy={busy}
              onSelect={selectFromLayers}
              onToggleHidden={toggleHidden}
              onRename={(id, name) => patchElements([id], { name }, `step-name-${id}`)}
              onMoveTo={moveLayer}
              onAddText={addText}
              onAddLocalImage={() => void addLocalImage()}
              onAddAssetImage={() => setAssetPicker(true)}
            />
          )}
        </aside>

        <section className="cover-center" aria-label={uiText('封面画布')}>
          <div className="cover-canvas-bar">
            <div className="cover-chips" role="tablist" aria-label={uiText('预览比例')}>
              {(Object.keys(COVER_EXPORTS) as Platform[]).map((target) => (
                <button
                  type="button"
                  role="tab"
                  key={target}
                  aria-selected={platform === target}
                  onClick={() => setPlatform(target)}
                >
                  {uiText(COVER_EXPORTS[target].label)}
                </button>
              ))}
            </div>
            <div className="cover-chips" role="group" aria-label={uiText('缩放')}>
              {ZOOMS.map((option) => (
                <button
                  type="button"
                  key={option.label}
                  aria-pressed={zoom === option.value}
                  onClick={() => setZoom(option.value)}
                >
                  {uiText(option.label)}
                </button>
              ))}
            </div>
          </div>
          <CoverStage
            template={template}
            cover={cover}
            backgroundFileId={background?.fileId}
            frame={COVER_EXPORTS[platform]}
            zoom={zoom}
            selected={selected}
            groups={groups}
            onSelect={setSelected}
            onCommit={commitCanvas}
            onEditText={editText}
            onError={(message) => toast.error(message)}
          />
          <section className="cover-publish" aria-label={uiText('标题与简介')}>
            <PublishPanel
              cover={cover}
              language={publishLanguage}
              busy={busy}
              pending={pending}
              onPickLanguage={setPublishLanguage}
              onChangeText={changePublishText}
              onWriteDescription={() => void writeDescription()}
              onTranslate={(code) => void translateDescription(code)}
              onCopy={(text, label) => void copyText(text, label)}
            />
          </section>
        </section>

        <PropertiesPanel
          items={selectedItems}
          headline={cover.headline}
          fonts={fonts}
          backgroundFileId={background?.fileId}
          backgrounds={versions}
          backgroundId={background?.id}
          onPickBackground={(versionId) => void pickBackground(versionId)}
          busy={busy}
          onPatch={(ids, patch) => patchElements(ids, patch)}
          onHeadlineText={changeHeadlineText}
          onToggleEmphasis={toggleEmphasis}
          headlines={cover.headlines}
          onChooseHeadline={chooseHeadline}
          onSetSeriesDefault={(ids) => void setSeriesDefault(ids)}
          onReset={(ids) => step({ overrides: resetOverrides(latestCover.current, ids).overrides })}
          onMoveToSeries={(ids) => void moveSelectionToSeries(ids)}
          onCopyToEpisode={(ids) => {
            const next = copyToEpisode(docs, ids);
            step({ elements: next.elements, overrides: next.overrides });
            setSelected([next.elements!.at(-1)!.id]);
          }}
          onReplaceImage={(id) => void replaceImage(id)}
          grouped={!!selectedGroup}
          onGroup={groupSelection}
          onUngroup={ungroupSelection}
          importedFonts={importedFonts}
          onImportFont={(id) => void importFont(id)}
        />
      </div>

      {templateOpen && (
        <CoverTemplatePanel
          project={project}
          template={template}
          onSaved={refresh}
          onClose={() => setTemplateOpen(false)}
        />
      )}
      {assetPicker && (
        <AssetImagePicker
          workspace={workspace}
          onPick={(versionId) => void addAssetImage(versionId)}
          onClose={() => setAssetPicker(false)}
        />
      )}
      {deleteDialog && (
        <Modal title={uiText('删除系列元素')} onClose={() => setDeleteDialog(undefined)}>
          <p>
            {uiText('选中的元素里有系列元素。只在本集隐藏，还是从系列模板删除（所有集都会去掉）？')}
          </p>
          <div className="modal-actions">
            <Button onClick={() => setDeleteDialog(undefined)}>{uiText('取消')}</Button>
            <Button onClick={() => void confirmDelete('series')}>{uiText('从系列模板删除')}</Button>
            <Button primary onClick={() => void confirmDelete('hide')}>
              {uiText('仅本集隐藏')}
            </Button>
          </div>
        </Modal>
      )}
    </div>
  );
}
