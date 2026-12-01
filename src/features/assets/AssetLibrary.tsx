import { getInterfaceLanguage, uiText } from '../../renderer/i18n/text';
import { readEditingPreference, writeEditingPreference } from '../../renderer/editing-session';
import { confirmAction } from '../../renderer/dialogs';
import {
  ASSET_TYPE_LABELS,
  AUDIO_MEDIA_ASSET_TYPES,
  assetSummary,
  isAudioAsset,
  isAudioMediaAssetType,
  isDesignAsset,
  LIBRARY_IMAGE_TYPES,
  type AudioMediaAssetType,
} from '../../shared/asset-content';
import { VoiceAssetCard } from './VoiceAssetCard';
import { VoiceAssetEditor } from './VoiceAssetEditor';
import './voice-assets.css';
import type { AssetEditorState } from './asset-editor-state';
import { SharedAssetCard } from './SharedAssetCard';
import { AssetGenerationHistory } from './AssetGenerationHistory';
import { assetHistoryVersions } from '../../shared/asset-editing';
import { isJobFollowUpActive } from '../../shared/asset-job-state';
import { toast } from 'sonner';
import '../storyboard/episode-assets.css';
import './shared-assets.css';
import { ImageCreationEditor } from './ImageCreationEditor';
import {
  discardNewCreationContent,
  hasCreationContent,
  readNewCreationDraft,
} from './new-creation-draft';
import { Input } from '../../components/ui/input';
import { NativeSelect } from '../../components/ui/native-select';
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '../../components/ui/dropdown-menu';
import { useCallback, useEffect, useRef, useState } from 'react';
import {
  Upload,
  Sparkles,
  Check,
  Search,
  Image as ImageIcon,
  AudioLines,
  Music,
  Volume2,
} from 'lucide-react';
import type {
  Project,
  Workspace,
  Asset,
  AssetVersion,
  AssetRef,
  Job,
  Mode,
} from '../../shared/domain';
import {
  Button,
  Modal,
  Empty,
  MediaImage,
  mediaUrl,
  unwrap,
  type ViewProps,
} from '../../renderer/ui';
import { ImageViewer } from '../../renderer/ImageViewer';
const TYPE_LABELS: Record<string, string> = {
  character: '角色',
  scene: '场景',
  prop: '道具',
  frame: '镜头画面',
};
const UPLOAD_ASSET_TYPES = [...LIBRARY_IMAGE_TYPES, ...AUDIO_MEDIA_ASSET_TYPES] as const;
export function AssetLibrary({
  project,
  workspace,
  embedded = false,
  onDirtyChange,
  setGuard,
  ...view
}: ViewProps & {
  project: Project;
  workspace?: Workspace;
  embedded?: boolean;
  onDirtyChange?: (dirty: boolean) => void;
  setGuard?: (guard: ((next: () => void) => void) | null) => void;
}) {
  const [selectedId, setSelectedId] = useState(() =>
    embedded ? '' : readEditingPreference(`shared-selected-asset:${project.id}`),
  );
  const [search, setSearch] = useState('');
  const [jobs, setJobs] = useState<Job[]>([]);
  const [editorPending, setEditorPending] = useState(false);
  const editorState = useRef<AssetEditorState>({ dirty: false, pending: false });
  const observedActiveJobs = useRef(new Map<string, boolean>());
  const reportEditorState = useCallback(
    (state: AssetEditorState) => {
      editorState.current = state;
      setEditorPending(state.pending);
      onDirtyChange?.(state.dirty);
    },
    [onDirtyChange],
  );
  async function prepareEditorAction() {
    if (editorState.current.pending) {
      toast(uiText('操作进行中，请稍候。'));
      return;
    }
    try {
      return editorState.current.flush
        ? await editorState.current.flush()
        : { dirty: editorState.current.dirty };
    } catch (error) {
      toast.error(error instanceof Error ? error.message : String(error));
      return;
    }
  }
  async function navigateEditor(next: () => void) {
    const state = await prepareEditorAction();
    if (!state) return;
    if (state.dirty && !(await confirmAction(uiText('有未保存修改，放弃修改并离开？')))) return;
    next();
  }
  /** 有未存入素材的新建草稿时先询问；关闭弹窗视为继续，避免误丢未存入的生成结果。 */
  function openNewCreation() {
    navigateEditor(async () => {
      if (hasCreationContent(readNewCreationDraft(project.id))) {
        const startOver = await confirmAction(
          uiText(
            '上次的图片创作还没有存入素材。新建会丢弃这份草稿，其中未存入的生成结果将无法再从这里找回。',
          ),
          {
            title: uiText('未完成的创作'),
            confirmLabel: uiText('新建'),
            cancelLabel: uiText('继续上次的创作'),
          },
        );
        if (startOver) discardNewCreationContent(project.id);
      }
      setSelectedId('');
      setCreation(true);
      setCreationKey((key) => key + 1);
    });
  }
  function selectAsset(assetId: string) {
    if (assetId === selectedId) return;
    navigateEditor(() => {
      setCreation(undefined);
      setSelectedId(assetId);
    });
  }
  useEffect(() => {
    setGuard?.(navigateEditor);
    return () => setGuard?.(null);
  }, [setGuard]);
  const [assets, setAssets] = useState<Asset[]>([]);
  const [versions, setVersions] = useState<AssetVersion[]>([]);
  const [preview, setPreview] = useState<AssetVersion>();
  const [historyAsset, setHistoryAsset] = useState<Asset>();
  const [creation, setCreation] = useState<Asset | true | undefined>();
  // 每次点击“创作图片”都重新挂载编辑器，按询问结果读取草稿或从空白开始。
  const [creationKey, setCreationKey] = useState(0);
  const [uploadType, setUploadType] = useState<Asset['type']>('character');
  /** 新建音色、BGM 或音效直接存为项目共享素材并打开编辑页，名称在编辑页修改。 */
  async function createAudioAsset(type: 'voice' | AudioMediaAssetType) {
    if (!(await prepareEditorAction())) return;
    const defaultName = type === 'voice' ? '新音色' : type === 'bgm' ? '新 BGM' : '新音效';
    await view.run(async () => {
      const created = await unwrap(
        window.studio.assets.create({ projectId: project.id, type, name: defaultName }),
      );
      await load();
      await view.refresh();
      setCreation(undefined);
      setSelectedId(created.id);
    });
  }
  const upload = () =>
    view.run(async () => {
      if (isAudioMediaAssetType(uploadType)) {
        const uploaded = await unwrap(
          window.studio.voices.upload({ projectId: project.id, type: uploadType }),
        );
        if (!uploaded?.length) return;
        await load();
        await view.refresh();
        setCreation(undefined);
        setSelectedId(uploaded[0].id);
        toast.success(
          uiText('已上传 {0} 个{1}素材', uploaded.length, uiText(ASSET_TYPE_LABELS[uploadType])),
          { duration: 3500 },
        );
        return;
      }
      await unwrap(window.studio.images.upload({ projectId: project.id, type: uploadType }));
      await load();
      await view.refresh();
    });
  const entries = (
    <div className="asset-entry-actions">
      <label className="shared-asset-search">
        <Search size={18} aria-hidden="true" />
        <Input
          aria-label={uiText('搜索共享素材')}
          placeholder={uiText('搜索名称或描述')}
          value={search}
          onChange={(event) => setSearch(event.target.value)}
        />
      </label>
      <NativeSelect
        className="asset-upload-types"
        aria-label={uiText('上传素材类型')}
        value={uploadType}
        onChange={(e) => setUploadType(e.target.value as Asset['type'])}
      >
        {UPLOAD_ASSET_TYPES.map((type) => (
          <option key={type} value={type}>
            {uiText(ASSET_TYPE_LABELS[type])}
          </option>
        ))}
      </NativeSelect>
      <Button disabled={view.busy} onClick={upload}>
        <Upload size={16} />
        {uiText('上传素材')}
      </Button>
      <Button disabled={view.busy} onClick={() => void createAudioAsset('voice')}>
        <AudioLines size={16} />
        {uiText('新建音色')}
      </Button>
      <DropdownMenu>
        <DropdownMenuTrigger
          disabled={view.busy}
          render={<Button disabled={view.busy} aria-label={uiText('新建 BGM 或音效')} />}
        >
          <Music size={16} />
          {uiText('新建音频')}
        </DropdownMenuTrigger>
        <DropdownMenuContent align="end">
          <DropdownMenuItem onSelect={() => void createAudioAsset('bgm')}>
            <Music size={15} />
            {uiText('新建 BGM')}
          </DropdownMenuItem>
          <DropdownMenuItem onSelect={() => void createAudioAsset('sfx')}>
            <Volume2 size={15} />
            {uiText('新建音效')}
          </DropdownMenuItem>
        </DropdownMenuContent>
      </DropdownMenu>
      <Button primary onClick={openNewCreation}>
        <Sparkles size={16} />
        {uiText('创作图片')}
      </Button>
    </div>
  );
  const load = async () => {
    const library = await unwrap(window.studio.assets.list({ projectId: project.id }));
    setAssets(library.assets);
    setSelectedId((id) => (id && !library.assets.some((asset) => asset.id === id) ? '' : id));
    setVersions(library.versions);
    setJobs((current) => {
      const merged = new Map(current.map((job) => [job.id, job]));
      for (const job of library.jobs)
        if (!merged.has(job.id) || merged.get(job.id)!.revision <= job.revision)
          merged.set(job.id, job);
      return [...merged.values()];
    });
  };
  useEffect(() => {
    void load();
    return window.studio.subscribe(() => void load());
  }, [project.id, workspace?.assetVersions.length]);
  const selectedAsset = assets.find((asset) => asset.id === selectedId);
  useEffect(() => {
    if (!embedded) writeEditingPreference(`shared-selected-asset:${project.id}`, selectedId);
  }, [embedded, project.id, selectedId]);
  const hasActiveJobs = jobs.some(isJobFollowUpActive);
  useEffect(() => {
    if (!hasActiveJobs) return;
    let stopped = false;
    let timer: ReturnType<typeof setTimeout>;
    async function poll() {
      try {
        await load();
      } catch {
        /* 临时连接异常保留已有状态，下次继续查询。 */
      }
      if (!stopped) timer = setTimeout(() => void poll(), 1500);
    }
    timer = setTimeout(() => void poll(), 1500);
    return () => {
      stopped = true;
      clearTimeout(timer);
    };
  }, [hasActiveJobs, project.id]);
  useEffect(() => {
    for (const job of jobs) {
      const wasActive = observedActiveJobs.current.get(job.id);
      const active = isJobFollowUpActive(job);
      observedActiveJobs.current.set(job.id, active);
      if (!wasActive || active || job.followUpStoppedAt) continue;
      if (job.status === 'succeeded')
        toast.success(uiText('图片已生成，可预览后采纳为正式素材。'), { duration: 3500 });
      else if (job.status === 'failed' || job.status === 'interrupted')
        toast.error(job.error || uiText('图片任务未完成。'));
    }
  }, [jobs]);
  async function refreshAssets() {
    await load();
    await view.refresh();
  }
  async function removeAsset(asset: Asset) {
    if (!(await prepareEditorAction())) return;
    await view.run(async () => {
      if (
        !(await confirmAction(
          uiText('删除「{0}」？将从素材库移除，已有分镜、视频和历史图片引用会保留。', asset.name),
        ))
      )
        return;
      await unwrap(window.studio.assets.remove({ assetId: asset.id, revision: asset.revision }));
      await refreshAssets();
    });
  }
  async function importAssetImage(asset: Asset) {
    if (!(await prepareEditorAction())) return;
    await view.run(async () => {
      const lastEdit = await unwrap(window.studio.assets.getDraft({ assetId: asset.id }));
      await unwrap(
        window.studio.assets.import({ assetId: asset.id, draftRevision: lastEdit.revision }),
      );
      await refreshAssets();
    });
  }
  async function openAssetCreation(asset: Asset) {
    await navigateEditor(() => {
      setCreation(undefined);
      setSelectedId(asset.id);
    });
  }
  return (
    <div
      className={`asset-library shared-assets-workbench episode-assets-workbench ${selectedAsset || creation ? 'ea-focused' : ''} ${embedded ? 'embedded' : ''}`}
    >
      {!embedded && (
        <div className="page-heading ea-heading">
          <div>
            <h1>{uiText('共享素材')}</h1>
            <p>
              {uiText(
                '在项目内复用图片、音色、BGM 和音效。「其他」图片可用于封面和剪辑，BGM 和音效可直接用于剪辑。',
              )}
            </p>
          </div>
          {entries}
        </div>
      )}
      {embedded && (
        <div className="section-heading">
          <h2>{uiText('项目素材')}</h2>
          {entries}
        </div>
      )}
      <div className={`ea-layout${selectedAsset || creation ? ' ea-layout-editing' : ''}`}>
        <section className="ea-library" aria-label={uiText('共享素材列表')}>
          {!assets.length ? (
            <section className="asset-welcome">
              <span className="image-eyebrow">YOUR VISUAL LIBRARY</span>
              <h2>{uiText('从一个角色、一处场景开始')}</h2>
              <p>
                {uiText(
                  '上传已有图片，或用 AI 创作新的画面。素材在项目内共享，每个版本都能独立引用。',
                )}
              </p>
            </section>
          ) : (
            <div className="asset-grid">
              {assets
                .filter((asset) =>
                  `${asset.name} ${assetSummary(asset)}`
                    .toLowerCase()
                    .includes(search.toLowerCase()),
                )
                .map((asset) => {
                  if (isAudioAsset(asset))
                    return (
                      <VoiceAssetCard
                        key={asset.id}
                        asset={asset}
                        adoptedVersion={versions.find(
                          (version) => version.id === asset.adoptedVersionId,
                        )}
                        selected={selectedId === asset.id}
                        busy={view.busy || editorPending}
                        onEdit={() => selectAsset(asset.id)}
                        onRemove={() => void removeAsset(asset)}
                      />
                    );
                  const list = assetHistoryVersions(asset, versions, jobs);
                  const latest =
                    list.find((version) => version.id === asset.adoptedVersionId) ?? list.at(-1);
                  const assetJobs = jobs.filter((job) => job.assetId === asset.id);
                  const active = assetJobs.find(isJobFollowUpActive);
                  return (
                    <SharedAssetCard
                      key={asset.id}
                      asset={asset}
                      cover={latest}
                      activeJob={active}
                      selected={selectedId === asset.id}
                      busy={view.busy || editorPending}
                      hasHistory={list.length > 0}
                      onEdit={() => selectAsset(asset.id)}
                      onImport={() => void importAssetImage(asset)}
                      onGenerate={() => void openAssetCreation(asset)}
                      onHistory={() => setHistoryAsset(asset)}
                      onRemove={() => void removeAsset(asset)}
                    />
                  );
                })}
            </div>
          )}
        </section>
        {selectedAsset && isAudioAsset(selectedAsset) && (
          <VoiceAssetEditor
            key={selectedAsset.id}
            asset={selectedAsset}
            project={project}
            versions={versions}
            onClose={() => setSelectedId('')}
            onRefresh={refreshAssets}
            onStateChange={reportEditorState}
          />
        )}
        {selectedAsset && !isAudioAsset(selectedAsset) && (
          <ImageCreationEditor
            key={selectedAsset.id}
            asset={selectedAsset}
            project={project}
            {...view}
            onClose={() => setSelectedId('')}
            editing={{
              versions,
              jobs,
              onRefresh: refreshAssets,
              onHistory: () => setHistoryAsset(selectedAsset),
              onStateChange: reportEditorState,
              onJob: (job) =>
                setJobs((current) => [
                  ...current.filter((existing) => existing.id !== job.id),
                  job,
                ]),
            }}
          />
        )}
        {creation && (
          <ImageCreationEditor
            key={creationKey}
            project={project}
            asset={creation === true ? undefined : creation}
            {...view}
            onStateChange={reportEditorState}
            onClose={() => setCreation(undefined)}
          />
        )}
      </div>
      {preview && (
        <Modal title={uiText('素材版本预览')} wide onClose={() => setPreview(undefined)}>
          <ImageViewer src={mediaUrl(preview.fileId)} />
          <p className="muted">
            {new Date(preview.createdAt).toLocaleString(getInterfaceLanguage())}
          </p>
        </Modal>
      )}
      {historyAsset && (
        <AssetGenerationHistory
          asset={historyAsset}
          versions={assetHistoryVersions(historyAsset, versions, jobs)}
          jobs={jobs}
          onClose={() => setHistoryAsset(undefined)}
          onPreview={setPreview}
          onRefresh={load}
        />
      )}
    </div>
  );
}
export function AssetPicker({
  workspace,
  segmentId,
  generationMode,
  selected,
  onApply,
  onClose,
  onCreated,
}: {
  workspace: Workspace;
  segmentId?: string;
  generationMode?: Mode;
  selected: AssetRef[];
  onApply: (refs: AssetRef[]) => void;
  onClose: () => void;
  onCreated?: () => Promise<void>;
}) {
  const [refs, setRefs] = useState(selected),
    [created, setCreated] = useState<{ asset: Asset; version: AssetVersion }[]>([]),
    [extracting, setExtracting] = useState(false),
    [extractError, setExtractError] = useState('');
  const segments = workspace.segments.slice().sort((a, b) => a.order - b.order),
    currentIndex = segments.findIndex((s) => s.id === segmentId),
    current = segments[currentIndex],
    previous = segments[currentIndex - 1];
  const versions = [
      ...workspace.assetVersions,
      ...created
        .map((item) => item.version)
        .filter((v) => !workspace.assetVersions.some((old) => old.id === v.id)),
    ],
    assets = [
      ...workspace.assets,
      ...created
        .map((item) => item.asset)
        .filter((a) => !workspace.assets.some((old) => old.id === a.id)),
    ];
  const visibleVersions = versions.filter(
    (v) =>
      assets.some((a) => a.id === v.assetId && !a.deletedAt && isDesignAsset(a)) ||
      selected.some((r) => r.assetVersionId === v.id) ||
      created.some((item) => item.version.id === v.id),
  );
  const usePreviousTail = async () => {
    if (!current || !previous?.adoptedResultId) return;
    setExtracting(true);
    setExtractError('');
    try {
      const value = await unwrap(
        window.studio.assets.previousTailFrame({
          videoId: workspace.video.id,
          segmentId: current.id,
          sourceResultId: previous.adoptedResultId,
        }),
      );
      setCreated((items) => [
        ...items.filter((item) => item.version.id !== value.version.id),
        value,
      ]);
      setRefs((items) =>
        [
          { assetVersionId: value.version.id, role: 'first_frame', slot: 0 },
          ...items.filter(
            (item) => item.role !== 'first_frame' && item.assetVersionId !== value.version.id,
          ),
        ].map((r, slot) => ({ ...r, slot })),
      );
      await onCreated?.();
    } catch (error) {
      setExtractError(
        error instanceof Error ? error.message : uiText('尾帧提取失败，请检查上一段视频。'),
      );
    } finally {
      setExtracting(false);
    }
  };

  return (
    <Modal title={uiText('选择引用素材')} wide onClose={onClose}>
      <p className="muted">
        {uiText('按选中顺序编号；选择确定的素材版本，避免后续更新影响已制作镜头。')}
      </p>
      {current && (generationMode ?? current.generationMode) === 'I2VA' && (
        <section className="panel">
          <div className="section-heading">
            <div>
              <h3>{uiText('上一段尾帧')}</h3>
              <p className="muted">
                {previous
                  ? uiText('来源：{0}，使用已采用的视频最后一帧。', previous.title)
                  : uiText('第一段没有上一段，请选择项目素材。')}
              </p>
            </div>
            <Button
              disabled={extracting || !previous?.adoptedResultId}
              onClick={() => void usePreviousTail()}
            >
              {extracting ? uiText('正在提取尾帧…') : uiText('使用上一段尾帧')}
            </Button>
          </div>
          {previous && !previous.adoptedResultId && (
            <p className="muted">{uiText('请先为上一段采用一个已生成的视频结果。')}</p>
          )}
          {extractError && <p className="inline-error">{extractError}</p>}
        </section>
      )}
      <div className="picker-grid">
        {visibleVersions.map((version) => {
          const asset = assets.find((a) => a.id === version.assetId);
          if (!asset) return null;
          const index = refs.findIndex((r) => r.assetVersionId === version.id),
            assetVersions = versions.filter((v) => v.assetId === asset.id);
          return (
            <button
              className={'picker-card ' + (index >= 0 ? 'selected' : '')}
              key={version.id}
              disabled={extracting}
              onClick={() =>
                setRefs(
                  index >= 0
                    ? refs.filter((_, i) => i !== index)
                    : [
                        ...refs,
                        { assetVersionId: version.id, role: asset.type, slot: refs.length },
                      ],
                )
              }
            >
              <MediaImage fileId={version.fileId} />
              <strong>
                {asset.name} · v{assetVersions.findIndex((v) => v.id === version.id) + 1}
              </strong>
              {index >= 0 && (
                <span className="picker-number">
                  <Check size={13} />
                  {index + 1}
                </span>
              )}
            </button>
          );
        })}
      </div>
      {!visibleVersions.length && (
        <Empty
          title={uiText('项目中还没有参考图片')}
          description={uiText('先在共享素材中导入或生成图片。')}
        />
      )}
      <div className="reference-roles">
        {refs.map((ref, i) => {
          const version = versions.find((v) => v.id === ref.assetVersionId),
            asset = assets.find((a) => a.id === version?.assetId);
          return (
            <div key={ref.assetVersionId}>
              <span>{uiText('参考 {0} · {1}', i + 1, asset?.name)}</span>
              <NativeSelect
                aria-label={uiText('参考 {0} 用途', i + 1)}
                value={ref.role}
                disabled={extracting}
                onChange={(e) =>
                  setRefs(refs.map((r, j) => (j === i ? { ...r, role: e.target.value } : r)))
                }
              >
                {Object.entries({
                  ...TYPE_LABELS,
                  first_frame: uiText('首帧'),
                  last_frame: uiText('尾帧'),
                }).map(([v, l]) => (
                  <option key={v} value={v}>
                    {l}
                  </option>
                ))}
              </NativeSelect>
            </div>
          );
        })}
      </div>
      <div className="modal-actions">
        <Button onClick={onClose}>{uiText('取消')}</Button>
        <Button
          primary
          disabled={extracting}
          onClick={() => {
            onApply(refs.map((r, slot) => ({ ...r, slot })));
            onClose();
          }}
        >
          {uiText('使用所选素材 · {0}', refs.length)}
        </Button>
      </div>
    </Modal>
  );
}
